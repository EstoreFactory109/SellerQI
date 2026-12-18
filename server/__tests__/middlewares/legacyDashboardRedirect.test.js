// Old dashboard addresses (members.sellerqi.com) moving to the dashboard (middlewares/legacyDashboardRedirect.js).
require('../helpers/platformSetup.js');
const assert = require('assert/strict');
const express = require('express');
const { legacyDashboardRedirect } = require('../../middlewares/legacyDashboardRedirect.js');

const start = async () => {
    const app = express();
    app.set('trust proxy', true);
    app.use(legacyDashboardRedirect);
    app.all('*', (req, res) => res.json({ served: req.path }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (path, { method = 'GET', host = 'members.sellerqi.com', accept = 'text/html' } = {}) =>
        fetch(`${base}${path}`, { method, redirect: 'manual', headers: { 'x-forwarded-host': host, accept } });
    return { call, close: () => new Promise((resolve) => server.close(resolve)) };
};

describe('old dashboard addresses', () => {
    const saved = process.env.ESF_LEGACY_DASHBOARD_HOSTS;
    beforeEach(() => { process.env.ESF_LEGACY_DASHBOARD_HOSTS = 'members.sellerqi.com'; });
    afterAll(() => { if (saved === undefined) delete process.env.ESF_LEGACY_DASHBOARD_HOSTS; else process.env.ESF_LEGACY_DASHBOARD_HOSTS = saved; });

    it('moves a page visit to the dashboard, keeping the path and query', async () => {
        const { call, close } = await start();
        try {
            const res = await call('/seller-central-checker/overview?tab=2');
            assert.equal(res.status, 301);
            assert.equal(res.headers.get('location'), 'https://dashboard.example.com/seller-central-checker/overview?tab=2');
        } finally { await close(); }
    });

    it('never redirects API calls, webhooks, posts, other hosts, or anything while it is switched off', async () => {
        const { call, close } = await start();
        try {
            for (const path of ['/app/profile', '/api/x', '/app/stripe/webhook', '/webhooks/razorpay', '/internal/v1/x']) {
                assert.equal((await call(path)).status, 200, path);
            }
            assert.equal((await call('/dashboard', { method: 'POST' })).status, 200);
            assert.equal((await call('/dashboard', { accept: 'application/json' })).status, 200);
            assert.equal((await call('/dashboard', { host: 'dashboard.example.com' })).status, 200);
            delete process.env.ESF_LEGACY_DASHBOARD_HOSTS;
            assert.equal((await call('/dashboard')).status, 200);
        } finally { await close(); }
    });

    // Basecamp: members.sellerqi.com called the API on the dashboard address and every call failed CORS.
    it('lets a page still open on an old address, and the dashboard itself, call the API with cookies', () => {
        const { estorefactory } = require('../../config/estorefactory.js');
        const origins = estorefactory().allowedOrigins;
        assert.ok(origins.includes('https://members.sellerqi.com'));
        assert.ok(origins.includes('https://dashboard.example.com'));
        process.env.ESF_LEGACY_DASHBOARD_HOSTS = 'members.sellerqi.com, https://old.sellerqi.com/';
        assert.ok(estorefactory().allowedOrigins.includes('https://old.sellerqi.com'));
        delete process.env.ESF_LEGACY_DASHBOARD_HOSTS;
        assert.ok(!estorefactory().allowedOrigins.includes('https://members.sellerqi.com'));
        const pages = process.env.ESF_PAGES_ORIGIN;
        process.env.ESF_LEGACY_DASHBOARD_HOSTS = 'members.sellerqi.com';
        delete process.env.ESF_PAGES_ORIGIN;
        try {
            assert.ok(!estorefactory().allowedOrigins.includes('https://members.sellerqi.com'), 'nothing added while eStore Factory is off');
        } finally { process.env.ESF_PAGES_ORIGIN = pages; }
    });
});
