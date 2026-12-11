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
