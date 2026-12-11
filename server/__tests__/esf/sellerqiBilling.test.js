require('./setup.js');
const assert = require('assert/strict');
const { SellerqiBillingService } = require('../../esf/services/sellerqiBillingService.js');
const { BillingService } = require('../../esf/services/billingService.js');
const USER = '11111111-1111-4111-8111-111111111111';
const PRICES = {
    sqi_fixit_trial: { id: 'price_trial', amountCents: 2500, type: 'one_time', interval: null },
    sqi_fixit_standard_monthly: { id: 'price_std', amountCents: 29900, type: 'recurring', interval: 'month' },
    sqi_fixit_accelerated_monthly: { id: 'price_acc', amountCents: 49900, type: 'recurring', interval: 'month' }
};
let piSeq = 0;
let subSeq = 0;
let invSeq = 0;
const world = () => {
    const intents = new Map();
    const subs = new Map();
    const invoices = new Map();
    const pushed = [];
    const invoiceRows = [];
    const purchases = new Map();
    const subRows = new Map();
    const prices = structuredClone(PRICES);
    let card = { stripePaymentMethodId: 'pm_1' };
    // What the next charge / subscription does at the bank.
    let nextCharge = 'succeeded';
    let nextSub = 'active';
    const cancelled = [];
    const newInvoice = (subId, amount, reason) => {
        const inv = {
            id: `in_${++invSeq}`, number: `INV-${invSeq}`, customerId: 'cus_1', subscriptionId: subId, amountPaidCents: amount, amountDueCents: amount,
            currency: 'USD', status: 'paid', createdAt: 1_800_000_000, billingReason: reason, periodEnd: 1_802_600_000, paidAt: 1_800_000_000
        };
        invoices.set(inv.id, inv);
        return inv;
    };
    const gateway = {
        createCustomer: async () => ({ id: 'cus_1' }),
        findPriceByLookupKey: async (key) => {
            const p = prices[key];
            return p ? { id: p.id, active: true, amountCents: p.amountCents, currency: 'USD', type: p.type, interval: p.interval, intervalCount: 1 } : null;
        },
        chargeCard: async (input) => {
            const id = `pi_${++piSeq}`;
            const status = nextCharge === 'succeeded' ? 'succeeded' : nextCharge === 'requires_action' ? 'requires_action' : 'requires_payment_method';
            const pi = {
                id, customerId: 'cus_1', status, amountCents: input.amountCents, currency: 'USD', clientSecret: `${id}_secret`,
                card: { brand: 'visa', last4: '4242' }, lastError: nextCharge === 'declined' ? 'Your card was declined.' : null, metadata: input.metadata
            };
            intents.set(id, pi);
            return pi;
        },
        retrievePaymentIntent: async (id) => intents.get(id),
        cancelPaymentIntent: async (id) => {
            cancelled.push(id);
            const pi = intents.get(id);
            if (pi && pi.status !== 'succeeded')
                pi.status = 'canceled';
        },
        createSubscription: async (input) => {
            const id = `sub_${++subSeq}`;
            const amount = Object.values(prices).find((p) => p.id === input.priceId).amountCents;
            const needsAction = nextSub === 'requires_action';
            const inv = needsAction ? null : newInvoice(id, amount, 'subscription_create');
            const sub = {
                id, customerId: 'cus_1', status: needsAction ? 'incomplete' : 'active', cancelAtPeriodEnd: false, canceledAt: null, itemId: 'si_1', priceId: input.priceId,
                interval: 'month', amountCents: amount, currency: 'USD', currentPeriodStart: 1_800_000_000, currentPeriodEnd: 1_802_600_000, trialStart: null, trialEnd: null,
                card: { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 }, metadata: input.metadata ?? {}, latestInvoiceId: inv?.id ?? null
            };
            subs.set(id, sub);
            return { sub, action: needsAction ? { kind: 'payment', clientSecret: `${id}_secret` } : null };
        },
        getSubscription: async (id) => structuredClone(subs.get(id)),
        listSubscriptions: async () => [...subs.values()].map((s) => structuredClone(s)),
        getInvoice: async (id) => invoices.get(id),
        setCancelAtPeriodEnd: async (id, value) => {
            subs.get(id).cancelAtPeriodEnd = value;
            return structuredClone(subs.get(id));
        },
        cancelNow: async (id) => {
            subs.get(id).status = 'canceled';
            return structuredClone(subs.get(id));
        }
    };
    let rowSeq = 0;
    const uuid = () => `00000000-0000-4000-8000-${String(++rowSeq).padStart(12, '0')}`;
    const purchaseStore = {
        create: async (input) => {
            if (input.stripeInvoiceId && [...purchases.values()].some((p) => p.stripeInvoiceId === input.stripeInvoiceId))
                throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
            const row = { id: uuid(), amountRefundedCents: 0, period: null, periodEnd: null, cardBrand: null, cardLast4: null, context: null, paidAt: null, refundedAt: null,
                stripePaymentIntentId: null, stripeSubscriptionId: null, stripeInvoiceId: null, createdAt: new Date(), updatedAt: new Date(), ...input };
            purchases.set(row.id, row);
            return row;
        },
        find: async (id) => purchases.get(id),
        findByPaymentIntent: async (id) => [...purchases.values()].find((p) => p.stripePaymentIntentId === id),
        findByInvoice: async (id) => [...purchases.values()].find((p) => p.stripeInvoiceId === id),
        update: async (id, set) => { Object.assign(purchases.get(id), set); },
        markPaid: async (id, set) => {
            const row = purchases.get(id);
            if (!['pending', 'failed'].includes(row.status))
                return false;
            Object.assign(row, set, { status: 'paid' });
            return true;
        },
        countPaidMonths: async (subId) => [...purchases.values()].filter((p) => p.stripeSubscriptionId === subId && ['paid', 'refunded'].includes(p.status)).length,
        firstPaidTrial: async (userId, app, key, country, region) => [...purchases.values()].find((p) => p.userId === userId && p.app === app && p.packageKey === key && p.country === country && p.region === region && p.status === 'paid'),
        pendingOneTime: async (userId, app, key, country, region) => [...purchases.values()].filter((p) => p.userId === userId && p.app === app && p.packageKey === key && p.country === country && p.region === region && p.status === 'pending' && p.billing === 'one_time'),
        listSubscriptions: async (userId, app) => [...subRows.values()].filter((s) => s.userId === userId && s.app === app).reverse(),
        findSubscription: async (id) => subRows.get(id),
        listLiveSubscriptions: async (userId, app, country, region, statuses) => [...subRows.values()].filter((s) => s.userId === userId && s.app === app && s.country === country && s.region === region && statuses.includes(s.status))
    };
    const store = {
        findCustomer: async () => ({ id: 'c', userId: USER, app: 'platform', stripeCustomerId: 'cus_1', createdAt: new Date() }),
        saveCustomer: async () => ({ id: 'c', userId: USER, app: 'platform', stripeCustomerId: 'cus_1', createdAt: new Date() }),
        findSubscription: async (stripeId) => [...subRows.values()].find((s) => s.stripeSubscriptionId === stripeId),
        upsertSubscription: async (data) => {
            const existing = [...subRows.values()].find((s) => s.stripeSubscriptionId === data.stripeSubscriptionId);
            if (existing)
                Object.assign(existing, data);
            else {
                const id = uuid();
                subRows.set(id, { id, createdAt: new Date(), updatedAt: new Date(), ...data });
            }
        }
    };
    const service = new SellerqiBillingService({
        gateway,
        publishableKey: 'pk_test',
        store: store,
        purchases: purchaseStore,
        users: { findById: async (id) => (id === USER ? { id: USER, email: 'ada@example.com', firstName: 'Ada', lastName: 'L' } : undefined) },
        accounts: {
            paymentMethod: async () => card,
            insertInvoice: async (row) => { invoiceRows.push(row); }
        },
        push: { add: async (row) => { pushed.push(row); return 'x'; } },
        audit: { record: async () => undefined },
        now: () => 1_800_000_000_000
    });
    return {
        service, gateway, intents, subs, invoices, purchases, subRows, pushed, invoiceRows, prices, cancelled, newInvoice,
        setCard: (value) => { card = value; },
        nextCharge: (value) => { nextCharge = value; },
        nextSub: (value) => { nextSub = value; }
    };
};
const buy = (packageId, extra = {}) => ({ packageId, country: 'US', region: 'NA', ...extra });
const event = (over) => ({
    id: 'evt', type: 'x', customerId: 'cus_1', subscriptionId: null, invoice: null, checkout: null, setupIntentId: null, paymentIntentId: null, refund: null, ...over
});
let w;
beforeEach(() => { w = world(); });
describe('SellerQI Fix it: the Trial (one-time charge on the saved card)', () => {
    it('charges the saved card, records the purchase, lists the invoice and tells SellerQI once', async () => {
        const out = await w.service.purchase(USER, buy('trial', { context: { openTasks: 12 } }));
        assert.equal(out.status, 'paid');
        const row = w.purchases.get(out.purchaseId);
        assert.equal(row.status, 'paid');
        assert.equal(row.amountCents, 2500);
        assert.equal(row.cardLast4, '4242');
        assert.equal(JSON.parse(row.context).openTasks, 12);
        assert.equal(w.invoiceRows.length, 1);
        assert.deepEqual(w.pushed, [{ app: 'sellerqi', type: 'fixit.purchase', userId: USER, aggregateId: out.purchaseId }]);
    });
    it('can be bought once per marketplace, and again in another one', async () => {
        await w.service.purchase(USER, buy('trial'));
        await assert.rejects(w.service.purchase(USER, buy('trial')), { statusCode: 409, code: 'PACKAGE_UNAVAILABLE' });
        const avail = await w.service.availability(USER, { country: 'US', region: 'NA' });
        assert.equal(avail.packages.trial.reason, 'purchased');
        assert.equal((await w.service.purchase(USER, buy('trial', { country: 'UK', region: 'EU' }))).status, 'paid');
    });
    it('3-D Secure: answers with the client secret, then the confirm (page) and the webhook settle it once', async () => {
        w.nextCharge('requires_action');
        const out = await w.service.purchase(USER, buy('trial'));
        assert.equal(out.status, 'requires_action');
        assert.equal(out.clientSecret, `${w.purchases.get(out.purchaseId).stripePaymentIntentId}_secret`);
        assert.equal(out.publishableKey, 'pk_test');
        assert.equal(w.pushed.length, 0);
        w.intents.get(w.purchases.get(out.purchaseId).stripePaymentIntentId).status = 'succeeded';
        assert.equal((await w.service.confirm(USER, { purchaseId: out.purchaseId })).status, 'paid');
        const piId = w.purchases.get(out.purchaseId).stripePaymentIntentId;
        assert.equal(await w.service.handleEvent(USER, event({ type: 'payment_intent.succeeded', paymentIntentId: piId })), true);
        assert.equal(w.pushed.length, 1);
        assert.equal(w.invoiceRows.length, 1);
    });
    it('a new try closes an earlier one still waiting for the bank, so only one can be paid', async () => {
        w.nextCharge('requires_action');
        const first = await w.service.purchase(USER, buy('trial'));
        w.nextCharge('succeeded');
        await w.service.purchase(USER, buy('trial'));
        assert.deepEqual(w.cancelled, [w.purchases.get(first.purchaseId).stripePaymentIntentId]);
        assert.equal(w.purchases.get(first.purchaseId).status, 'canceled');
    });
    it('a declined card is a failed purchase with the bank\'s reason, and the trial stays available', async () => {
        w.nextCharge('declined');
        const out = await w.service.purchase(USER, buy('trial'));
        assert.equal(out.status, 'failed');
        assert.equal(out.message, 'Your card was declined.');
        assert.equal((await w.service.availability(USER, { country: 'US', region: 'NA' })).packages.trial.available, true);
        assert.equal(w.pushed.length, 0);
    });
    it('needs a saved card, a known package and marketplace, and the price Stripe holds', async () => {
        await assert.rejects(w.service.purchase(USER, buy('gold')), { name: 'ZodError' });
        await assert.rejects(w.service.purchase(USER, buy('trial', { region: 'XX' })), { name: 'ZodError' });
        w.prices.sqi_fixit_trial.amountCents = 2400;
        await assert.rejects(w.service.purchase(USER, buy('trial')), { statusCode: 503 });
        w.setCard(undefined);
        await assert.rejects(w.service.purchase(USER, buy('trial')), { statusCode: 400, code: 'PAYMENT_METHOD_REQUIRED' });
    });
    it('a refund marks the purchase and tells SellerQI', async () => {
        const out = await w.service.purchase(USER, buy('trial'));
        const piId = w.purchases.get(out.purchaseId).stripePaymentIntentId;
        await w.service.handleEvent(USER, event({ type: 'charge.refunded', paymentIntentId: piId, refund: { amountRefundedCents: 2500, amountCents: 2500 } }));
        assert.equal(w.purchases.get(out.purchaseId).status, 'refunded');
        assert.equal(w.pushed.at(-1).type, 'fixit.purchase');
        assert.equal((await w.service.availability(USER, { country: 'US', region: 'NA' })).packages.trial.available, true);
    });
});
describe('SellerQI Fix it: monthly packages', () => {
    it('starts a subscription for the marketplace, records month 1 and tells SellerQI', async () => {
        const out = await w.service.purchase(USER, buy('standard'));
        assert.equal(out.status, 'paid');
        const sub = w.subRows.get(out.subscriptionId);
        assert.equal(sub.app, 'sellerqi');
        assert.equal(sub.planKey, 'standard');
        assert.deepEqual([sub.country, sub.region], ['US', 'NA']);
        const months = [...w.purchases.values()].filter((p) => p.stripeSubscriptionId === sub.stripeSubscriptionId);
        assert.equal(months.length, 1);
        assert.equal(months[0].period, 1);
        assert.deepEqual(w.pushed.map((p) => p.type), ['fixit.subscription', 'fixit.purchase']);
        const stripeSub = w.subs.get(sub.stripeSubscriptionId);
        assert.deepEqual([stripeSub.metadata.app, stripeSub.metadata.packageId, stripeSub.metadata.country], ['sellerqi', 'standard', 'US']);
    });
    it('one live subscription per package per marketplace; Standard and Accelerated side by side', async () => {
        await w.service.purchase(USER, buy('standard'));
        await assert.rejects(w.service.purchase(USER, buy('standard')), { statusCode: 409 });
        assert.equal((await w.service.purchase(USER, buy('accelerated'))).status, 'paid');
        assert.equal((await w.service.purchase(USER, buy('standard', { country: 'CA' }))).status, 'paid');
    });
    it('a missed webhook cannot let a second one start: Stripe is read first', async () => {
        await w.service.purchase(USER, buy('standard'));
        w.subRows.clear(); // our copy lost
        await assert.rejects(w.service.purchase(USER, buy('standard')), { statusCode: 409 });
    });
    it('each later paid invoice is the next month, once', async () => {
        const out = await w.service.purchase(USER, buy('standard'));
        const subId = w.subRows.get(out.subscriptionId).stripeSubscriptionId;
        const renewal = w.newInvoice(subId, 29900, 'subscription_cycle');
        const evt = event({ type: 'invoice.payment_succeeded', subscriptionId: subId, invoice: renewal });
        assert.equal(await w.service.handleEvent(USER, evt), true);
        assert.equal(await w.service.handleEvent(USER, evt), true);
        const months = [...w.purchases.values()].filter((p) => p.stripeSubscriptionId === subId).map((p) => p.period).sort();
        assert.deepEqual(months, [1, 2]);
    });
    it('3-D Secure on the first invoice: nothing is told to SellerQI until it is paid', async () => {
        w.nextSub('requires_action');
        const out = await w.service.purchase(USER, buy('accelerated'));
        assert.equal(out.status, 'requires_action');
        assert.ok(out.clientSecret);
        assert.equal(w.pushed.length, 0);
        const sub = w.subs.get(w.subRows.get(out.subscriptionId).stripeSubscriptionId);
        sub.status = 'active';
        sub.latestInvoiceId = w.newInvoice(sub.id, 49900, 'subscription_create').id;
        assert.equal((await w.service.confirm(USER, { subscriptionId: out.subscriptionId })).status, 'paid');
        assert.deepEqual(w.pushed.map((p) => p.type), ['fixit.subscription', 'fixit.purchase']);
    });
    it('cancel at the end of the month, and undo it; the Tasks page list', async () => {
        const out = await w.service.purchase(USER, buy('standard'));
        const view = await w.service.setCancelAtPeriodEnd(USER, out.subscriptionId, true);
        assert.equal(view.cancelAtPeriodEnd, true);
        assert.equal(w.pushed.at(-1).type, 'fixit.subscription');
        assert.equal((await w.service.setCancelAtPeriodEnd(USER, out.subscriptionId, false)).cancelAtPeriodEnd, false);
        const list = await w.service.subscriptions(USER);
        assert.equal(list.length, 1);
        assert.equal(list[0].monthsPaid, 1);
        await assert.rejects(w.service.setCancelAtPeriodEnd('22222222-2222-4222-8222-222222222222', out.subscriptionId, true), { statusCode: 404 });
    });
    it('ignores subscriptions that are not SellerQI\'s', async () => {
        const out = await w.service.purchase(USER, buy('standard'));
        const sub = w.subs.get(w.subRows.get(out.subscriptionId).stripeSubscriptionId);
        sub.metadata = { app: 'bidbison' };
        assert.equal(await w.service.handleEvent(USER, event({ type: 'customer.subscription.updated', subscriptionId: sub.id })), false);
    });
});
describe('Stripe webhook routing', () => {
    it('an event BidBison does not handle goes to the other apps', async () => {
        const seen = [];
        const store = {
            claimEvent: async () => true, releaseEvent: async () => undefined,
            findCustomerByStripeId: async () => ({ userId: USER, stripeCustomerId: 'cus_1' })
        };
        const gateway = { verifyWebhook: () => event({ type: 'payment_intent.succeeded', paymentIntentId: 'pi_9' }) };
        const billing = new BillingService({ prices: {}, collectCard: true, clientOrigin: 'http://x' }, gateway, store, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [{ handleEvent: async (userId, e) => { seen.push(`${userId}:${e.type}`); return true; } }]);
        assert.deepEqual(await billing.handleWebhook(Buffer.from('{}'), 'sig'), { received: true });
        assert.deepEqual(seen, [`${USER}:payment_intent.succeeded`]);
    });
});
