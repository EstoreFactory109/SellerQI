// The eStore Factory pages use SellerQI's own onboarding and account endpoints. These cover the parts added
// for them: the Amazon consent links (built on the server, returning to the address registered with Amazon), who gets
// the multi-marketplace flow, and the validators behind "change password" and "update details".
jest.mock('../../../Services/Onboarding/oauthState.js', () => ({
    ...jest.requireActual('../../../Services/Onboarding/oauthState.js'),
    createState: jest.fn(),
}));

const assert = require('assert/strict');
const { consentUrl, registeredRedirectUri } = require('../../../Services/Onboarding/amazonConsent.js');
const { isEnabledFor } = require('../../../Services/Onboarding/multiMarketplaceOnboarding.js');
const { createState } = require('../../../Services/Onboarding/oauthState.js');
const { createOauthState } = require('../../../controllers/user-auth/OnboardingMarketplacesController.js');
const { validateChangePassword } = require('../../../middlewares/validator/passwordResetValidate.js');
const { validateUpdateDetails } = require('../../../middlewares/validator/updateDetailsValidate.js');

const ENV_KEYS = ['ESF_PAGES_ORIGIN', 'AMAZON_SP_API_APPLICATION_ID', 'AMAZON_SP_API_BETA', 'AMAZON_ADS_CLIENT_ID',
    'SPAPI_REDIRECT_URI', 'AMAZON_REDIRECT_URI',
    'MULTI_MARKETPLACE_ONBOARDING_ENABLED', 'MULTI_MARKETPLACE_ONBOARDING_USERS'];
let saved;
beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.ESF_PAGES_ORIGIN = 'https://access.estorefactory.com/';
    process.env.AMAZON_SP_API_APPLICATION_ID = 'amzn1.sp.solution.test';
    process.env.AMAZON_ADS_CLIENT_ID = 'amzn1.application-oa2-client.test';
    delete process.env.AMAZON_SP_API_BETA;
    delete process.env.SPAPI_REDIRECT_URI;
    delete process.env.AMAZON_REDIRECT_URI;
});
afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

const fakeRes = () => {
    const res = { statusCode: 200, body: undefined };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    return res;
};
// SellerQI's asyncHandler does not return its promise, so wait for the response instead.
const call = (handler, req) => new Promise((resolve, reject) => {
    const res = fakeRes();
    const json = res.json;
    res.json = (body) => { json(body); resolve(res); return res; };
    handler({ headers: {}, cookies: {}, ...req }, res, (err) => (err ? reject(err) : resolve(res)));
});
/** Runs an express-validator chain and reports whether it reached the handler. */
const runChain = async (chain, body) => {
    const req = { body: { ...body } };
    const res = fakeRes();
    for (const step of chain) {
        let passed = false;
        // express-validator chains are (req, res, next) middleware that resolve when done.
        await step(req, res, () => { passed = true; });
        if (!passed) return { passed: false, res, req };
    }
    return { passed: true, res, req };
};

describe('Amazon consent links', () => {
    it('return to the address registered with Amazon and open the seller\'s own Seller Central', () => {
        assert.equal(registeredRedirectUri('spapi'), 'https://members.sellerqi.com/auth/callback');
        const url = new URL(consentUrl({ kind: 'spapi', region: 'EU', country: 'DE', state: 's1' }));
        assert.equal(url.origin, 'https://sellercentral-europe.amazon.com');
        assert.equal(url.pathname, '/apps/authorize/consent');
        assert.equal(url.searchParams.get('application_id'), 'amzn1.sp.solution.test');
        assert.equal(url.searchParams.get('redirect_uri'), 'https://members.sellerqi.com/auth/callback');
        assert.equal(url.searchParams.get('state'), 's1');
        assert.equal(url.searchParams.get('version'), null);
    });

    it('use the configured return addresses, the same ones the code is exchanged with', () => {
        process.env.SPAPI_REDIRECT_URI = 'https://sp.example/auth/callback';
        process.env.AMAZON_REDIRECT_URI = 'https://ads.example/auth/callback';
        assert.equal(new URL(consentUrl({ kind: 'spapi', region: 'NA', country: 'US', state: 's' })).searchParams.get('redirect_uri'), 'https://sp.example/auth/callback');
        assert.equal(new URL(consentUrl({ kind: 'ads', region: 'NA', state: 's' })).searchParams.get('redirect_uri'), 'https://ads.example/auth/callback');
    });

    it('fall back to the region\'s main site when the country is in another region, and mark beta apps', () => {
        process.env.AMAZON_SP_API_BETA = 'true';
        const url = new URL(consentUrl({ kind: 'spapi', region: 'FE', country: 'US', state: 's2' }));
        assert.equal(url.origin, 'https://sellercentral.amazon.co.jp');
        assert.equal(url.searchParams.get('version'), 'beta');
    });

    it('build the Ads link for the region, naming the marketplace only when asked and outside the US', () => {
        const url = new URL(consentUrl({ kind: 'ads', region: 'EU', country: 'DE', state: 's3' }));
        assert.equal(url.origin, 'https://eu.account.amazon.com');
        assert.equal(url.searchParams.get('client_id'), 'amzn1.application-oa2-client.test');
        assert.equal(url.searchParams.get('scope'), 'advertising::campaign_management');
        assert.equal(url.searchParams.get('response_type'), 'code');
        assert.equal(url.searchParams.get('marketplace'), null);
        assert.equal(new URL(consentUrl({ kind: 'ads', region: 'EU', country: 'DE', state: 's', marketplace: true })).searchParams.get('marketplace'), 'DE');
        assert.equal(new URL(consentUrl({ kind: 'ads', region: 'NA', country: 'US', state: 's', marketplace: true })).searchParams.get('marketplace'), null);
    });

    it('say so (503) when an Amazon id is missing', () => {
        delete process.env.AMAZON_ADS_CLIENT_ID;
        assert.throws(() => consentUrl({ kind: 'ads', region: 'NA', state: 's' }), (e) => e.statusCode === 503);
        delete process.env.AMAZON_SP_API_APPLICATION_ID;
        assert.throws(() => consentUrl({ kind: 'spapi', region: 'NA', state: 's' }), (e) => e.statusCode === 503);
    });
});

describe('POST /app/onboarding/oauth-state', () => {
    beforeEach(() => createState.mockImplementation(async () => 'state-123'));

    it('hands back a ready consent link and remembers where the trip started', async () => {
        const res = await call(createOauthState, {
            userId: 'u1',
            body: { kind: 'spapi', region: 'NA', primaryCountry: 'US', plannedCountries: ['us', 'CA', 'XX'], returnTo: 'pages' },
        });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.state, undefined); // the browser never needs the state
        assert.match(res.body.data.consentUrl, /^https:\/\/sellercentral\.amazon\.com\/apps\/authorize\/consent\?/);
        assert.equal(new URL(res.body.data.consentUrl).searchParams.get('state'), 'state-123');
        assert.deepEqual(createState.mock.calls[0][0], {
            userId: 'u1', kind: 'spapi', region: 'NA', primaryCountry: 'US', plannedCountries: ['US', 'CA'], returnTo: 'pages',
        });
    });

    it('gives the React app a link too, and its trips return to the React checklist', async () => {
        const res = await call(createOauthState, { userId: 'u1', body: { kind: 'ads', region: 'EU', returnTo: 'elsewhere' } });
        assert.equal(res.statusCode, 200);
        assert.equal(new URL(res.body.data.consentUrl).origin, 'https://eu.account.amazon.com');
        assert.equal(createState.mock.calls[0][0].returnTo, null);
    });
});

describe('who gets the multi-marketplace onboarding', () => {
    it('always includes people who signed up on the eStore Factory pages, but never agency or staff-managed clients', () => {
        process.env.MULTI_MARKETPLACE_ONBOARDING_ENABLED = 'false';
        process.env.MULTI_MARKETPLACE_ONBOARDING_USERS = '';
        assert.equal(isEnabledFor({ email: 'a@x.com', sfUserId: 'sf1' }), true);
        assert.equal(isEnabledFor({ email: 'a@x.com' }), false);
        assert.equal(isEnabledFor({ email: 'a@x.com', sfUserId: 'sf1', isAgencyClient: true }), false);
        delete process.env.ESF_PAGES_ORIGIN;
        assert.equal(isEnabledFor({ email: 'a@x.com', sfUserId: 'sf1' }), false);
    });
});

describe('change-password validator', () => {
    // No reset code is asked for: the route used to reuse the reset validator, which requires one.
    it('accepts a strong new password, with or without the current one', async () => {
        assert.equal((await runChain(validateChangePassword, { currentPassword: 'Old1!pass', newPassword: 'NewPass1!' })).passed, true);
        assert.equal((await runChain(validateChangePassword, { newPassword: 'NewPass1!' })).passed, true);
    });

    it('refuses a weak or over-long password with the first reason as the message', async () => {
        const weak = await runChain(validateChangePassword, { newPassword: 'short' });
        assert.equal(weak.passed, false);
        assert.equal(weak.res.statusCode, 400);
        assert.equal(weak.res.body.message, 'Password must be at least 8 characters long');
        const long = await runChain(validateChangePassword, { newPassword: `Aa1!${'é'.repeat(40)}` });
        assert.equal(long.passed, false);
        assert.equal(long.res.body.message, 'Password must be at most 72 characters long');
    });
});

describe('update-details validator', () => {
    it('checks firstName / lastName (the names both front-ends send) and allows names in any language', async () => {
        assert.equal((await runChain(validateUpdateDetails, { firstName: 'José', lastName: "O'Brien-Smith" })).passed, true);
        const bad = await runChain(validateUpdateDetails, { firstName: 'R2-D2' });
        assert.equal(bad.passed, false);
        assert.equal(bad.res.statusCode, 400);
        assert.equal((await runChain(validateUpdateDetails, { firstName: 'J' })).passed, false);
    });
});
