/**
 * One backend: SellerQI's, on its own address. Pinned: the eStore Factory routes answer under /esf-api only; every other path
 * reaches SellerQI as before; the pages (a separate site) may call them with the cookies; an old dashboard host moves page
 * visits to the dashboard (same path) but never API calls or webhooks.
 */
require('./setup.js');
const assert = require('assert/strict');
const http = require('http');
const express = require('express');
const { resetEnv } = require('../../esf/config/env.js');

describe('hosting', () => {
    let server;
    beforeAll(async () => {
        process.env.ESF_PAGES_ORIGIN = 'https://www.example.com';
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
        process.env.ESF_PAGES_ORIGIN = 'http://localhost:5500';
        delete process.env.ESF_LEGACY_DASHBOARD_HOSTS;
        resetEnv();
        await new Promise((resolve) => server.close(resolve));
    });
    const call = (path, { method = 'GET', host = 'dashboard.example.com', headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.address().port, path, method,
            headers: { Host: host, Accept: 'application/json', ...headers, ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
            let text = '';
            res.on('data', (c) => { text += c; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
        });
        req.on('error', reject);
        req.end(body);
    });

    it('answers its routes under /esf-api on SellerQI\'s own address, with its own 404 there', async () => {
        assert.equal((await call('/esf-api/health')).status, 200);
        // the signing keys moved to SellerQI's own /app/platform routes
        assert.equal((await call('/esf-api/.well-known/jwks.json')).status, 404);
        assert.equal((await call('/esf-api/app/profile')).status, 404);
        assert.equal((await call('/esf-api/health')).headers['x-robots-tag'], 'noindex, nofollow');
    });

    it('leaves every other path to SellerQI, on any host', async () => {
        for (const path of ['/health', '/auth/callback?code=1', '/account', '/onboarding', '/esf/messages', '/esf-invite/abc', '/esf-apix'])
            assert.equal((await call(path, { headers: { Accept: 'text/html' } })).body, `sellerqi:GET ${path}`, path);
    });

    it('lets the pages site call it with the cookies (CORS with credentials), and no other site', async () => {
        const res = await call('/esf-api/auth/me', { headers: { Origin: 'https://www.example.com' } });
        assert.equal(res.headers['access-control-allow-origin'], 'https://www.example.com');
        assert.equal(res.headers['access-control-allow-credentials'], 'true');
        assert.equal((await call('/esf-api/auth/me', { headers: { Origin: 'https://evil.example.net' } })).headers['access-control-allow-origin'], undefined);
    });

    it('accepts a post from the pages site and refuses one from another site', async () => {
        // The origin check runs before any route, so a path with no handler shows it: allowed = 404, blocked = 403.
        const post = (origin) => call('/esf-api/auth/no-such-step', { method: 'POST', headers: { Origin: origin }, body: '{}' });
        const blocked = await post('https://evil.example.net');
        assert.equal(blocked.status, 403);
        assert.match(blocked.body, /ORIGIN_NOT_ALLOWED/);
        assert.equal((await post('https://www.example.com')).status, 404);
    });

    it('sends every page redirect to the pages site, and Amazon and Google back to /esf-api', () => {
        const { env } = require('../../esf/config/env.js');
        assert.equal(env.signInUrl, 'https://www.example.com/sign-in/');
        assert.equal(env.signInRedirect, 'https://www.example.com/sign-in/?session=expired');
        assert.equal(env.onboardingSuccessRedirect, 'https://www.example.com/connect-accounts/');
        assert.equal(env.googleAuthFailureRedirect, 'https://www.example.com/sign-up/?google=failed');
        assert.equal(env.apiUrl, 'https://dashboard.example.com/esf-api');
        assert.equal(env.amazon.redirectUri, 'https://dashboard.example.com/esf-api/onboarding/oauth/callback');
        assert.equal(env.googleRedirectUri, 'https://dashboard.example.com/esf-api/auth/google/callback');
    });

    it('moves a page visit on an old dashboard host to the dashboard, keeping the path', async () => {
        const res = await call('/seller-central-checker/issues?tab=2', { host: 'members.sellerqi.com', headers: { Accept: 'text/html' } });
        assert.deepEqual([res.status, res.headers.location], [301, 'https://dashboard.example.com/seller-central-checker/issues?tab=2']);
        assert.equal((await call('/', { host: 'old.example.com', headers: { Accept: 'text/html' } })).headers.location, 'https://dashboard.example.com/');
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
            const res = await call(path, { host: 'members.sellerqi.com', method, headers: { Accept: accept } });
            assert.equal(res.status, 200, `${method} ${path}`);
        }
        assert.equal((await call('/esf-api/health', { host: 'members.sellerqi.com', headers: { Accept: 'text/html' } })).status, 200);
    });
});

describe('switched off', () => {
    it('mounts nothing while ESF_PAGES_ORIGIN is unset', () => {
        const saved = process.env.ESF_PAGES_ORIGIN;
        delete process.env.ESF_PAGES_ORIGIN;
        resetEnv();
        try {
            const app = express();
            assert.equal(require('../../esf/index.js').mountEsf(app, { background: false }), false);
        } finally {
            process.env.ESF_PAGES_ORIGIN = saved;
            resetEnv();
        }
    });
});
