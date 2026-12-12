require('./setup.js');
const assert = require('assert/strict');
const express = require('express');
const { SigningKeys } = require('../../Services/Platform/signingKeys.js');
const { tokenHandler } = require('../../esf/routes/oauthRoutes.js');
const { ServiceTokenService } = require('../../esf/services/serviceTokenService.js');
const { fakeClientStore, makeKeyPem } = require('./serviceHelpers.js');
// The small client every app uses to check eStore Factory's tokens (SellerQI keeps its copy in utils).
const { createEsfAuth } = require('../../utils/esf-auth.cjs');
// A real little eStore Factory: JWKS + /oauth/token, backed by an in-memory client store.
let keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'kid-1', previousPublicKeys: [], issuer: 'estorefactory' });
const store = fakeClientStore();
store.addClient('sellerqi', 'sqi-1', 'right-secret', 'billing:read billing:purchase');
let tokenService = new ServiceTokenService(store, keys);
let jwksHits = 0;
let tokenCalls = [];
let server;
let base = '';
beforeAll(async () => {
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.get('/.well-known/jwks.json', (_req, res) => { jwksHits += 1; res.json(keys.jwks()); });
    app.post('/oauth/token', (req, _res, next) => { tokenCalls.push(String(req.body.grant_type)); next(); }, tokenHandler(() => tokenService));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
const appToken = (aud = 'bidbison', scopes = ['accounts:write']) => new ServiceTokenService(store, keys).mintAppToken(aud, scopes);
describe('esf-auth.cjs: verifying eStore Factory calls (what each app copies)', () => {
    it('accepts a token for this app with the right scope', async () => {
        const esf = createEsfAuth({ baseUrl: base, audience: 'bidbison' });
        const claims = await esf.verifyServiceToken(appToken(), { scope: 'accounts:write' });
        assert.equal(claims.sub, 'estorefactory');
        assert.deepEqual(claims.scopes, ['accounts:write']);
    });
    it('refuses another app\'s token, a missing scope, an app-issued token, junk and an unknown key', async () => {
        const esf = createEsfAuth({ baseUrl: base, audience: 'bidbison' });
        await assert.rejects(esf.verifyServiceToken(appToken('sellerqi')), { code: 'TOKEN' });
        await assert.rejects(esf.verifyServiceToken(appToken('bidbison', ['billing:write']), { scope: 'accounts:write' }), { code: 'SCOPE' });
        // An app's own access token (aud = eStore Factory internal) must not be replayable against another app.
        const { access_token } = await tokenService.clientCredentials('sqi-1', 'right-secret');
        await assert.rejects(esf.verifyServiceToken(access_token), { code: 'TOKEN' });
        // Signed by eStore Factory but not as an eStore Factory call (sub must be 'estorefactory').
        await assert.rejects(esf.verifyServiceToken(keys.sign({ token_use: 'service' }, { audience: 'bidbison', subject: 'sellerqi', expiresInSec: 60 }).token), { code: 'TOKEN' });
        await assert.rejects(esf.verifyServiceToken('junk'), { code: 'TOKEN' });
        await assert.rejects(esf.verifyServiceToken(undefined), { code: 'TOKEN' });
        const stranger = new SigningKeys({ privateKey: makeKeyPem(), kid: 'evil', previousPublicKeys: [], issuer: 'estorefactory' });
        await assert.rejects(esf.verifyServiceToken(new ServiceTokenService(store, stranger).mintAppToken('bidbison', [])), { code: 'TOKEN' });
        // Too long-lived, even though correctly signed.
        await assert.rejects(esf.verifyServiceToken(keys.sign({ token_use: 'service' }, { audience: 'bidbison', subject: 'estorefactory', expiresInSec: 3600 }).token), { code: 'TOKEN' });
    });
    it('caches the keys and reloads them when eStore Factory rotates', async () => {
        const esf = createEsfAuth({ baseUrl: base, audience: 'bidbison' });
        jwksHits = 0;
        await esf.verifyServiceToken(appToken());
        await esf.verifyServiceToken(appToken());
        assert.equal(jwksHits, 1);
        const old = keys;
        keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'kid-2', previousPublicKeys: [], issuer: 'estorefactory' });
        tokenService = new ServiceTokenService(store, keys);
        await esf.verifyServiceToken(appToken());
        assert.equal(jwksHits, 2);
        keys = old;
        tokenService = new ServiceTokenService(store, keys);
    });
    it('requireService middleware answers 401 / 403 and sets req.esfService', async () => {
        const esf = createEsfAuth({ baseUrl: base, audience: 'bidbison' });
        const app = express();
        app.post('/internal/v1/accounts', esf.requireService('accounts:write'), (req, res) => { res.json({ sub: req.esfService.sub }); });
        const appServer = app.listen(0);
        await new Promise((resolve) => appServer.once('listening', resolve));
        const url = `http://127.0.0.1:${appServer.address().port}/internal/v1/accounts`;
        try {
            assert.equal((await (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${appToken()}` } })).json()).sub, 'estorefactory');
            assert.equal((await fetch(url, { method: 'POST' })).status, 401);
            assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${appToken('bidbison', ['billing:write'])}` } })).status, 403);
        }
        finally {
            await new Promise((resolve) => appServer.close(resolve));
        }
    });
    it('verifyUserToken accepts only login tokens for the shared app audience', async () => {
        const esf = createEsfAuth({ baseUrl: base, audience: 'bidbison' });
        const user = keys.sign({ token_use: 'user', email: 'ada@example.com' }, { audience: 'estorefactory-apps', subject: 'u1', expiresInSec: 900 }).token;
        assert.equal((await esf.verifyUserToken(user)).sub, 'u1');
        await assert.rejects(esf.verifyUserToken(appToken()), { code: 'TOKEN' });
    });
    it('needs its configuration', () => {
        assert.throws(() => createEsfAuth({ audience: 'bidbison' }), { code: 'CONFIG' });
        assert.throws(() => createEsfAuth({ baseUrl: base }), { code: 'CONFIG' });
        assert.throws(() => createEsfAuth({ baseUrl: base, audience: 'bidbison' }).tokenClient({ clientId: 'x' }), { code: 'CONFIG' });
    });
});
describe('esf-auth.cjs: the app getting its own token', () => {
    it('logs in once, reuses the token, refreshes it near expiry, and logs in again if refresh is refused', async () => {
        const esf = createEsfAuth({ baseUrl: base, audience: 'sellerqi' });
        // refreshEarlySec larger than the 600 s lifetime = every call counts as "near expiry", to exercise the refresh path.
        const client = esf.tokenClient({ clientId: 'sqi-1', clientSecret: 'right-secret', refreshEarlySec: 0 });
        tokenCalls = [];
        const [a, b] = await Promise.all([client.getAccessToken(), client.getAccessToken()]);
        assert.equal(a, b);
        assert.deepEqual(tokenCalls, ['client_credentials']); // one login for concurrent callers
        assert.equal(tokenService.verifyCaller(a, 'billing:purchase').app, 'sellerqi');
        const eager = esf.tokenClient({ clientId: 'sqi-1', clientSecret: 'right-secret', refreshEarlySec: 601 });
        tokenCalls = [];
        await eager.getAccessToken();
        await eager.getAccessToken();
        assert.deepEqual(tokenCalls, ['client_credentials', 'refresh_token']);
        for (const row of store.tokens.values())
            row.revokedAt = new Date(); // eStore Factory revoked everything
        tokenCalls = [];
        await eager.getAccessToken();
        assert.deepEqual(tokenCalls, ['refresh_token', 'client_credentials']);
    });
    it('reports a refused login', async () => {
        const client = createEsfAuth({ baseUrl: base, audience: 'sellerqi' }).tokenClient({ clientId: 'sqi-1', clientSecret: 'wrong' });
        await assert.rejects(client.getAccessToken(), { code: 'AUTH' });
    });
});
