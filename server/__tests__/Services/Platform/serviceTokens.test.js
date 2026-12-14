require('../../helpers/platformSetup.js');
const assert = require('assert/strict');
const { generateKeyPairSync, createPublicKey } = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { SigningKeys } = require('../../../Services/Platform/signingKeys.js');
const { INTERNAL_AUDIENCE, ServiceTokenService, sha256 } = require('../../../Services/Platform/ServiceTokens.js');
const { token } = require('../../../controllers/platform/PlatformServiceController.js');
const { requireServiceCaller } = require('../../../middlewares/Auth/serviceCaller.js');
const { fakeClientStore, makeKeyPem } = require('../../helpers/platformKeys.js');

const pemA = makeKeyPem();
const pemB = makeKeyPem();
const keysA = new SigningKeys({ privateKey: pemA, kid: 'kid-a', previousPublicKeys: [], issuer: 'estorefactory' });
const setup = () => {
    const store = fakeClientStore();
    store.addClient('bidbison', 'bb-1', 'right-secret', 'billing:read');
    store.addClient('refunzo', 'rfz-1', 'rfz-secret', 'billing:read usage:write');
    store.addClient('refunzo', 'rfz-off', 'secret-2', 'usage:write', 'disabled');
    return { store, service: new ServiceTokenService(store, keysA) };
};

describe('signing keys and JWKS', () => {
    it('publishes the public key and verifies what it signs', () => {
        const jwks = keysA.jwks();
        assert.equal(jwks.keys.length, 1);
        assert.deepEqual(Object.keys(jwks.keys[0]).sort(), ['alg', 'e', 'kid', 'kty', 'n', 'use']); // no private parts
        const { token } = keysA.sign({ token_use: 'service' }, { audience: 'bidbison', subject: 'estorefactory', expiresInSec: 60 });
        assert.equal(jwt.decode(token, { complete: true }).header.kid, 'kid-a');
        assert.equal(keysA.verify(token, 'bidbison').sub, 'estorefactory');
    });
    it('refuses wrong audience, unknown key, HS256 with the public key, alg none, expired', () => {
        const { token } = keysA.sign({}, { audience: 'bidbison', subject: 's', expiresInSec: 60 });
        assert.throws(() => keysA.verify(token, 'refunzo'));
        const other = new SigningKeys({ privateKey: pemB, kid: 'kid-b', previousPublicKeys: [], issuer: 'estorefactory' });
        assert.throws(() => keysA.verify(other.sign({}, { audience: 'bidbison', subject: 's', expiresInSec: 60 }).token, 'bidbison'));
        const forged = new SigningKeys({ privateKey: pemB, kid: 'kid-a', previousPublicKeys: [], issuer: 'estorefactory' });
        assert.throws(() => keysA.verify(forged.sign({}, { audience: 'bidbison', subject: 's', expiresInSec: 60 }).token, 'bidbison'));
        const publicPem = createPublicKey(pemA).export({ type: 'spki', format: 'pem' }).toString();
        const confused = jwt.sign({}, publicPem, { algorithm: 'HS256', keyid: 'kid-a', issuer: 'estorefactory', audience: 'bidbison', subject: 's', expiresIn: 60 });
        assert.throws(() => keysA.verify(confused, 'bidbison'));
        const none = `${Buffer.from('{"alg":"none","kid":"kid-a"}').toString('base64url')}.${Buffer.from('{"aud":"bidbison","iss":"estorefactory","sub":"s"}').toString('base64url')}.`;
        assert.throws(() => keysA.verify(none, 'bidbison'));
        const expired = jwt.sign({}, pemA, { algorithm: 'RS256', keyid: 'kid-a', issuer: 'estorefactory', audience: 'bidbison', subject: 's', expiresIn: -60 });
        assert.throws(() => keysA.verify(expired, 'bidbison'));
    });
    it('keeps accepting tokens from a previous key after rotation', () => {
        const publicA = Buffer.from(createPublicKey(pemA).export({ type: 'spki', format: 'pem' })).toString();
        const rotated = new SigningKeys({ privateKey: pemB, kid: 'kid-b', previousPublicKeys: [{ kid: 'kid-a', publicKey: publicA }], issuer: 'estorefactory' });
        const { token } = keysA.sign({}, { audience: 'bidbison', subject: 's', expiresInSec: 60 });
        assert.equal(rotated.verify(token, 'bidbison').sub, 's');
        assert.deepEqual(rotated.jwks().keys.map((k) => k.kid).sort(), ['kid-a', 'kid-b']);
    });
    it('is off (not broken) when no key is configured, and rejects weak keys', () => {
        const off = new SigningKeys({ privateKey: '', kid: '', previousPublicKeys: [], issuer: 'estorefactory' });
        assert.equal(off.configured, false);
        assert.deepEqual(off.jwks(), { keys: [] });
        assert.throws(() => off.sign({}, { audience: 'a', subject: 's', expiresInSec: 60 }), { code: 'SIGNING_KEYS_NOT_CONFIGURED' });
        const weak = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        assert.throws(() => new SigningKeys({ privateKey: weak, kid: 'k', previousPublicKeys: [], issuer: 'estorefactory' }), /2048/);
        assert.throws(() => new SigningKeys({ privateKey: pemA, kid: '', previousPublicKeys: [], issuer: 'estorefactory' }), /JWT_SIGNING_KID/);
    });
});
describe('service token service', () => {
    it('client_credentials issues a 10-minute access token and a refresh token, stores only hashes', async () => {
        const { store, service } = setup();
        const res = await service.clientCredentials('bb-1', 'right-secret');
        assert.equal(res.token_type, 'Bearer');
        assert.equal(res.expires_in, 600);
        assert.equal(res.scope, 'billing:read');
        const claims = keysA.verify(res.access_token, INTERNAL_AUDIENCE);
        assert.equal(claims.sub, 'bidbison');
        assert.equal(claims.token_use, 'service');
        assert.equal(claims.client_id, 'bb-1');
        const [stored] = [...store.tokens.values()];
        assert.equal(stored.tokenHash, sha256(res.refresh_token));
        assert.ok(!JSON.stringify([...store.tokens.values()]).includes(res.refresh_token));
    });
    it('refuses a wrong secret, an unknown client and a disabled client with the same answer', async () => {
        const { service } = setup();
        for (const [id, secret] of [['bb-1', 'wrong'], ['nobody', 'right-secret'], ['rfz-off', 'secret-2'], ['bb-1', '']]) {
            await assert.rejects(service.clientCredentials(id, secret), { statusCode: 401, code: 'invalid_client' });
        }
    });
    it('grants a requested subset of scopes and refuses scopes outside the client or its app', async () => {
        const { store, service } = setup();
        assert.equal((await service.clientCredentials('bb-1', 'right-secret', 'billing:read')).scope, 'billing:read');
        await assert.rejects(service.clientCredentials('bb-1', 'right-secret', 'usage:write'), { code: 'invalid_scope' });
        // A scope stored on the client but not allowed for its app is dropped, never granted.
        store.addClient('bidbison', 'bb-2', 'bb-secret', 'billing:read usage:write');
        assert.equal((await service.clientCredentials('bb-2', 'bb-secret')).scope, 'billing:read');
    });
    it('refresh rotates the token; reusing an old one revokes the whole family', async () => {
        const { store, service } = setup();
        const first = await service.clientCredentials('bb-1', 'right-secret');
        const second = await service.refresh('bb-1', first.refresh_token);
        assert.notEqual(second.refresh_token, first.refresh_token);
        assert.equal(keysA.verify(second.access_token, INTERNAL_AUDIENCE).sub, 'bidbison');
        const third = await service.refresh('bb-1', second.refresh_token);
        await assert.rejects(service.refresh('bb-1', first.refresh_token), { code: 'invalid_grant' }); // stolen old token
        await assert.rejects(service.refresh('bb-1', third.refresh_token), { code: 'invalid_grant' }); // family is gone
        assert.ok([...store.tokens.values()].every((t) => t.revokedAt));
        // A fresh login still works.
        assert.ok((await service.clientCredentials('bb-1', 'right-secret')).access_token);
    });
    it('refresh refuses another client\'s token, an expired token, a disabled client, a wider scope', async () => {
        const { store, service } = setup();
        const res = await service.clientCredentials('rfz-1', 'rfz-secret', 'billing:read');
        await assert.rejects(service.refresh('someone-else', res.refresh_token), { code: 'invalid_grant' });
        await assert.rejects(service.refresh('rfz-1', res.refresh_token, 'billing:read usage:write'), { code: 'invalid_scope' });
        const row = [...store.tokens.values()].find((t) => t.tokenHash === sha256(res.refresh_token));
        row.expiresAt = new Date(Date.now() - 1000);
        await assert.rejects(service.refresh('rfz-1', res.refresh_token), { code: 'invalid_grant' });
        const again = await service.clientCredentials('bb-1', 'right-secret');
        store.clients.get('bb-1').status = 'disabled';
        await assert.rejects(service.refresh('bb-1', again.refresh_token), { code: 'invalid_client' });
    });
    it('verifyCaller checks audience, token kind and scope', async () => {
        const { service } = setup();
        const { access_token } = await service.clientCredentials('rfz-1', 'rfz-secret', 'billing:read');
        assert.equal(service.verifyCaller(access_token, 'billing:read').app, 'refunzo');
        assert.throws(() => service.verifyCaller(access_token, 'usage:write'), { statusCode: 403 });
        // A token we signed for an app (aud=refunzo) must not open our own internal API.
        assert.throws(() => service.verifyCaller(service.mintAppToken('refunzo', ['billing:read']), 'billing:read'), { statusCode: 401 });
        const userToken = keysA.sign({ token_use: 'user', scope: 'billing:read' }, { audience: INTERNAL_AUDIENCE, subject: 'u1', expiresInSec: 60 }).token;
        assert.throws(() => service.verifyCaller(userToken), { statusCode: 401 });
    });
    it('mintAppToken signs a 5-minute token for one app', () => {
        const { service } = setup();
        const claims = keysA.verify(service.mintAppToken('bidbison', ['accounts:write']), 'bidbison');
        assert.equal(claims.sub, 'estorefactory');
        assert.equal(claims.scope, 'accounts:write');
        assert.equal(claims.exp - claims.iat, 300);
    });
    it('answers 503 when the server has no signing key', async () => {
        const off = new ServiceTokenService(fakeClientStore(), new SigningKeys({ privateKey: '', kid: '', previousPublicKeys: [], issuer: 'estorefactory' }));
        await assert.rejects(off.clientCredentials('x', 'y'), { statusCode: 503 });
    });
});
describe('POST /app/platform/oauth/token and the internal API guard over HTTP', () => {
    const start = async () => {
        const { service } = setup();
        const app = express();
        app.use(express.json());
        app.use(express.urlencoded({ extended: false }));
        app.post('/oauth/token', token(() => service));
        app.get('/internal/v1/check', requireServiceCaller('refunzo', 'usage:write', () => service), (req, res) => { res.json({ app: req.serviceCaller.app }); });
        const server = app.listen(0);
        await new Promise((resolve) => server.once('listening', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        return { base, close: () => new Promise((resolve) => server.close(resolve)) };
    };
    const post = (base, body, headers = {}) => fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    it('speaks OAuth: form body or Basic auth, no-store, OAuth error codes; the guard checks app and scope', async () => {
        const { base, close } = await start();
        try {
            const form = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials&client_id=rfz-1&client_secret=rfz-secret' });
            assert.equal(form.status, 200);
            assert.equal(form.headers.get('cache-control'), 'no-store');
            const tokens = await form.json();
            const basic = await post(base, { grant_type: 'client_credentials' }, { authorization: `Basic ${Buffer.from('rfz-1:rfz-secret').toString('base64')}` });
            assert.equal(basic.status, 200);
            const bad = await post(base, { grant_type: 'client_credentials', client_id: 'rfz-1', client_secret: 'nope' });
            assert.equal(bad.status, 401);
            assert.deepEqual(Object.keys(await bad.json()).sort(), ['error', 'error_description']);
            assert.equal((await (await post(base, { grant_type: 'password' })).json()).error, 'unsupported_grant_type');
            assert.equal((await post(base, { grant_type: 'refresh_token', client_id: 'rfz-1', refresh_token: tokens.refresh_token })).status, 200);
            const ok = await fetch(`${base}/internal/v1/check`, { headers: { authorization: `Bearer ${tokens.access_token}` } });
            assert.equal((await ok.json()).app, 'refunzo');
            assert.equal((await fetch(`${base}/internal/v1/check`)).status, 401);
            assert.equal((await fetch(`${base}/internal/v1/check`, { headers: { authorization: 'Bearer junk' } })).status, 401);
            // BidBison's token, even with a valid signature, does not open Refunzo's internal API.
            const bb = await (await post(base, { grant_type: 'client_credentials', client_id: 'bb-1', client_secret: 'right-secret' })).json();
            assert.equal((await fetch(`${base}/internal/v1/check`, { headers: { authorization: `Bearer ${bb.access_token}` } })).status, 403);
        }
        finally {
            await close();
        }
    });
});
