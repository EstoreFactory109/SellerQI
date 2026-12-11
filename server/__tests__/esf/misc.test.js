require('./setup.js');
const assert = require('assert/strict');
const { rateLimit } = require('../../esf/middleware/rateLimit.js');
const { originCheck } = require('../../esf/middleware/originCheck.js');
const { TokenService } = require('../../esf/services/tokenService.js');
const { SigningKeys } = require('../../esf/auth/signingKeys.js');
const { makeKeyPem } = require('./serviceHelpers.js');
const fakeRes = () => {
    const res = { statusCode: 200, headers: {}, body: undefined, locals: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    return res;
};
describe('rate limiter', () => {
    it('allows up to max then answers 429 with Retry-After', () => {
        const limit = rateLimit({ windowMs: 60_000, max: 2 });
        const req = { ip: '1.2.3.4', body: {} };
        let passed = 0;
        for (let i = 0; i < 3; i++) {
            const res = fakeRes();
            limit(req, res, () => { passed++; });
            if (i === 2) {
                assert.equal(res.statusCode, 429);
                assert.ok(res.headers['Retry-After']);
            }
        }
        assert.equal(passed, 2);
    });
    it('counts per key', () => {
        const limit = rateLimit({ windowMs: 60_000, max: 1, keyFrom: (r) => r.body?.email });
        let passed = 0;
        for (const email of ['a@x.com', 'b@x.com'])
            limit({ ip: '1.1.1.1', body: { email } }, fakeRes(), () => { passed++; });
        assert.equal(passed, 2);
    });
});
describe('origin check (CSRF)', () => {
    const run = (method, origin) => {
        const req = { method, protocol: 'http', get: (h) => (h === 'origin' ? origin : 'localhost:3000') };
        const res = fakeRes();
        let nexted = false;
        originCheck(req, res, () => { nexted = true; });
        return { nexted, status: res.statusCode };
    };
    it('blocks a cross-site POST', () => assert.deepEqual(run('POST', 'https://evil.example'), { nexted: false, status: 403 }));
    it('allows the configured client origins (several) and the API itself', () => {
        assert.equal(run('POST', 'http://localhost:5500').nexted, true);
        assert.equal(run('POST', 'https://app.example.com').nexted, true);
        assert.equal(run('POST', 'http://localhost:3000').nexted, true);
    });
    it('blocks a look-alike host such as 127.0.0.1', () => assert.equal(run('POST', 'http://127.0.0.1:5500').status, 403));
    it('allows no-Origin POST and cross-site GET', () => {
        assert.equal(run('POST').nexted, true);
        assert.equal(run('GET', 'https://evil.example').nexted, true);
    });
});
describe('tokens', () => {
    const keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'kid-1', previousPublicKeys: [], issuer: 'estorefactory' });
    it('refresh tokens minted in the same second are unique', () => {
        const t = new TokenService(() => keys);
        assert.notEqual(t.createRefreshToken('u1'), t.createRefreshToken('u1'));
    });
    it('an access token is not accepted as a refresh token', () => {
        const t = new TokenService(() => keys);
        assert.throws(() => t.verifyRefreshToken(t.createAccessToken({ id: 'u1', email: 'a@b.co' })));
    });
    it('the access token is RS256 and only needs the public key to check', () => {
        const t = new TokenService(() => keys);
        const token = t.createAccessToken({ id: 'u1', email: 'a@b.co', role: 'admin' });
        const payload = t.verifyAccessToken(token);
        assert.equal(payload.sub, 'u1');
        assert.equal(payload.role, 'admin');
    });
    it('without signing keys no session can be issued (503), instead of falling back to a weaker token', () => {
        const t = new TokenService(() => ({ configured: false }));
        assert.throws(() => t.createAccessToken({ id: 'u1', email: 'a@b.co' }), (e) => e.statusCode === 503);
    });
});
