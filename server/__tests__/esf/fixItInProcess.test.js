/**
 * Fix it billing with eStore Factory inside SellerQI's backend. Pinned: the Tasks page's calls reach eStore Factory's billing
 * in-process with the old contract (refusals keep their message and code; failures read as "not available"); a paid package is
 * handed to SellerQI through the outbox without HTTP, a SellerQI refusal is final and anything else is retried.
 */
require('./setup.js');
const assert = require('assert/strict');

const mockBilling = { calls: [], answer: null };
jest.mock('../../esf/billing/billingInstance.js', () => {
    const call = (name) => async (...args) => {
        mockBilling.calls.push([name, ...args]);
        if (mockBilling.answer instanceof Error) throw mockBilling.answer;
        return mockBilling.answer;
    };
    return { sellerqiBilling: { availability: call('availability'), subscriptions: call('subscriptions'), purchase: call('purchase'), confirm: call('confirm'), setCancelAtPeriodEnd: call('setCancelAtPeriodEnd') } };
});

const { resetEnv } = require('../../esf/config/env.js');
const { HttpError } = require('../../esf/utils/httpError.js');
const { ApiError } = require('../../utils/ApiError.js');
const { processAppSync } = require('../../esf/workers/appSyncWorker.js');
const { sellerqiFixItDelivery } = require('../../esf/workers/sellerqiFixItDelivery.js');

describe('the Tasks page reaches eStore Factory billing in-process', () => {
    let bridge;
    beforeAll(() => {
        process.env.ESF_PORTAL_HOST = 'app.example.com';
        resetEnv();
        bridge = require('../../Services/Esf/EsfBillingInProcess.js');
    });
    afterAll(() => { delete process.env.ESF_PORTAL_HOST; resetEnv(); });
    beforeEach(() => { mockBilling.calls = []; mockBilling.answer = { ok: true }; });

    it('routes each call to the billing service, for the person named, without passing the person on in the body', async () => {
        await bridge.callEsf('POST', '/billing/sellerqi/purchases', { body: { sfUserId: 'p1', packageId: 'trial', country: 'US', region: 'NA' } });
        await bridge.callEsf('GET', '/billing/sellerqi/availability', { query: { sfUserId: 'p1', country: 'US', region: 'NA' } });
        await bridge.callEsf('POST', '/billing/sellerqi/subscriptions/abc/cancel', { body: { sfUserId: 'p1' } });
        await bridge.callEsf('POST', '/billing/sellerqi/subscriptions/abc/resume', { body: { sfUserId: 'p1' } });
        assert.deepEqual(mockBilling.calls, [
            ['purchase', 'p1', { packageId: 'trial', country: 'US', region: 'NA' }],
            ['availability', 'p1', { country: 'US', region: 'NA' }],
            ['setCancelAtPeriodEnd', 'p1', 'abc', true],
            ['setCancelAtPeriodEnd', 'p1', 'abc', false]
        ]);
        assert.equal(bridge.baseUrl(), 'http://localhost:5500');
    });

    it('keeps a refusal\'s message and code, hides anything unexpected, and refuses a call with nobody named', async () => {
        mockBilling.answer = new HttpError(400, 'Save a card first.', 'PAYMENT_METHOD_REQUIRED');
        await assert.rejects(bridge.callEsf('POST', '/billing/sellerqi/purchases', { body: { sfUserId: 'p1' } }),
            (e) => e instanceof ApiError && e.statusCode === 400 && e.code === 'PAYMENT_METHOD_REQUIRED' && e.message === 'Save a card first.');
        mockBilling.answer = new Error('stripe exploded at 10.0.0.1');
        await assert.rejects(bridge.callEsf('GET', '/billing/sellerqi/subscriptions', { query: { sfUserId: 'p1' } }),
            (e) => e.statusCode === 503 && !e.message.includes('10.0.0.1'));
        await assert.rejects(bridge.callEsf('GET', '/billing/sellerqi/subscriptions', { query: {} }), (e) => e.statusCode === 404);
    });
});

describe('a paid Fix it package is handed to SellerQI through the outbox', () => {
    const store = (row) => {
        const state = { ...row, status: 'queued' };
        return {
            state,
            find: async () => state,
            markSent: async () => { state.status = 'sent'; },
            markDead: async (_id, reason) => { state.status = 'dead'; state.reason = reason; },
            markFailed: async (_id, reason) => { state.status = 'failed'; state.reason = reason; },
            recordAttempt: async (_id, reason) => { state.reason = reason; }
        };
    };
    const purchase = { id: 'pur1', packageKey: 'trial', billing: 'one_time', country: 'US', region: 'NA', status: 'paid', amountCents: 9900, currency: 'usd', amountRefundedCents: 0, period: null, periodEnd: null, paidAt: new Date('2026-12-01T00:00:00Z'), refundedAt: null, stripeSubscriptionId: null, stripeInvoiceId: null, stripePaymentIntentId: 'pi_1', cardBrand: 'visa', cardLast4: '4242', context: '{"openTasks":3}' };
    const run = (s, applyPurchase, attempt = { attemptsMade: 0, maxAttempts: 8 }) => processAppSync('o1', attempt, {
        store: s,
        builders: sellerqiFixItDelivery({ purchases: { find: async () => purchase, findSubscription: async () => null }, apply: () => ({ applyPurchase }) }),
        internalUrl: () => '',
        mintToken: () => assert.fail('nothing is signed for an in-process hand-over')
    });
    const row = { id: 'o1', app: 'sellerqi', type: 'fixit.purchase', userId: 'p1', aggregateId: 'pur1', seq: 1, createdAt: new Date() };

    it('runs SellerQI\'s after-payment work with the purchase, and marks it sent', async () => {
        const seen = [];
        const s = store(row);
        assert.equal(await run(s, async (...args) => { seen.push(args); }), 'sent');
        assert.equal(s.state.status, 'sent');
        assert.equal(seen[0][0], 'p1');
        assert.deepEqual([seen[0][1].purchaseId, seen[0][1].packageId, seen[0][1].amount, seen[0][1].card, seen[0][1].context], ['pur1', 'trial', 99, { brand: 'visa', last4: '4242' }, { openTasks: 3 }]);
    });

    it('a SellerQI refusal is final; a failure is retried', async () => {
        const refused = store(row);
        await assert.rejects(run(refused, async () => { throw new ApiError(400, 'Unknown package'); }));
        assert.equal(refused.state.status, 'dead');
        const flaky = store(row);
        await assert.rejects(run(flaky, async () => { throw new Error('mongo blip'); }));
        assert.equal(flaky.state.status, 'queued');
        assert.match(flaky.state.reason, /mongo blip/);
    });
});
