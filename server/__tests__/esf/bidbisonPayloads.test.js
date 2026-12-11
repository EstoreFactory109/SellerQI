require('./setup.js');
const assert = require('assert/strict');
const { bidbisonPayloadBuilders } = require('../../esf/workers/bidbisonPayloads.js');
const { payloadBuilders } = require('../../esf/workers/payloads.js');
const at = (s) => new Date(s * 1000);
const T = 1_780_000_000;
const subRow = (over = {}) => ({
    userId: 'u1', app: 'bidbison', stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1', status: 'trialing', planKey: 'growth', priceId: 'price_g', billingInterval: 'month',
    amountCents: 7900, currency: 'USD', currentPeriodStart: at(T), currentPeriodEnd: at(T + 14 * 86400), trialStart: at(T), trialEnd: at(T + 14 * 86400), cancelAtPeriodEnd: false, canceledAt: null, ...over
});
const account = (over = {}) => ({
    country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', isPrimary: true, sellingPartnerId: 'A1SELLER', spApiRefreshToken: 'Atzr|sp', adsRefreshToken: 'Atzr|ads',
    adsProfileId: '111', adsProfileName: 'My Brand', adsCurrencyCode: 'USD', adsTimezone: 'America/Los_Angeles', adsCountryCode: 'US', adsAccountInfoId: 'ENTITY1', adsAccountType: 'seller', ...over
});
const row = (over = {}) => ({ id: 'o1', seq: 42, app: 'bidbison', type: 'account.provision', userId: 'u1', aggregateId: null, data: null, status: 'queued', attempts: 0, nextAttemptAt: new Date(), lastError: null, createdAt: new Date(), queuedAt: null, sentAt: null, ...over });
const build = (over = {}) => {
    const ready = [];
    const builders = bidbisonPayloadBuilders({
        users: { findById: async (id) => (over.user === null ? undefined : { id, email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555' }) },
        amazon: { listAccountsWithTokens: async () => over.accounts ?? [account()] },
        billing: { latestSubscription: async () => (over.sub === null ? undefined : subRow(over.sub)) },
        appAccounts: { markReady: async (u, app, ref) => { ready.push(`${u}:${app}:${ref}`); } }
    });
    return { builders, ready };
};
describe('BidBison account set-up message', () => {
    it('carries the person, the plan (with the outbox seq) and every connected marketplace with its tokens', async () => {
        const { builders } = build({ accounts: [account(), account({ country: 'CA', marketplaceId: 'A2EUQ1WTGCTBG2', isPrimary: false, adsProfileId: null }), account({ country: 'MX', spApiRefreshToken: null })] });
        const req = (await builders['account.provision'].build(row()));
        assert.equal(req.path, '/accounts');
        assert.equal(req.scope, 'accounts:write');
        const body = req.body;
        assert.deepEqual(body.user, { sfUserId: 'u1', email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555' });
        assert.equal(body.billing.seq, 42);
        assert.equal(body.billing.paymentStatus, 'trialing');
        assert.equal(body.billing.planKey, 'growth');
        assert.equal(body.billing.renewalDate, T + 14 * 86400);
        // MX was selected but never connected: not sent. CA has no Ads profile: SP-API only.
        assert.deepEqual(body.amazon.spApi.map((a) => a.country), ['US', 'CA']);
        assert.equal(body.amazon.spApi[0].refreshToken, 'Atzr|sp');
        assert.equal(body.amazon.spApi[0].sellingPartnerId, 'A1SELLER');
        assert.deepEqual(body.amazon.ads, [{
                country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', profileId: '111', countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles',
                accountInfoId: 'ENTITY1', accountName: 'My Brand', accountType: 'seller', refreshToken: 'Atzr|ads'
            }]);
    });
    it('sends nothing when the person or the plan is gone', async () => {
        assert.equal(await build({ user: null }).builders['account.provision'].build(row()), null);
        assert.equal(await build({ sub: null }).builders['account.provision'].build(row()), null);
    });
    it('marks the BidBison account ready with the id BidBison answers', async () => {
        const { builders, ready } = build();
        await builders['account.provision'].onAccepted(row(), { data: { appUserRef: 9876 } });
        await builders['account.provision'].onAccepted(row(), { data: {} });
        assert.deepEqual(ready, ['u1:bidbison:9876', 'u1:bidbison:null']);
    });
});
describe('BidBison billing state message', () => {
    it('maps the Stripe state to the value BidBison stores, with the seq to keep order', async () => {
        const { builders } = build({ sub: { status: 'active', cancelAtPeriodEnd: true } });
        const req = (await builders['billing.state'].build(row({ type: 'billing.state', seq: 50 })));
        assert.equal(req.path, '/billing-state');
        assert.equal(req.scope, 'billing:write');
        const body = req.body;
        assert.equal(body.sfUserId, 'u1');
        assert.equal(body.billing.seq, 50);
        assert.equal(body.billing.paymentStatus, 'canceling');
        assert.equal(body.billing.renewalDate, T + 14 * 86400);
        assert.equal('refreshToken' in body, false);
    });
    it('is registered for BidBison only', () => {
        assert.ok(payloadBuilders['bidbison:account.provision']);
        assert.ok(payloadBuilders['bidbison:billing.state']);
        assert.equal(payloadBuilders['account.provision'], undefined);
    });
});
