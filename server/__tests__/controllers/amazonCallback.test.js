/**
 * GET /auth/callback: the backend finishes every Amazon connection (four kinds of trip) and redirects to the next
 * screen; the consent-link endpoints of the "connect accounts" screen. Amazon, the token store and the sign-in checks
 * are replaced; the state store is a real in-memory one.
 */
const mockStore = new Map();
jest.mock('../../config/redisConn.js', () => ({
    getRedisClient: () => ({
        setEx: async (key, _ttl, value) => { mockStore.set(key, value); },
        get: async (key) => mockStore.get(key) ?? null,
        getDel: async (key) => { const v = mockStore.get(key) ?? null; mockStore.delete(key); return v; },
    }),
}));
// The signed-in person: whatever the test puts in mockSession.
const mockSession = { userId: null, adminId: null };
jest.mock('../../middlewares/Auth/auth.js', () => (req, res, next) => {
    if (!mockSession.userId) return res.status(401).json({ message: 'Unauthorized' });
    req.userId = mockSession.userId;
    return next();
});
jest.mock('../../middlewares/Auth/agencyAuth.js', () => (req, res, next) => {
    if (!mockSession.adminId) return res.status(401).json({ message: 'Agency admin token is required' });
    req.adminId = mockSession.adminId;
    return next();
});
jest.mock('../../Services/Onboarding/amazonGrants.js', () => ({
    saveSpApiGrant: jest.fn(async () => {}),
    saveAdsGrant: jest.fn(async () => {}),
    agencyClient: jest.fn(async () => ({ _id: 'client' })),
}));
jest.mock('../../Services/Onboarding/multiMarketplaceOnboarding.js', () => ({
    connectSellerCentral: jest.fn(async () => ({})),
    connectAds: jest.fn(async () => ({})),
    getChecklist: jest.fn(async () => ({})),
    needsProfileChoice: jest.fn(() => true),
}));
jest.mock('../../utils/marketplaceAccess.js', () => ({ invalidateMarketplaceAccess: jest.fn() }));

const assert = require('assert/strict');
const { ApiError } = require('../../utils/ApiError.js');
const { createState } = require('../../Services/Onboarding/oauthState.js');
const grants = require('../../Services/Onboarding/amazonGrants.js');
const onboarding = require('../../Services/Onboarding/multiMarketplaceOnboarding.js');
const { invalidateMarketplaceAccess } = require('../../utils/marketplaceAccess.js');
const {
    amazonCallback, createConnectLink, createClientConnectLink,
} = require('../../controllers/user-auth/AmazonConnectController.js');

const SELLER = 'a'.repeat(24);
const CLIENT = 'b'.repeat(24);
const OWNER = 'c'.repeat(24);
const ENV_KEYS = ['ESF_PAGES_ORIGIN', 'AMAZON_SP_API_APPLICATION_ID', 'AMAZON_ADS_CLIENT_ID', 'SPAPI_REDIRECT_URI', 'AMAZON_REDIRECT_URI'];
let saved;

beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.ESF_PAGES_ORIGIN = 'https://access.estorefactory.com';
    process.env.AMAZON_SP_API_APPLICATION_ID = 'amzn1.sp.solution.test';
    process.env.AMAZON_ADS_CLIENT_ID = 'amzn1.application-oa2-client.test';
    delete process.env.SPAPI_REDIRECT_URI;
    delete process.env.AMAZON_REDIRECT_URI;
    mockStore.clear();
    mockSession.userId = SELLER;
    mockSession.adminId = null;
    jest.clearAllMocks();
});
afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

/** Runs the callback and returns where it redirected. */
const callback = async (query) => {
    const res = { headers: {} };
    res.set = (k, v) => { res.headers[k] = v; return res; };
    await new Promise((resolve) => {
        res.redirect = (status, url) => { res.status = status; res.location = url; resolve(); };
        amazonCallback({ query, cookies: {}, headers: {} }, res);
    });
    return res;
};
const parsed = (location) => new URL(location, 'https://dashboard.example');

const fakeRes = () => {
    const res = { statusCode: 200 };
    res.status = (code) => { res.statusCode = code; return res; };
    return res;
};
// SellerQI's asyncHandler does not return its promise, so wait for the response instead.
const call = (handler, req) => new Promise((resolve, reject) => {
    const res = fakeRes();
    res.json = (body) => { res.body = body; resolve(res); return res; };
    handler({ headers: {}, cookies: {}, ...req }, res, (err) => (err ? reject(err) : resolve(res)));
});

describe('GET /auth/callback: multi-marketplace onboarding', () => {
    it('React: saves Seller Central with the trip\'s marketplace plan and returns to the checklist', async () => {
        const state = await createState({ userId: SELLER, kind: 'spapi', region: 'EU', primaryCountry: 'UK', plannedCountries: ['UK', 'DE'] });
        const res = await callback({ state, spapi_oauth_code: 'sp-code', selling_partner_id: 'A1SELLER' });
        assert.equal(res.status, 302);
        assert.equal(res.location, '/connect-marketplaces?connected=spapi&region=EU');
        assert.equal(res.headers['Cache-Control'], 'no-store');
        assert.deepEqual(onboarding.connectSellerCentral.mock.calls[0][0], {
            userId: SELLER, region: 'EU', authCode: 'sp-code', sellingPartnerId: 'A1SELLER', primaryCountry: 'UK', plannedCountries: ['UK', 'DE'],
        });
        assert.equal(invalidateMarketplaceAccess.mock.calls[0][0], SELLER);
    });

    it('eStore Factory pages: Seller Central goes back to connect accounts, Ads on to choosing the profile', async () => {
        const sp = await createState({ userId: SELLER, kind: 'spapi', region: 'NA', returnTo: 'pages' });
        assert.equal((await callback({ state: sp, spapi_oauth_code: 'c', selling_partner_id: 'S' })).location,
            'https://access.estorefactory.com/connect-accounts/?connected=spapi&region=NA');
        const ads = await createState({ userId: SELLER, kind: 'ads', region: 'FE', returnTo: 'pages' });
        assert.equal((await callback({ state: ads, code: 'ads-code' })).location, 'https://access.estorefactory.com/profile-selection/?region=FE');
        assert.deepEqual(onboarding.connectAds.mock.calls[0][0], { userId: SELLER, region: 'FE', authCode: 'ads-code' });
    });

    it('eStore Factory pages: Ads skips the profile page when every profile was picked by itself', async () => {
        const checklist = { regions: [{ region: 'NA' }] };
        onboarding.getChecklist.mockResolvedValueOnce(checklist);
        onboarding.needsProfileChoice.mockReturnValueOnce(false);
        const ads = await createState({ userId: SELLER, kind: 'ads', region: 'NA', returnTo: 'pages' });
        assert.equal((await callback({ state: ads, code: 'ads-code' })).location,
            'https://access.estorefactory.com/connect-accounts/?connected=ads&region=NA');
        assert.equal(onboarding.getChecklist.mock.calls[0][0], SELLER);
        const [given, region] = onboarding.needsProfileChoice.mock.calls[0];
        assert.equal(given, checklist);
        assert.equal(region, 'NA');
    });

    it('eStore Factory pages: Ads goes to the profile page when the check fails', async () => {
        onboarding.getChecklist.mockRejectedValueOnce(new Error('db down'));
        const ads = await createState({ userId: SELLER, kind: 'ads', region: 'EU', returnTo: 'pages' });
        assert.equal((await callback({ state: ads, code: 'ads-code' })).location, 'https://access.estorefactory.com/profile-selection/?region=EU');
    });

    it('a pages trip falls back to the React checklist when the pages are switched off', async () => {
        const state = await createState({ userId: SELLER, kind: 'ads', region: 'NA', returnTo: 'pages' });
        delete process.env.ESF_PAGES_ORIGIN;
        assert.equal((await callback({ state, code: 'x' })).location, '/connect-marketplaces?connected=ads&region=NA');
    });

    it('a failure goes back to the checklist the trip started on, with the reason', async () => {
        onboarding.connectSellerCentral.mockRejectedValueOnce(new ApiError(409, 'This Seller Central account is already connected to another account'));
        const pages = await createState({ userId: SELLER, kind: 'spapi', region: 'NA', returnTo: 'pages' });
        const res = await callback({ state: pages, spapi_oauth_code: 'c', selling_partner_id: 'S' });
        assert.equal(parsed(res.location).origin, 'https://access.estorefactory.com');
        assert.equal(parsed(res.location).pathname, '/connect-accounts/');
        assert.equal(parsed(res.location).searchParams.get('error'), 'This Seller Central account is already connected to another account');

        onboarding.connectAds.mockRejectedValueOnce(new Error('socket hang up'));
        const react = await createState({ userId: SELLER, kind: 'ads', region: 'NA' });
        const again = parsed((await callback({ state: react, code: 'x' })).location);
        assert.equal(again.pathname, '/connect-marketplaces');
        assert.equal(again.searchParams.get('error'), 'Could not finish connecting to Amazon Ads. Please try again.'); // no internals
    });
});

describe('GET /auth/callback: the "connect accounts" screen', () => {
    it('the seller\'s own: saves on the marketplace of the trip and opens the next step', async () => {
        const sp = await createState({ userId: SELLER, kind: 'spapi', region: 'EU', flow: 'connect', country: 'DE' });
        assert.equal((await callback({ state: sp, spapi_oauth_code: 'c1', selling_partner_id: 'S1' })).location,
            '/connect-accounts?country=DE&region=EU&spApiConnected=true');
        assert.deepEqual(grants.saveSpApiGrant.mock.calls[0][0], { userId: SELLER, country: 'DE', region: 'EU', authCode: 'c1', sellingPartnerId: 'S1' });

        const ads = await createState({ userId: SELLER, kind: 'ads', region: 'EU', flow: 'connect', country: 'DE' });
        assert.equal((await callback({ state: ads, code: 'c2' })).location, '/profile-selection?region=EU');
        assert.deepEqual(grants.saveAdsGrant.mock.calls[0][0], { userId: SELLER, country: 'DE', region: 'EU', authCode: 'c2' });
    });

    it('an agency or staff-managed client: returns inside that client\'s screens', async () => {
        const base = `/agency/Acme%20Co/client/${SELLER}`;
        const sp = await createState({ userId: SELLER, kind: 'spapi', region: 'NA', flow: 'connect', country: 'US', basePath: base });
        assert.equal((await callback({ state: sp, spapi_oauth_code: 'c', selling_partner_id: 'S' })).location,
            `${base}/connect-accounts?country=US&region=NA&spApiConnected=true`);
        const staff = await createState({ userId: SELLER, kind: 'ads', region: 'NA', flow: 'connect', country: 'US', basePath: `/esf/client/${SELLER}` });
        assert.equal((await callback({ state: staff, code: 'c' })).location, `/esf/client/${SELLER}/profile-selection?region=NA`);
    });

    it('a failure opens the error page; an account connected elsewhere is not offered a retry', async () => {
        grants.saveSpApiGrant.mockRejectedValueOnce(new ApiError(409, 'This seller account is already connected'));
        const state = await createState({ userId: SELLER, kind: 'spapi', region: 'NA', flow: 'connect', country: 'US' });
        const url = parsed((await callback({ state, spapi_oauth_code: 'c', selling_partner_id: 'S' })).location);
        assert.equal(url.pathname, '/auth-error');
        assert.equal(url.searchParams.get('error'), 'This seller account is already connected');
        assert.equal(url.searchParams.get('code'), '409');
        assert.equal(url.searchParams.get('retry'), 'false');
    });
});

describe('GET /auth/callback: an agency owner connecting a client\'s Ads', () => {
    it('checks the agency owner (not the seller session), that the client is still theirs, then saves on the client', async () => {
        mockSession.userId = null;
        mockSession.adminId = OWNER;
        const base = `/agency/Acme/client/${CLIENT}`;
        const state = await createState({ userId: CLIENT, kind: 'ads', region: 'EU', flow: 'agency-ads', country: 'UK', basePath: base, adminId: OWNER });
        assert.equal((await callback({ state, code: 'ads' })).location, `${base}/profile-selection?region=EU`);
        assert.deepEqual(grants.agencyClient.mock.calls[0][0], { adminId: OWNER, clientId: CLIENT });
        assert.deepEqual(grants.saveAdsGrant.mock.calls[0][0], { userId: CLIENT, country: 'UK', region: 'EU', authCode: 'ads' });
    });

    it('refuses another agency owner and leaves the link usable for the right one', async () => {
        mockSession.adminId = 'd'.repeat(24);
        const state = await createState({ userId: CLIENT, kind: 'ads', region: 'NA', flow: 'agency-ads', country: 'US', adminId: OWNER });
        assert.equal(parsed((await callback({ state, code: 'x' })).location).pathname, '/auth-error');
        assert.equal(grants.saveAdsGrant.mock.calls.length, 0);
        mockSession.adminId = OWNER;
        assert.equal((await callback({ state, code: 'x' })).location, '/profile-selection?region=NA');
    });
});

describe('GET /auth/callback: what it refuses', () => {
    it('an unknown, expired or reused link', async () => {
        const unknown = parsed((await callback({ state: 'f'.repeat(64), code: 'x' })).location);
        assert.equal(unknown.pathname, '/auth-error');
        assert.match(unknown.searchParams.get('error'), /expired or was already used/);

        const state = await createState({ userId: SELLER, kind: 'ads', region: 'NA', flow: 'connect', country: 'US' });
        await callback({ state, code: 'x' });
        assert.match(parsed((await callback({ state, code: 'x' })).location).searchParams.get('error'), /expired or was already used/);
        assert.equal(grants.saveAdsGrant.mock.calls.length, 1);
    });

    it('someone signed in as another account, or not signed in at all', async () => {
        const state = await createState({ userId: SELLER, kind: 'spapi', region: 'NA', flow: 'connect', country: 'US' });
        mockSession.userId = 'e'.repeat(24);
        const url = parsed((await callback({ state, spapi_oauth_code: 'c', selling_partner_id: 'S' })).location);
        assert.match(url.searchParams.get('error'), /sign in with the account that started/);
        mockSession.userId = null;
        assert.match(parsed((await callback({ state, spapi_oauth_code: 'c', selling_partner_id: 'S' })).location).searchParams.get('error'), /sign in with the account/);
        assert.equal(grants.saveSpApiGrant.mock.calls.length, 0);
    });

    it('a refusal on Amazon\'s side, or a missing code, and spends the link', async () => {
        const denied = await createState({ userId: SELLER, kind: 'ads', region: 'NA' });
        const url = parsed((await callback({ state: denied, error: 'access_denied', error_description: 'The user denied the request' })).location);
        assert.equal(url.searchParams.get('error'), 'The user denied the request. Please try again.');
        assert.equal(mockStore.size, 0);

        const missing = await createState({ userId: SELLER, kind: 'spapi', region: 'NA' });
        assert.match(parsed((await callback({ state: missing, code: 'an-ads-code' })).location).searchParams.get('error'), /did not complete/);
        assert.equal(onboarding.connectSellerCentral.mock.calls.length, 0);
    });
});

describe('consent links for the "connect accounts" screen', () => {
    it('POST /app/token/connect-link: the marketplace comes from the session, the link from the server', async () => {
        const res = await call(createConnectLink, {
            userId: SELLER, country: 'DE', region: 'EU', body: { kind: 'ads', basePath: `/esf/client/${SELLER}` },
        });
        assert.equal(res.statusCode, 200);
        const url = new URL(res.body.data.consentUrl);
        assert.equal(url.origin, 'https://eu.account.amazon.com');
        assert.equal(url.searchParams.get('redirect_uri'), 'https://members.sellerqi.com/auth/callback');
        assert.equal(url.searchParams.get('marketplace'), 'DE');
        const trip = JSON.parse(mockStore.get(`sqi:onboarding:oauth_state:${url.searchParams.get('state')}`));
        assert.deepEqual({ flow: trip.flow, userId: trip.userId, country: trip.country, region: trip.region, basePath: trip.basePath },
            { flow: 'connect', userId: SELLER, country: 'DE', region: 'EU', basePath: `/esf/client/${SELLER}` });
    });

    it('POST /app/token/connect-link needs a kind and a marketplace', async () => {
        assert.equal((await call(createConnectLink, { userId: SELLER, country: 'US', region: 'NA', body: { kind: 'other' } })).statusCode, 400);
        assert.equal((await call(createConnectLink, { userId: SELLER, body: { kind: 'spapi' } })).statusCode, 400);
    });

    it('POST /app/token/connect-link-for-client: only the agency\'s own client, in a matching region', async () => {
        const ok = await call(createClientConnectLink, { adminId: OWNER, body: { clientId: CLIENT, country: 'uk', region: 'EU' } });
        assert.equal(ok.statusCode, 200);
        const trip = JSON.parse(mockStore.get(`sqi:onboarding:oauth_state:${new URL(ok.body.data.consentUrl).searchParams.get('state')}`));
        assert.deepEqual({ flow: trip.flow, userId: trip.userId, adminId: trip.adminId, country: trip.country, kind: trip.kind },
            { flow: 'agency-ads', userId: CLIENT, adminId: OWNER, country: 'UK', kind: 'ads' });

        assert.equal((await call(createClientConnectLink, { adminId: OWNER, body: { clientId: CLIENT, country: 'US', region: 'EU' } })).statusCode, 400);
        grants.agencyClient.mockRejectedValueOnce(new ApiError(404, 'Client not found or does not belong to your agency'));
        assert.equal((await call(createClientConnectLink, { adminId: OWNER, body: { clientId: CLIENT, country: 'US', region: 'NA' } })).statusCode, 404);
    });
});
