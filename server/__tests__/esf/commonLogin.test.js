require('./setup.js');
process.env.APP_REFUNZO_URL = 'https://refunzo.example.com';
process.env.APP_REFUNZO_SHARED_LOGIN = 'true';
const assert = require('assert/strict');
const jwt = require('jsonwebtoken');
const { SigningKeys } = require('../../esf/auth/signingKeys.js');
const { makeKeyPem } = require('./serviceHelpers.js');
const { TokenService, USER_TOKEN_AUDIENCE } = require('../../esf/services/tokenService.js');
const { setSessionCookies, clearSessionCookies, readAccessToken, readRefreshToken } = require('../../esf/utils/cookies.js');
const { AppLaunchService } = require('../../esf/services/appLaunchService.js');
const { env } = require('../../esf/config/env.js');
const { originCheck } = require('../../esf/middleware/originCheck.js');
const { createEsfAuth } = require('../../utils/esf-auth.cjs');
const keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'kid-1', previousPublicKeys: [], issuer: 'estorefactory' });
const noKeys = new SigningKeys({ privateKey: '', kid: '', previousPublicKeys: [], issuer: 'estorefactory' });
const person = { id: 'u1', email: 'a@b.co', role: 'user' };
const jwksFetch = async () => new Response(JSON.stringify(keys.jwks()), { status: 200, headers: { 'content-type': 'application/json' } });
describe('common login: the access token every app reads', () => {
    it('is RS256 for the apps audience, 15 minutes, and an app verifies it from the JWKS', async () => {
        const token = new TokenService(() => keys).createAccessToken(person);
        const header = jwt.decode(token, { complete: true }).header;
        assert.equal(header.alg, 'RS256');
        const claims = jwt.decode(token);
        assert.equal(claims.aud, USER_TOKEN_AUDIENCE);
        assert.equal(claims.exp - claims.iat, 15 * 60);
        const app = createEsfAuth({ baseUrl: 'https://esf.example.com', audience: 'bidbison', fetchImpl: jwksFetch });
        const user = await app.verifyUserToken(token);
        assert.equal(user.sub, 'u1');
        assert.equal(user.email, 'a@b.co');
    });
    it('is accepted by this server, and a service token is not', () => {
        const tokens = new TokenService(() => keys);
        assert.equal(tokens.verifyAccessToken(tokens.createAccessToken(person)).sub, 'u1');
        const service = keys.sign({ token_use: 'service', scope: 'x' }, { audience: USER_TOKEN_AUDIENCE, subject: 'bidbison', expiresInSec: 60 }).token;
        assert.throws(() => tokens.verifyAccessToken(service));
    });
    it('accepts only the RS256 token: an HS256 one is refused, and without a signing key no session is issued', () => {
        const hs = jwt.sign({ sub: 'u1', type: 'access', token_use: 'user' }, 'some-shared-secret', { expiresIn: 60 });
        assert.throws(() => new TokenService(() => keys).verifyAccessToken(hs));
        assert.throws(() => new TokenService(() => noKeys).createAccessToken(person), (e) => e.statusCode === 503);
    });
});
const fakeRes = () => {
    const set = [];
    const cleared = [];
    return { set, cleared, cookie: (name, value, options) => set.push({ name, value, options }), clearCookie: (name, options) => cleared.push({ name, options }) };
};
describe('common login: cookies', () => {
    it('sets esf_at and esf_rt (refresh host-only) and drops old-named cookies the browser still sends', () => {
        const res = fakeRes();
        setSessionCookies(res, { accessToken: 'at', refreshToken: 'rt' }, { cookies: { accessToken: 'old' } });
        const at = res.set.find((c) => c.name === 'esf_at');
        const rt = res.set.find((c) => c.name === 'esf_rt');
        assert.equal(at.value, 'at');
        assert.equal(at.options.httpOnly, true);
        assert.equal(at.options.maxAge, 15 * 60 * 1000);
        assert.equal(rt.options.domain, undefined);
        // The login every product reads is site-wide; the refresh cookie goes only to the eStore Factory routes.
        assert.equal(at.options.path, '/');
        assert.equal(rt.options.path, '/esf-api');
        assert.deepEqual([...new Set(res.cleared.map((c) => c.name))].sort(), ['accessToken', 'refreshToken']);
    });
    it('keeps the refresh cookie when a parallel refresh already rotated it, and clears nothing old when nothing old is sent', () => {
        const res = fakeRes();
        setSessionCookies(res, { accessToken: 'at' }, { cookies: {} });
        assert.deepEqual(res.set.map((c) => c.name), ['esf_at']);
        assert.equal(res.cleared.length, 0);
    });
    it('logout clears the new and the old cookies', () => {
        const res = fakeRes();
        clearSessionCookies(res);
        for (const name of ['esf_at', 'esf_rt', 'accessToken', 'refreshToken'])
            assert.ok(res.cleared.some((c) => c.name === name), name);
    });
    it('reads the new cookie first, then the old one', () => {
        assert.equal(readAccessToken({ cookies: { esf_at: 'new', accessToken: 'old' } }), 'new');
        assert.equal(readAccessToken({ cookies: { accessToken: 'old' } }), 'old');
        assert.equal(readRefreshToken({ cookies: { refreshToken: 'old' } }), 'old');
        assert.equal(readRefreshToken({ cookies: {} }), undefined);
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
    it('the app origin may call /auth/refresh and /auth/logout (CORS + Origin check)', () => {
        assert.ok(env.corsOrigins.includes('https://refunzo.example.com'));
        assert.ok(env.corsOrigins.includes('https://dashboard.example.com'));
        let nexted = false;
        const req = { method: 'POST', protocol: 'http', get: (h) => (h === 'origin' ? 'https://refunzo.example.com' : 'localhost:3000') };
        originCheck(req, { locals: {}, status: () => ({ json: () => { } }) }, () => { nexted = true; });
        assert.equal(nexted, true);
    });
});
