/**
 * One backend, several hosts. Pinned: the eStore Factory part answers only on its own host; every other host reaches
 * SellerQI as before; an old dashboard host moves page visits to the dashboard (same path) but never API calls or webhooks.
 */
require('./setup.js');
const assert = require('assert/strict');
const http = require('http');
const express = require('express');
const { resetEnv } = require('../../esf/config/env.js');

const request = (server, { host, path, method = 'GET', accept = 'text/html' }) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method, headers: { Host: host, Accept: accept } }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    });
    req.on('error', reject);
    req.end();
});

describe('hosting', () => {
    let server;
    beforeAll(async () => {
        process.env.ESF_PORTAL_HOST = 'app.example.com';
        process.env.ESF_LEGACY_DASHBOARD_HOSTS = 'members.sellerqi.com, OLD.example.com';
        resetEnv();
        const app = express();
        app.set('trust proxy', 1);
        const { mountEsf } = require('../../esf/index.js');
        assert.equal(mountEsf(app, { background: false }), true);
        app.use((req, res) => res.status(200).send(`sellerqi:${req.method} ${req.originalUrl}`));
        server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    });
    afterAll(async () => {
        delete process.env.ESF_PORTAL_HOST;
        delete process.env.ESF_LEGACY_DASHBOARD_HOSTS;
        resetEnv();
        await new Promise((resolve) => server.close(resolve));
    });

    it('serves eStore Factory on its own host, with its own 404', async () => {
        const health = await request(server, { host: 'app.example.com', path: '/health', accept: 'application/json' });
        assert.equal(health.status, 200);
        const jwks = await request(server, { host: 'app.example.com', path: '/.well-known/jwks.json', accept: 'application/json' });
        assert.equal(JSON.parse(jwks.body).keys[0].kid, 'test-kid');
        assert.equal((await request(server, { host: 'app.example.com', path: '/app/profile' })).status, 404);
    });

    it('leaves every other host to SellerQI', async () => {
        const res = await request(server, { host: 'dashboard.example.com', path: '/health' });
        assert.deepEqual([res.status, res.body], [200, 'sellerqi:GET /health']);
    });

    it('moves a page visit on an old dashboard host to the dashboard, keeping the path', async () => {
        const res = await request(server, { host: 'members.sellerqi.com', path: '/seller-central-checker/issues?tab=2' });
        assert.deepEqual([res.status, res.location], [301, 'https://dashboard.example.com/seller-central-checker/issues?tab=2']);
        assert.equal((await request(server, { host: 'old.example.com', path: '/' })).location, 'https://dashboard.example.com/');
    });

    it('never redirects API calls or webhooks on an old host (webhooks do not follow redirects)', async () => {
        for (const [method, path, accept] of [
            ['POST', '/app/stripe/webhook', 'application/json'],
            ['POST', '/app/razorpay/webhook', '*/*'],
            ['GET', '/app/profile', 'application/json'],
            ['GET', '/api/pagewise/x', 'text/html'],
            ['GET', '/internal/v1/x', 'text/html'],
            ['POST', '/', 'text/html'],
            ['GET', '/logo.json', 'application/json']
        ]) {
            const res = await request(server, { host: 'members.sellerqi.com', path, method, accept });
            assert.equal(res.status, 200, `${method} ${path}`);
        }
    });
});

describe('the API host (the pages are a separate site)', () => {
    let server;
    beforeAll(async () => {
        process.env.ESF_PORTAL_HOST = 'api.example.com';
        process.env.ESF_PORTAL_ORIGIN = 'https://api.example.com';
        process.env.ESF_PAGES_ORIGIN = 'https://app.example.com';
        resetEnv();
        const app = express();
        const { mountEsf } = require('../../esf/index.js');
        mountEsf(app, { background: false });
        app.use((req, res) => res.status(200).send('sellerqi'));
        server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    });
    afterAll(async () => {
        delete process.env.ESF_PORTAL_HOST;
        process.env.ESF_PORTAL_ORIGIN = 'http://localhost:3000';
        process.env.ESF_PAGES_ORIGIN = 'http://localhost:5500';
        resetEnv();
        await new Promise((resolve) => server.close(resolve));
    });
    const raw = (path, headers = {}) => new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.address().port, path, headers: { Host: 'api.example.com', ...headers } }, (res) => {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        });
        req.on('error', reject);
        req.end();
    });
    it('sends a visitor of its root to the sign-in page on the pages site', async () => {
        const res = await raw('/');
        assert.equal(res.status, 302);
        assert.equal(res.headers.location, 'https://app.example.com/sign-in/');
    });
    it('serves no pages, and asks search engines to list nothing', async () => {
        assert.equal((await raw('/sign-in/')).status, 404);
        assert.equal((await raw('/assets/js/config.js')).status, 404);
        const robots = await raw('/robots.txt');
        assert.equal(robots.body, 'User-agent: *\nDisallow: /\n');
        assert.equal((await raw('/health')).headers['x-robots-tag'], 'noindex, nofollow');
    });
    it('lets the pages site call it with the cookies (CORS with credentials)', async () => {
        const res = await raw('/auth/me', { Origin: 'https://app.example.com' });
        assert.equal(res.headers['access-control-allow-origin'], 'https://app.example.com');
        assert.equal(res.headers['access-control-allow-credentials'], 'true');
        const other = await raw('/auth/me', { Origin: 'https://evil.example.net' });
        assert.equal(other.headers['access-control-allow-origin'], undefined);
    });
    it('accepts a post from the pages site and refuses one from another site', async () => {
        const post = (origin) => new Promise((resolve, reject) => {
            const body = JSON.stringify({ email: 'nobody@example.com', password: 'x' });
            const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/auth/no-such-step', method: 'POST',
                headers: { Host: 'api.example.com', Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
                let text = '';
                res.on('data', (c) => { text += c; });
                res.on('end', () => resolve({ status: res.statusCode, body: text }));
            });
            req.on('error', reject);
            req.end(body);
        });
        const blocked = await post('https://evil.example.net');
        assert.equal(blocked.status, 403);
        assert.match(blocked.body, /ORIGIN_NOT_ALLOWED/);
        // The origin check runs before any route, so a path with no handler shows it: allowed = 404, blocked = 403.
        assert.equal((await post('https://app.example.com')).status, 404);
    });
    it('sends every page redirect to the pages site', () => {
        const { env } = require('../../esf/config/env.js');
        assert.equal(env.signInUrl, 'https://app.example.com/sign-in/');
        assert.equal(env.signInRedirect, 'https://app.example.com/sign-in/?session=expired');
        assert.equal(env.onboardingSuccessRedirect, 'https://app.example.com/connect-accounts/');
        assert.equal(env.googleAuthFailureRedirect, 'https://app.example.com/sign-up/?google=failed');
        // Amazon and Google come back to the API, which then moves the browser on to a page.
        assert.equal(env.amazon.redirectUri, 'https://api.example.com/onboarding/oauth/callback');
        assert.equal(env.googleRedirectUri, 'https://api.example.com/auth/google/callback');
    });
});
