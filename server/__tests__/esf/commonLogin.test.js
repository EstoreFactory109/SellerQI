require('./setup.js');
process.env.APP_REFUNZO_URL = 'https://refunzo.example.com';
process.env.APP_REFUNZO_SHARED_LOGIN = 'true';
const assert = require('assert/strict');
const jwt = require('jsonwebtoken');
const { resetSigningKeys } = require('../../Services/Platform/signingKeys.js');
const { PLATFORM_TOKEN_AUDIENCE, issuePlatformToken, verifyPlatformToken, setPlatformCookie, clearPlatformCookie, roleOf } = require('../../Services/Platform/PlatformToken.js');
const { AppLaunchService } = require('../../esf/services/appLaunchService.js');
const { env } = require('../../esf/config/env.js');
const { originCheck } = require('../../esf/middleware/originCheck.js');
const { createEsfAuth } = require('../../utils/esf-auth.cjs');
const { signingKeys } = require('../../Services/Platform/signingKeys.js');
const person = { _id: 'mongo-1', sfUserId: 'u1', email: 'a@b.co', accessType: 'user' };
const jwksFetch = async () => new Response(JSON.stringify(signingKeys().jwks()), { status: 200, headers: { 'content-type': 'application/json' } });
const fakeRes = () => {
    const set = [];
    const cleared = [];
    return { set, cleared, cookie: (name, value, options) => set.push({ name, value, options }), clearCookie: (name, options) => cleared.push({ name, options }) };
};
describe('common login: the token every app reads (esf_at)', () => {
    it('is RS256 for the apps audience, 15 minutes, with the sfUserId as subject, and an app verifies it from the JWKS', async () => {
        const token = issuePlatformToken(person);
        assert.equal(jwt.decode(token, { complete: true }).header.alg, 'RS256');
        const claims = jwt.decode(token);
        assert.equal(claims.aud, PLATFORM_TOKEN_AUDIENCE);
        assert.equal(claims.exp - claims.iat, 15 * 60);
        const app = createEsfAuth({ baseUrl: 'https://dashboard.example.com/app/platform', audience: 'bidbison', fetchImpl: jwksFetch });
        const user = await app.verifyUserToken(token);
        assert.equal(user.sub, 'u1');
        assert.equal(user.email, 'a@b.co');
    });
    it('is accepted by this server; a service token and an HS256 token are not', () => {
        assert.equal(verifyPlatformToken(issuePlatformToken(person)).sub, 'u1');
        const service = signingKeys().sign({ token_use: 'service', scope: 'x' }, { audience: PLATFORM_TOKEN_AUDIENCE, subject: 'bidbison', expiresInSec: 60 }).token;
        assert.throws(() => verifyPlatformToken(service));
        const hs = jwt.sign({ sub: 'u1', token_use: 'user' }, 'some-shared-secret', { expiresIn: 60 });
        assert.throws(() => verifyPlatformToken(hs));
    });
    it('SellerQI super admins are eStore Factory admins', () => {
        assert.equal(roleOf({ accessType: 'superAdmin' }), 'admin');
        assert.equal(roleOf({ accessType: 'user' }), 'user');
    });
    it('is set site-wide for 15 minutes, httpOnly, and cleared on sign-out', async () => {
        const res = fakeRes();
        assert.equal(await setPlatformCookie(res, person), true);
        const at = res.set.find((c) => c.name === 'esf_at');
        assert.equal(at.options.httpOnly, true);
        assert.equal(at.options.maxAge, 15 * 60 * 1000);
        assert.equal(at.options.path, '/');
        clearPlatformCookie(res);
        assert.ok(res.cleared.some((c) => c.name === 'esf_at'));
    });
    it('without a signing key nothing is set (SellerQI sign-in still works on its own)', async () => {
        const saved = process.env.JWT_SIGNING_KEY;
        delete process.env.JWT_SIGNING_KEY;
        resetSigningKeys();
        try {
            const res = fakeRes();
            assert.equal(await setPlatformCookie(res, person), false);
            assert.equal(res.set.length, 0);
        } finally {
            process.env.JWT_SIGNING_KEY = saved;
            resetSigningKeys();
        }
    });
});
describe('common login: apps on the shared login', () => {
    const launcher = (role, status = 'ready') => new AppLaunchService({ findById: async () => ({ id: 'u1', email: 'a@b.co', role }) }, { record: async () => { } }, { ensure: async () => status });
    it('launch is a plain redirect to the app (no token in the URL) once the account is ready', async () => {
        assert.deepEqual(await launcher('user').launch('u1', 'refunzo', false), { url: 'https://refunzo.example.com' });
        assert.deepEqual(await launcher('admin', 'none').launch('u1', 'refunzo', true), { url: 'https://refunzo.example.com/admin' });
        await assert.rejects(launcher('user').launch('u1', 'refunzo', true), { statusCode: 403 });
        // SellerQI is the dashboard on this backend: always ready, its admin side for an admin.
        assert.deepEqual(await launcher('user', 'none').launch('u1', 'sellerqi', false), { url: 'https://dashboard.example.com' });
        assert.deepEqual(await launcher('admin', 'none').launch('u1', 'sellerqi', true), { url: 'https://dashboard.example.com/manage-accounts' });
    });
    it('the app origin may call this backend with credentials (CORS + Origin check)', () => {
        assert.ok(env.corsOrigins.includes('https://refunzo.example.com'));
        assert.ok(env.corsOrigins.includes('https://dashboard.example.com'));
        let nexted = false;
        const req = { method: 'POST', protocol: 'http', get: (h) => (h === 'origin' ? 'https://refunzo.example.com' : 'localhost:3000') };
        originCheck(req, { locals: {}, status: () => ({ json: () => { } }) }, () => { nexted = true; });
        assert.equal(nexted, true);
    });
});
