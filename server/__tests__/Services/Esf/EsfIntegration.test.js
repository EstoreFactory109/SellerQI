/**
 * eStore Factory <-> SellerQI, with real RS256 tokens checked against a (fake) published key set.
 * Pinned: the internal API takes only eStore Factory's service token for SellerQI with the route's
 * scope; refusals are 4xx (never retried) and crashes 5xx (retried); the common login turns a
 * live eStore Factory session into SellerQI's normal cookies, and says why when it cannot.
 */
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

const mockState = { users: [], provisioned: [], purchases: [], fail: null, checklist: null };
jest.mock('../../../Services/Esf/EsfProvisioning.js', () => ({
  provisionAccount: async (body) => {
    if (mockState.fail) throw mockState.fail;
    mockState.provisioned.push(body);
    return { appUserRef: 'mongo-1', created: true, marketplaces: ['US-NA'] };
  },
}));
jest.mock('../../../Services/Onboarding/multiMarketplaceOnboarding.js', () => ({
  getChecklist: async () => {
    if (mockState.checklist instanceof Error) throw mockState.checklist;
    return mockState.checklist || { marketplaces: [] };
  },
}));
jest.mock('../../../Services/Stripe/FixItEsfBilling.js', () => ({
  applyPurchase: async (sfUserId, purchase) => { mockState.purchases.push({ sfUserId, purchase }); return { purchaseId: 'fp1', created: true }; },
  applySubscription: async () => ({ applied: true }),
}));
jest.mock('../../../models/user-auth/userModel.js', () => ({
  findOne: (filter) => ({ select: () => ({ lean: async () => mockState.users.find((u) => u.sfUserId === filter.sfUserId) || null }) }),
  updateOne: async () => ({}),
}));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({
  findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => ({ sellerAccount: [{ country: 'UK', region: 'EU' }] }) }) }) }),
}));
jest.mock('../../../utils/Tokens.js', () => ({
  createAccessToken: async (id) => `access-${id}`,
  createRefreshToken: async (id) => `refresh-${id}`,
  createLocationToken: async (country, region) => `location-${country}-${region}`,
}));

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const fakeFetch = async (url) => {
  if (String(url).endsWith('/.well-known/jwks.json')) return { ok: true, status: 200, json: async () => ({ keys: [jwk] }) };
  throw new Error(`unexpected fetch ${url}`);
};
const sign = (claims, { audience, expiresIn = 300, key = privateKey } = {}) => jwt.sign(
  { jti: crypto.randomUUID(), ...claims }, key, { algorithm: 'RS256', keyid: 'k1', issuer: 'estorefactory', audience, expiresIn }
);
const serviceToken = (scope, audience = 'sellerqi') => sign({ token_use: 'service', sub: 'estorefactory', scope }, { audience });
const userToken = (sub) => sign({ token_use: 'user', sub, email: 'ada@example.com' }, { audience: 'estorefactory-apps', expiresIn: 900 });

const SF = '11111111-1111-4111-8111-111111111111';
let server;
let base;
const call = async (method, path, { token, body, cookie, origin } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(origin ? { origin } : {}),
    },
    ...(body ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null), cookies: res.headers.getSetCookie?.() || [] };
};

beforeAll(async () => {
  process.env.ESF_BASE_URL = 'https://esf.example.com';
  process.env.CORS_ORIGIN_DOMAIN = 'https://sqi.example.com';
  require('../../../Services/Esf/EsfPlatform.js')._reset({ fetch: fakeFetch });
  const app = express();
  app.use(cookieParser());
  app.use('/internal/v1', require('../../../routes/internal.routes.js'));
  app.use(express.json({ limit: '16kb' }));
  app.use('/app/esf-session', require('../../../routes/esfSession.routes.js'));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  delete process.env.ESF_BASE_URL;
});
beforeEach(() => {
  mockState.users = [{ _id: 'u1', sfUserId: SF, firstName: 'Ada', accessType: 'user', preferredMarketplace: { country: null, region: null } }];
  mockState.provisioned = [];
  mockState.purchases = [];
  mockState.fail = null;
  mockState.checklist = null;
});

describe('the internal API eStore Factory calls', () => {
  const account = { user: { sfUserId: SF, email: 'ada@example.com' }, amazon: { spApi: [{ country: 'US', region: 'NA', refreshToken: 'Atzr|'.padEnd(600, 'x') }], ads: [] } };

  it('provisions with eStore Factory\'s token and scope, and takes bodies bigger than the app-wide 16 KB', async () => {
    const big = { ...account, amazon: { ...account.amazon, spApi: Array.from({ length: 40 }, () => account.amazon.spApi[0]) } };
    expect(JSON.stringify(big).length).toBeGreaterThan(16 * 1024);
    const res = await call('POST', '/internal/v1/accounts', { token: serviceToken('accounts:write'), body: big });
    expect(res).toMatchObject({ status: 200, body: { data: { appUserRef: 'mongo-1' } } });
    expect(mockState.provisioned).toHaveLength(1);
  });

  it('refuses no token, another app\'s token, a user token, the wrong scope and a forged key', async () => {
    expect((await call('POST', '/internal/v1/accounts', { body: account })).status).toBe(401);
    expect((await call('POST', '/internal/v1/accounts', { token: serviceToken('accounts:write', 'bidbison'), body: account })).status).toBe(401);
    expect((await call('POST', '/internal/v1/accounts', { token: userToken(SF), body: account })).status).toBe(401);
    expect((await call('POST', '/internal/v1/accounts', { token: serviceToken('billing:write'), body: account })).status).toBe(403);
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const forged = sign({ token_use: 'service', sub: 'estorefactory', scope: 'accounts:write' }, { audience: 'sellerqi', key: other });
    expect((await call('POST', '/internal/v1/accounts', { token: forged, body: account })).status).toBe(401);
    expect(mockState.provisioned).toHaveLength(0);
  });

  it('a refusal is 4xx with its reason, a crash is 5xx without one, bad JSON is 400', async () => {
    const { ApiError } = require('../../../utils/ApiError.js');
    mockState.fail = new ApiError(409, 'This Amazon seller account (US) is already connected to another SellerQI account');
    expect(await call('POST', '/internal/v1/accounts', { token: serviceToken('accounts:write'), body: account }))
      .toMatchObject({ status: 409, body: { error: expect.stringContaining('already connected') } });
    mockState.fail = new Error('mongo down');
    expect(await call('POST', '/internal/v1/accounts', { token: serviceToken('accounts:write'), body: account }))
      .toMatchObject({ status: 500, body: { error: 'Internal error' } });
    expect((await call('POST', '/internal/v1/accounts', { token: serviceToken('accounts:write'), body: '{nope' })).status).toBe(400);
  });

  it('Fix it purchases need billing:write', async () => {
    const body = { sfUserId: SF, purchase: { purchaseId: 'x' } };
    expect((await call('POST', '/internal/v1/fixit/purchases', { token: serviceToken('accounts:write'), body })).status).toBe(403);
    expect((await call('POST', '/internal/v1/fixit/purchases', { token: serviceToken('billing:write'), body })).status).toBe(200);
    expect(mockState.purchases).toEqual([{ sfUserId: SF, purchase: { purchaseId: 'x' } }]);
    expect((await call('POST', '/internal/v1/fixit/subscriptions', { token: serviceToken('billing:write'), body: { sfUserId: SF, subscription: {} } })).status).toBe(200);
    expect((await call('GET', '/internal/v1/ping', { token: serviceToken('billing:write') })).body).toEqual({ data: { app: 'sellerqi', ok: true } });
  });
});

describe('the first analysis, for eStore Factory\'s services page', () => {
  const path = `/internal/v1/accounts/${SF}/analysis`;

  it('not done yet: says so, with each marketplace and where its fetch is', async () => {
    mockState.checklist = { marketplaces: [
      { country: 'US', region: 'NA', primary: true, spApi: true, ads: true, fetch: { status: 'preparing', phase: 'orders', description: 'Pulling orders' } },
      { country: 'CA', region: 'NA', primary: false, spApi: true, ads: false, fetch: { status: 'queued' } },
    ] };
    const res = await call('GET', path, { token: serviceToken('accounts:read') });
    expect(res).toEqual({ status: 200, cookies: [], body: { data: { firstAnalysisDone: false, marketplaces: [
      { country: 'US', region: 'NA', primary: true, status: 'preparing', phase: 'orders', description: 'Pulling orders' },
      { country: 'CA', region: 'NA', primary: false, status: 'queued', phase: null, description: null },
    ] } } });
  });

  it('done once FirstAnalysisDone is set; the id is matched lowercased', async () => {
    mockState.users[0].FirstAnalysisDone = true;
    const res = await call('GET', `/internal/v1/accounts/${SF.toUpperCase()}/analysis`, { token: serviceToken('accounts:read') });
    expect(res.body).toEqual({ data: { firstAnalysisDone: true, marketplaces: [] } });
  });

  it('the marketplace list failing still answers whether it is done', async () => {
    mockState.checklist = new Error('redis down');
    expect((await call('GET', path, { token: serviceToken('accounts:read') })).body).toEqual({ data: { firstAnalysisDone: false, marketplaces: [] } });
  });

  it('no SellerQI account yet is 404 ESF_NOT_PROVISIONED; a bad id is 400', async () => {
    mockState.users = [];
    expect(await call('GET', path, { token: serviceToken('accounts:read') })).toMatchObject({ status: 404, body: { error: 'ESF_NOT_PROVISIONED' } });
    expect((await call('GET', '/internal/v1/accounts/not-a-uuid/analysis', { token: serviceToken('accounts:read') })).status).toBe(400);
  });

  it('needs eStore Factory\'s token with accounts:read', async () => {
    expect((await call('GET', path)).status).toBe(401);
    expect((await call('GET', path, { token: userToken(SF) })).status).toBe(401);
    expect((await call('GET', path, { token: serviceToken('accounts:read', 'bidbison') })).status).toBe(401);
    expect((await call('GET', path, { token: serviceToken('billing:write') })).status).toBe(403);
  });
});

describe('common login', () => {
  it('a live eStore Factory session becomes SellerQI\'s normal cookies', async () => {
    const res = await call('POST', '/app/esf-session', { cookie: `esf_at=${userToken(SF)}`, origin: 'https://sqi.example.com' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ firstName: 'Ada', loginSource: 'esf' });
    const names = res.cookies.map((c) => c.split(';')[0]);
    expect(names).toEqual(['sqi_signed_out=', 'sqi_esf=1', 'IBEXAccessToken=access-u1', 'IBEXRefreshToken=refresh-u1', 'IBEXLocationToken=location-UK-EU']);
  });

  it('after signing out of SellerQI it waits for "Continue with eStore Factory"', async () => {
    const cookie = `esf_at=${userToken(SF)}; sqi_signed_out=1`;
    expect(await call('POST', '/app/esf-session', { cookie })).toMatchObject({ status: 401, body: { data: { code: 'ESF_SIGNED_OUT' } } });
    const res = await fetch(`${base}/app/esf-session`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ explicit: true }) });
    expect(res.status).toBe(200);
  });

  it('says why it cannot: no session, an expired or wrong token, an account not set up yet, another site', async () => {
    expect((await call('POST', '/app/esf-session')).body.data.code).toBe('ESF_NO_SESSION');
    const expired = sign({ token_use: 'user', sub: SF }, { audience: 'estorefactory-apps', expiresIn: -60 });
    expect((await call('POST', '/app/esf-session', { cookie: `esf_at=${expired}` })).status).toBe(401);
    expect((await call('POST', '/app/esf-session', { cookie: `esf_at=${serviceToken('accounts:write')}` })).status).toBe(401);
    const unknown = await call('POST', '/app/esf-session', { cookie: `esf_at=${userToken('99999999-9999-4999-8999-999999999999')}` });
    expect(unknown).toMatchObject({ status: 404, body: { data: { code: 'ESF_NOT_PROVISIONED' } } });
    expect((await call('POST', '/app/esf-session', { cookie: `esf_at=${userToken(SF)}`, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('staff logins never come in this way', async () => {
    mockState.users[0].accessType = 'esfUser';
    expect((await call('POST', '/app/esf-session', { cookie: `esf_at=${userToken(SF)}` })).status).toBe(403);
  });
});
