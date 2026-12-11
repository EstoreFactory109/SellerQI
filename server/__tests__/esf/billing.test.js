require('./setup.js');
const assert = require('assert/strict');
const { appPaymentStatus, hasAccess, mirrorStatus, planForPriceId, priceIdFor, trialDaysFor } = require('../../esf/billing/bidbisonPlans.js');
const { BillingService, pickCurrent } = require('../../esf/services/billingService.js');
const { billingStateOf } = require('../../esf/workers/bidbisonPayloads.js');
const { bidbisonSelfServeChecker } = require('../../esf/billing/bidbisonSelfServe.js');
const prices = {
    starter: { month: 'price_starter_m', year: 'price_starter_y' },
    growth: { month: 'price_growth_m', year: '' },
    scale: { month: 'price_scale_m', year: '' },
    unlimited: { month: 'price_unl_m', year: '' }
};
const config = { prices, collectCard: true, clientOrigin: 'http://localhost:5500' };
const NOW = Date.UTC(2026, 5, 1) / 1000;
const sub = (over = {}) => ({
    id: 'sub_1', customerId: 'cus_1', status: 'trialing', cancelAtPeriodEnd: false, canceledAt: null, itemId: 'si_1', priceId: 'price_starter_m', interval: 'month',
    amountCents: 4900, currency: 'USD', currentPeriodStart: NOW, currentPeriodEnd: NOW + 14 * 86400, trialStart: NOW, trialEnd: NOW + 14 * 86400,
    card: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 }, metadata: {}, ...over
});
// In-memory Stripe with the calls the service makes; `subs` is "what Stripe knows".
const fakeStripe = () => {
    const calls = [];
    const subs = new Map();
    // SetupIntents Stripe knows, oldest first (Stripe lists newest first).
    const intents = [];
    let events = null;
    // What the next createSubscription answers: a trial that needs nothing, unless a test asks for 3-D Secure.
    const nextCreate = { status: 'trialing', action: null };
    const gateway = {
        createCustomer: async () => { calls.push('createCustomer'); return { id: 'cus_1' }; },
        createSubscriptionCheckout: async (i) => { calls.push(`checkout:${i.priceId}:${i.trialDays}:${i.collectCard}`); return { id: 'cs_test_12345678', url: 'https://checkout.stripe.test/c/1' }; },
        createSubscription: async (i) => {
            calls.push(`subscribe:${i.priceId}:${i.paymentMethodId}:${i.trialDays}`);
            const s = sub({ id: `sub_direct_${subs.size + 1}`, priceId: i.priceId, status: nextCreate.status, metadata: { app: 'bidbison', plan: i.planKey } });
            subs.set(s.id, s);
            return { sub: s, action: nextCreate.action };
        },
        createSetupCheckout: async () => { calls.push('setupCheckout'); return { id: 'cs_test_setup1234', url: 'https://checkout.stripe.test/c/2' }; },
        retrieveCheckout: async (id) => ({ id, customerId: 'cus_1', status: 'complete', mode: id.includes('setup') ? 'setup' : 'subscription', subscriptionId: 'sub_1', setupPaymentMethodId: 'pm_1', userId: 'u1' }),
        getSubscription: async (id) => { const s = subs.get(id); if (!s)
            throw new Error('no such sub'); return s; },
        listSubscriptions: async () => [...subs.values()],
        changePrice: async (id, item, price, prorate) => { calls.push(`changePrice:${price}:${prorate}`); const s = { ...subs.get(id), priceId: price, interval: price.endsWith('_y') ? 'year' : 'month' }; subs.set(id, s); return s; },
        setCancelAtPeriodEnd: async (id, v) => { calls.push(`cancelAtPeriodEnd:${v}`); const s = { ...subs.get(id), cancelAtPeriodEnd: v }; subs.set(id, s); return s; },
        cancelNow: async (id) => { calls.push('cancelNow'); const s = { ...subs.get(id), status: 'canceled', canceledAt: NOW }; subs.set(id, s); return s; },
        setDefaultCard: async (_c, subId, pm) => { calls.push(`setDefaultCard:${subId ?? '-'}:${pm}`); },
        resumeAndCollect: async (id) => { calls.push('resumeAndCollect'); subs.set(id, { ...subs.get(id), status: 'active' }); },
        getPrice: async (id) => ({ amountCents: id === 'price_starter_m' ? 5900 : 12900, currency: 'USD' }),
        createSetupIntent: async (i) => { calls.push(`setupIntent:${i.customerId}`); const id = `seti_fake_${intents.length + 1}`; intents.push({ id, customerId: i.customerId, status: 'requires_payment_method', paymentMethodId: null, card: null, userId: i.userId, lastError: null }); return { id, clientSecret: `${id}_secret_x` }; },
        retrieveSetupIntent: async (id) => { const si = intents.find((x) => x.id === id); if (!si)
            throw new Error('no such setup intent'); return { ...si }; },
        latestSucceededSetupIntentId: async (customerId) => [...intents].reverse().find((x) => x.customerId === customerId && x.status === 'succeeded')?.id ?? null,
        verifyWebhook: (_raw, signature) => { if (signature !== 'good')
            throw Object.assign(new Error('bad'), { statusCode: 400 }); return events; }
    };
    // What the browser + bank do: the card is accepted (or not) on Stripe's side.
    const completeSetup = (id, status = 'succeeded', pm = `pm_${id}`) => {
        const si = intents.find((x) => x.id === id);
        Object.assign(si, { status, paymentMethodId: status === 'succeeded' ? pm : null, card: status === 'succeeded' ? { brand: 'mastercard', last4: '4444', expMonth: 1, expYear: 2031 } : null,
            lastError: status === 'requires_payment_method' ? 'Your card was declined.' : null });
    };
    return { gateway, calls, subs, intents, completeSetup, nextCreate, setEvent: (e) => { events = e; } };
};
const fakeStore = () => {
    const customers = [];
    const subRows = [];
    const events = new Set();
    let seq = 0;
    return {
        customers, subRows, events,
        findCustomer: async (userId) => customers.find((c) => c.userId === userId),
        findCustomerByStripeId: async (id) => customers.find((c) => c.stripeCustomerId === id),
        saveCustomer: async (userId, stripeCustomerId) => { let c = customers.find((x) => x.userId === userId); if (!c) {
            c = { userId, app: 'platform', stripeCustomerId };
            customers.push(c);
        } return c; },
        upsertSubscription: async (data) => {
            const existing = subRows.find((r) => r.stripeSubscriptionId === data.stripeSubscriptionId);
            if (existing)
                Object.assign(existing, data);
            else
                subRows.push({ ...data, createdAt: new Date(NOW * 1000 + (seq += 1000)) });
        },
        latestSubscription: async (userId, app) => subRows.filter((r) => r.userId === userId && r.app === app).sort((a, b) => +b.createdAt - +a.createdAt)[0],
        findSubscription: async (id) => subRows.find((r) => r.stripeSubscriptionId === id),
        claimEvent: async (id) => { if (events.has(id))
            return false; events.add(id); return true; },
        releaseEvent: async (id) => { events.delete(id); }
    };
};
const build = (over = {}) => {
    const stripe = fakeStripe();
    const store = fakeStore();
    const mirror = { subs: [], invoices: [], cards: [] };
    const provisioned = [];
    const audits = [];
    // integration_outbox rows for BidBison; `appStatus` is app_accounts.status for u1.
    const pushed = [];
    const app = { status: 'none' };
    const svc = new BillingService({ ...config, collectCard: over.collectCard ?? true, publishableKey: over.publishableKey ?? 'pk_test_123' }, over.noGateway ? null : stripe.gateway, store, { findById: async (id) => ({ id, email: `${id}@example.com`, firstName: 'Ada', lastName: 'Lovelace' }) }, { upsertSubscription: async (d) => { mirror.subs.push(d); }, insertInvoice: async (d) => { mirror.invoices.push(d); }, upsertPaymentMethod: async (d) => { mirror.cards.push({ ...d, stripePaymentMethodId: d.stripePaymentMethodId ?? mirror.cards.at(-1)?.stripePaymentMethodId }); }, paymentMethod: async () => mirror.cards.at(-1) }, { find: async () => ({ appUserRef: '77', status: app.status }) }, { ensure: async (u, app) => { provisioned.push(`${u}:${app}`); return 'pending'; } }, { record: async (t) => { audits.push(t); } }, () => NOW * 1000, {
        add: async (i) => { pushed.push({ type: i.type, userId: i.userId, status: 'pending' }); return 'x'; },
        hasOpen: async (u, _a, type) => pushed.some((r) => r.userId === u && r.type === type && r.status === 'pending')
    }, [], over.selfServe ?? null);
    return { svc, stripe, store, mirror, provisioned, audits, pushed, app };
};
// What the worker would send BidBison now (the billing.state body is built from the latest subscription row when it is sent).
const sent = async (b) => billingStateOf((await b.store.latestSubscription('u1', 'bidbison')), 1);
const subscribe = async (b, over = {}) => {
    await b.svc.startCheckout('u1', { plan: 'starter', interval: 'month' });
    b.stripe.subs.set('sub_1', sub(over));
    b.stripe.setEvent({ id: `evt_${Math.random()}`, type: 'customer.subscription.created', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: null, checkout: null });
    await b.svc.handleWebhook(Buffer.from('{}'), 'good');
};
describe('BidBison plan rules (copied from BidBison)', () => {
    it('maps a Stripe subscription to the status BidBison stores', () => {
        assert.equal(appPaymentStatus({ status: 'active', cancelAtPeriodEnd: false }), 'active');
        assert.equal(appPaymentStatus({ status: 'trialing', cancelAtPeriodEnd: false }), 'trialing');
        assert.equal(appPaymentStatus({ status: 'active', cancelAtPeriodEnd: true }), 'canceling');
        assert.equal(appPaymentStatus({ status: 'trialing', cancelAtPeriodEnd: true }), 'canceling');
        assert.equal(appPaymentStatus({ status: 'past_due', cancelAtPeriodEnd: false }), 'past_due');
        assert.equal(appPaymentStatus({ status: 'unpaid', cancelAtPeriodEnd: false }), 'past_due');
        assert.equal(appPaymentStatus({ status: 'canceled', cancelAtPeriodEnd: false }), 'canceled');
        assert.equal(appPaymentStatus({ status: 'incomplete_expired', cancelAtPeriodEnd: false }), 'canceled');
        assert.equal(appPaymentStatus({ status: 'paused', cancelAtPeriodEnd: false }), 'paused');
    });
    it('gives access to trialing, active and canceling only', () => {
        for (const s of ['trialing', 'active', 'canceling'])
            assert.equal(hasAccess(s), true);
        for (const s of ['paused', 'past_due', 'canceled', 'inactive', 'incomplete', null, undefined])
            assert.equal(hasAccess(s), false);
    });
    it('chooses the trial length on the server: 14 days monthly, 60 yearly, 90 without a card', () => {
        assert.equal(trialDaysFor('month', true), 14);
        assert.equal(trialDaysFor('year', true), 60);
        assert.equal(trialDaysFor('month', false), 90);
        assert.equal(trialDaysFor('year', false), 90);
    });
    it('finds the plan behind a Stripe price id, and the price id for a plan', () => {
        assert.deepEqual(planForPriceId(prices, 'price_starter_y'), { plan: 'starter', interval: 'year' });
        assert.deepEqual(planForPriceId(prices, 'price_scale_m'), { plan: 'scale', interval: 'month' });
        assert.equal(planForPriceId(prices, 'price_other'), undefined);
        assert.equal(planForPriceId(prices, ''), undefined);
        assert.equal(priceIdFor(prices, 'growth', 'year'), '');
        assert.equal(mirrorStatus('trialing'), 'trial');
        assert.equal(mirrorStatus('canceling'), 'active');
    });
    it('prefers a live subscription over a cancelled one', () => {
        assert.equal(pickCurrent([sub({ id: 'old', status: 'canceled' }), sub({ id: 'new', status: 'active' })])?.id, 'new');
        assert.equal(pickCurrent([]), undefined);
    });
});
describe('packages page data', () => {
    it('lists the four tiers with live Stripe prices, falling back to the known monthly price', async () => {
        const { svc } = build();
        const c = await svc.catalog('month');
        assert.deepEqual(c.plans.map((p) => p.key), ['starter', 'growth', 'scale', 'unlimited']);
        assert.equal(c.plans[0].amount, 59); // read from Stripe, not the fallback
        assert.equal(c.plans[0].formatted, '$59.00');
        assert.equal(c.plans[0].trialDays, 14);
        assert.equal(c.billingEnabled, true);
        assert.equal(c.intervals.year, true);
        // yearly is only offered for tiers that have a yearly price
        const y = await svc.catalog('year');
        assert.equal(y.plans.find((p) => p.key === 'starter').available, true);
        assert.equal(y.plans.find((p) => p.key === 'growth').available, false);
        assert.equal(y.trialDays, 60);
    });
    it('still shows the packages when Stripe is not configured, but nobody can buy', async () => {
        const { svc } = build({ noGateway: true });
        const c = await svc.catalog('month');
        assert.equal(c.billingEnabled, false);
        assert.equal(c.plans[0].amount, 49);
        assert.ok(c.plans.every((p) => !p.available));
        await assert.rejects(svc.startCheckout('u1', { plan: 'starter' }), (e) => e.statusCode === 503);
    });
});
describe('buying a plan', () => {
    it('creates the Stripe customer once, queues the BidBison account, and sends the person to Stripe Checkout', async () => {
        const b = build();
        const r = await b.svc.startCheckout('u1', { plan: 'starter', interval: 'month' });
        assert.equal(r.url, 'https://checkout.stripe.test/c/1');
        assert.deepEqual(b.stripe.calls, ['createCustomer', 'checkout:price_starter_m:14:true']);
        assert.deepEqual(b.provisioned, ['u1:bidbison']);
        assert.equal(b.store.customers.length, 1);
        await b.svc.startCheckout('u1', { plan: 'starter', interval: 'month' });
        assert.equal(b.stripe.calls.filter((c) => c === 'createCustomer').length, 1);
    });
    it('never trusts a price, trial length or URL from the browser', async () => {
        const b = build();
        await assert.rejects(b.svc.startCheckout('u1', { plan: 'starter', interval: 'month', trialDays: 999 }), (e) => e.name === 'ZodError');
        await assert.rejects(b.svc.startCheckout('u1', { plan: 'enterprise' }), (e) => e.name === 'ZodError');
        await assert.rejects(b.svc.startCheckout('u1', { plan: 'growth', interval: 'year' }), (e) => e.code === 'PLAN_UNAVAILABLE');
    });
    it('uses the 90-day no-card trial when card collection is off', async () => {
        const b = build({ collectCard: false });
        await b.svc.startCheckout('u1', { plan: 'starter', interval: 'year' });
        assert.ok(b.stripe.calls.includes('checkout:price_starter_y:90:false'));
    });
    it('refuses a second plan while one is live, and sends paused / past-due people to add a card', async () => {
        const b = build();
        await subscribe(b);
        await assert.rejects(b.svc.startCheckout('u1', { plan: 'growth' }), (e) => e.code === 'ALREADY_SUBSCRIBED');
        b.stripe.subs.set('sub_1', sub({ status: 'paused' }));
        b.store.subRows[0].status = 'paused';
        await assert.rejects(b.svc.startCheckout('u1', { plan: 'growth' }), (e) => e.code === 'PAYMENT_METHOD_REQUIRED');
    });
    it('allows buying again after the previous subscription ended', async () => {
        const b = build();
        await subscribe(b, { status: 'canceled' });
        const r = await b.svc.startCheckout('u1', { plan: 'growth' });
        assert.ok(r.url);
    });
    it('only confirms a checkout session that belongs to the signed-in person', async () => {
        const b = build();
        await subscribe(b);
        b.stripe.subs.set('sub_1', sub({ status: 'trialing' }));
        const ok = await b.svc.verifyCheckout('u1', 'cs_test_12345678');
        assert.equal(ok.verified, true);
        assert.equal(ok.status, 'trialing');
        await assert.rejects(b.svc.verifyCheckout('u2', 'cs_test_12345678'), (e) => e.statusCode === 404);
        await assert.rejects(b.svc.verifyCheckout('u1', '../etc/passwd'), (e) => e.statusCode === 400);
        await assert.rejects(b.svc.verifyCheckout('u1', undefined), (e) => e.statusCode === 400);
    });
});
describe('Stripe webhook', () => {
    it('rejects a missing or bad signature', async () => {
        const b = build();
        await assert.rejects(b.svc.handleWebhook(Buffer.from('{}'), undefined), (e) => e.statusCode === 400);
        await assert.rejects(b.svc.handleWebhook(Buffer.from('{}'), 'forged'), (e) => e.statusCode === 400);
    });
    it('stores the subscription, mirrors it for the account page and queues the payment status for BidBison', async () => {
        const b = build();
        await subscribe(b);
        assert.equal(b.store.subRows.length, 1);
        assert.equal(b.store.subRows[0].planKey, 'starter');
        assert.equal(b.store.subRows[0].status, 'trialing');
        assert.equal(b.mirror.subs.at(-1).status, 'trial');
        assert.equal(b.mirror.subs.at(-1).plan, 'Starter');
        assert.equal(b.mirror.cards.at(-1).last4, '4242');
        assert.deepEqual((await b.svc.details('u1')).card, { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 });
        const state = await sent(b);
        assert.equal(state.paymentStatus, 'trialing');
        assert.equal(state.renewalDate, NOW + 14 * 86400);
        assert.equal(state.planKey, 'starter');
        assert.deepEqual(b.pushed.map((r) => r.type), ['account.provision']);
    });
    it('ignores a repeated delivery of the same event', async () => {
        const b = build();
        await subscribe(b);
        b.app.status = 'ready'; // from now on every change is one billing.state message
        const first = b.pushed.length;
        b.stripe.setEvent({ id: 'evt_same', type: 'customer.subscription.updated', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: null, checkout: null });
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true });
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true, duplicate: true });
        assert.equal(b.pushed.length, first + 1);
    });
    it('lets Stripe retry when handling fails (the event is forgotten, not lost)', async () => {
        const b = build();
        await b.svc.startCheckout('u1', { plan: 'starter' }); // customer exists, but Stripe does not know sub_1 yet
        b.stripe.setEvent({ id: 'evt_fail', type: 'customer.subscription.created', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: null, checkout: null });
        await assert.rejects(b.svc.handleWebhook(Buffer.from('{}'), 'good'));
        assert.equal(b.store.events.has('evt_fail'), false);
        b.stripe.subs.set('sub_1', sub());
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true });
    });
    it('ignores events for customers it does not manage (BidBison\'s own customers)', async () => {
        const b = build();
        b.stripe.setEvent({ id: 'evt_x', type: 'customer.subscription.updated', customerId: 'cus_someone_else', subscriptionId: 'sub_x', invoice: null, checkout: null });
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true, ignored: true });
        assert.equal(b.store.subRows.length, 0);
    });
    it('reads the subscription from Stripe instead of trusting the event, so a late event cannot move things backwards', async () => {
        const b = build();
        await subscribe(b);
        b.stripe.subs.set('sub_1', sub({ status: 'active' }));
        // an old "trialing" event arrives after the subscription became active
        b.stripe.setEvent({ id: 'evt_old', type: 'customer.subscription.updated', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: null, checkout: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.equal(b.store.subRows[0].status, 'active');
        assert.equal((await sent(b)).paymentStatus, 'active');
    });
    it('records a paid invoice once and updates it, skipping the free trial-start invoice', async () => {
        const b = build();
        await subscribe(b, { status: 'active' });
        const inv = { id: 'in_1', number: 'ABCD-0001', customerId: 'cus_1', subscriptionId: 'sub_1', amountPaidCents: 4900, amountDueCents: 4900, currency: 'USD', status: 'paid', createdAt: NOW };
        b.stripe.setEvent({ id: 'evt_inv', type: 'invoice.payment_succeeded', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: inv, checkout: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.equal(b.mirror.invoices.length, 1);
        assert.equal(b.mirror.invoices[0].number, 'ABCD-0001');
        assert.equal(b.mirror.invoices[0].amountCents, 4900);
        assert.equal(b.mirror.invoices[0].description, 'BidBison Starter plan');
        b.stripe.setEvent({ id: 'evt_inv0', type: 'invoice.payment_succeeded', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: { ...inv, id: 'in_0', number: 'ABCD-0000', amountPaidCents: 0, amountDueCents: 0 }, checkout: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.equal(b.mirror.invoices.length, 1);
    });
    it('passes a failed payment through as past_due, which locks BidBison access', async () => {
        const b = build();
        await subscribe(b, { status: 'active' });
        b.stripe.subs.set('sub_1', sub({ status: 'past_due' }));
        b.stripe.setEvent({ id: 'evt_pf', type: 'invoice.payment_failed', customerId: 'cus_1', subscriptionId: 'sub_1', invoice: { id: 'in_f', number: null, customerId: 'cus_1', subscriptionId: 'sub_1', amountPaidCents: 0, amountDueCents: 4900, currency: 'USD', status: 'open', createdAt: NOW }, checkout: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        const payload = await sent(b);
        assert.equal(payload.paymentStatus, 'past_due');
        assert.equal(hasAccess(payload.paymentStatus), false);
        assert.equal(b.mirror.invoices.at(-1).status, 'due');
    });
    it('adding a card to a paused plan makes it the default, resumes and charges it', async () => {
        const b = build();
        await subscribe(b, { status: 'paused', card: null });
        b.stripe.setEvent({ id: 'evt_setup', type: 'checkout.session.completed', customerId: 'cus_1', subscriptionId: null, invoice: null, checkout: { id: 'cs_test_setup1234', customerId: 'cus_1', status: 'complete', mode: 'setup', subscriptionId: null, setupPaymentMethodId: null, userId: 'u1' } });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.ok(b.stripe.calls.some((c) => c.startsWith('setDefaultCard:')));
        assert.ok(b.stripe.calls.includes('resumeAndCollect'));
        assert.equal((await sent(b)).paymentStatus, 'active');
        assert.ok(b.audits.includes('billing_card_added'));
    });
    it('a late event about an older cancelled subscription does not overwrite the newer one', async () => {
        const b = build();
        await subscribe(b, { id: 'sub_old', status: 'canceled' });
        b.stripe.subs.set('sub_old', sub({ id: 'sub_old', status: 'canceled' }));
        await b.svc.startCheckout('u1', { plan: 'growth' });
        b.stripe.subs.set('sub_new', sub({ id: 'sub_new', status: 'active', priceId: 'price_growth_m' }));
        b.stripe.setEvent({ id: 'evt_new', type: 'customer.subscription.created', customerId: 'cus_1', subscriptionId: 'sub_new', invoice: null, checkout: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        b.stripe.setEvent({ id: 'evt_oldDeleted', type: 'customer.subscription.deleted', customerId: 'cus_1', subscriptionId: 'sub_old', invoice: null, checkout: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.equal((await sent(b)).stripeSubscriptionId, 'sub_new');
        assert.equal((await b.svc.details('u1')).status, 'active');
    });
});
describe('managing a plan', () => {
    it('switches tier without proration inside a cycle, and prorates a monthly/yearly switch', async () => {
        const b = build();
        await subscribe(b, { status: 'active' });
        await b.svc.changePlan('u1', { plan: 'growth', interval: 'month' });
        assert.ok(b.stripe.calls.includes('changePrice:price_growth_m:false'));
        await b.svc.changePlan('u1', { plan: 'starter', interval: 'year' });
        assert.ok(b.stripe.calls.includes('changePrice:price_starter_y:true'));
        assert.equal(b.store.subRows[0].planKey, 'starter');
        assert.equal(b.store.subRows[0].billingInterval, 'year');
    });
    it('refuses to change to the plan the person is already on, or without a live plan', async () => {
        const b = build();
        await assert.rejects(b.svc.changePlan('u1', { plan: 'growth' }), (e) => e.code === 'NO_SUBSCRIPTION');
        await subscribe(b, { status: 'active' });
        await assert.rejects(b.svc.changePlan('u1', { plan: 'starter', interval: 'month' }), (e) => e.code === 'SAME_PLAN');
    });
    it('cancels a paid plan at the period end and a trial straight away', async () => {
        const paid = build();
        await subscribe(paid, { status: 'active' });
        const after = await paid.svc.cancel('u1', { reason: 'Too expensive' });
        assert.ok(paid.stripe.calls.includes('cancelAtPeriodEnd:true'));
        assert.equal(after.status, 'canceling');
        assert.equal(after.hasAccess, true);
        assert.equal((await sent(paid)).paymentStatus, 'canceling');
        await assert.rejects(paid.svc.cancel('u1', {}), (e) => e.code === 'ALREADY_CANCELING');
        const trial = build();
        await subscribe(trial);
        const ended = await trial.svc.cancel('u1', {});
        assert.ok(trial.stripe.calls.includes('cancelNow'));
        assert.equal(ended.status, 'canceled');
        assert.equal(ended.hasAccess, false);
    });
    it('can undo a cancellation that has not happened yet', async () => {
        const b = build();
        await subscribe(b, { status: 'active' });
        await b.svc.cancel('u1', {});
        const back = await b.svc.reactivate('u1');
        assert.equal(back.status, 'active');
        await assert.rejects(b.svc.reactivate('u1'), (e) => e.code === 'NOT_CANCELING');
    });
    it('refreshes from Stripe when a webhook was missed (self-heal)', async () => {
        const b = build();
        await b.svc.startCheckout('u1', { plan: 'starter' });
        b.stripe.subs.set('sub_1', sub({ status: 'trialing' })); // person paid, but no webhook has arrived
        const d = await b.svc.details('u1');
        assert.equal(d.status, 'trialing');
        assert.equal(d.canChange, true);
    });
    it('opens the card page only for someone who has a plan', async () => {
        const b = build();
        await assert.rejects(b.svc.startCardSession('u1'), (e) => e.code === 'NO_SUBSCRIPTION');
        await subscribe(b, { status: 'paused', card: null });
        assert.ok((await b.svc.startCardSession('u1')).url);
    });
});
describe('saving a card with no charge (onboarding card page)', () => {
    const setupEvent = (id, evt = `evt_${Math.random()}`) => ({ id: evt, type: 'setup_intent.succeeded', customerId: 'cus_1', subscriptionId: null, invoice: null, checkout: null, setupIntentId: id });
    it('is off without Stripe or without the publishable key', async () => {
        assert.equal(build({ noGateway: true }).svc.cardSetupEnabled, false);
        const b = build({ publishableKey: '' });
        assert.deepEqual(await b.svc.cardStatus('u1'), { enabled: false, card: null });
        await assert.rejects(b.svc.startCardSetup('u1'), (e) => e.statusCode === 503);
    });
    it('makes one Stripe customer per person and hands the page a SetupIntent secret', async () => {
        const b = build();
        const first = await b.svc.startCardSetup('u1');
        assert.deepEqual(first, { clientSecret: 'seti_fake_1_secret_x', publishableKey: 'pk_test_123' });
        await b.svc.startCardSetup('u1');
        // The same customer serves BidBison checkout later: still one customer.
        await b.svc.startCheckout('u1', { plan: 'starter', interval: 'month' });
        assert.equal(b.stripe.calls.filter((c) => c === 'createCustomer').length, 1);
        assert.equal(b.store.customers.length, 1);
        assert.equal(b.store.customers[0].app, 'platform');
    });
    it('saves the card as the default once Stripe says the setup succeeded, and only then', async () => {
        const b = build();
        await b.svc.startCardSetup('u1');
        assert.equal((await b.svc.confirmCardSetup('u1', { setupIntentId: 'seti_fake_1' })).saved, false); // not confirmed in the browser yet
        b.stripe.completeSetup('seti_fake_1');
        const result = await b.svc.confirmCardSetup('u1', { setupIntentId: 'seti_fake_1' });
        assert.equal(result.saved, true);
        assert.deepEqual(result.card, { brand: 'mastercard', last4: '4444', expMonth: 1, expYear: 2031 });
        assert.ok(b.stripe.calls.includes('setDefaultCard:-:pm_seti_fake_1'));
        assert.equal(b.mirror.cards.at(-1).stripePaymentMethodId, 'pm_seti_fake_1');
        assert.ok(b.audits.includes('billing_card_saved'));
        assert.deepEqual((await b.svc.cardStatus('u1')).card, result.card);
        // The webhook for the same setup arrives afterwards: nothing is done twice.
        b.stripe.setEvent(setupEvent('seti_fake_1'));
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.equal(b.stripe.calls.filter((c) => c.startsWith('setDefaultCard:')).length, 1);
    });
    it('refuses someone else\'s setup, a bad id, and reports a declined card', async () => {
        const b = build();
        await b.svc.startCardSetup('u1');
        await assert.rejects(b.svc.confirmCardSetup('u1', { setupIntentId: 'pi_123' }), (e) => e.name === 'ZodError');
        await assert.rejects(b.svc.confirmCardSetup('u2', { setupIntentId: 'seti_fake_1' }), (e) => e.statusCode === 404); // u2 has no customer
        b.stripe.intents.push({ id: 'seti_other1', customerId: 'cus_someone_else', status: 'succeeded', paymentMethodId: 'pm_x', card: null, userId: 'u9', lastError: null });
        await assert.rejects(b.svc.confirmCardSetup('u1', { setupIntentId: 'seti_other1' }), (e) => e.statusCode === 404);
        b.stripe.completeSetup('seti_fake_1', 'requires_payment_method'); // the bank said no
        await assert.rejects(b.svc.confirmCardSetup('u1', { setupIntentId: 'seti_fake_1' }), (e) => e.code === 'CARD_DECLINED');
        assert.equal(b.mirror.cards.length, 0);
    });
    it('finishes from the webhook when the page was closed, but never lets an older card replace a newer one', async () => {
        const b = build();
        await b.svc.startCardSetup('u1');
        await b.svc.startCardSetup('u1');
        b.stripe.completeSetup('seti_fake_1');
        b.stripe.completeSetup('seti_fake_2');
        b.stripe.setEvent(setupEvent('seti_fake_2'));
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true });
        assert.equal(b.mirror.cards.at(-1).stripePaymentMethodId, 'pm_seti_fake_2');
        b.stripe.setEvent(setupEvent('seti_fake_1')); // late event about the first card
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.equal(b.mirror.cards.at(-1).stripePaymentMethodId, 'pm_seti_fake_2');
        assert.deepEqual(b.stripe.calls.filter((c) => c.startsWith('setDefaultCard:')), ['setDefaultCard:-:pm_seti_fake_2']);
    });
    it('puts an existing BidBison plan on the new card and brings a paused plan back', async () => {
        const b = build({ collectCard: false });
        await subscribe(b, { status: 'paused', card: null });
        await b.svc.startCardSetup('u1');
        b.stripe.completeSetup('seti_fake_1');
        await b.svc.confirmCardSetup('u1', { setupIntentId: 'seti_fake_1' });
        assert.ok(b.stripe.calls.includes('setDefaultCard:sub_1:pm_seti_fake_1'));
        assert.ok(b.stripe.calls.includes('resumeAndCollect'));
        assert.equal(b.store.subRows[0].status, 'active');
    });
});
describe('one Stripe customer for every app', () => {
    it('leaves another app\'s subscription and invoices alone', async () => {
        const b = build();
        await subscribe(b);
        const before = b.pushed.length;
        b.stripe.subs.set('sub_sqi', sub({ id: 'sub_sqi', metadata: { app: 'sellerqi', esfUserId: 'u1' } }));
        b.stripe.setEvent({ id: 'evt_sqi', type: 'customer.subscription.created', customerId: 'cus_1', subscriptionId: 'sub_sqi', invoice: null, checkout: null, setupIntentId: null });
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true, ignored: true });
        b.stripe.setEvent({ id: 'evt_sqi_inv', type: 'invoice.payment_succeeded', customerId: 'cus_1', subscriptionId: 'sub_sqi', invoice: { id: 'in_sqi', number: 'S-1', customerId: 'cus_1', subscriptionId: 'sub_sqi', amountPaidCents: 29900, amountDueCents: 29900, currency: 'USD', status: 'paid', createdAt: NOW }, checkout: null, setupIntentId: null });
        assert.deepEqual(await b.svc.handleWebhook(Buffer.from('{}'), 'good'), { received: true, ignored: true });
        assert.equal(b.store.subRows.length, 1);
        assert.equal(b.mirror.invoices.length, 0);
        assert.equal(b.pushed.length, before);
    });
});
describe('starting a plan on the saved card (no Stripe page)', () => {
    const withCard = async (b) => {
        const { clientSecret } = await b.svc.startCardSetup('u1');
        b.stripe.completeSetup(clientSecret.replace('_secret_x', ''));
        await b.svc.confirmCardSetup('u1', { setupIntentId: clientSecret.replace('_secret_x', '') });
    };
    it('needs a saved card first', async () => {
        const b = build();
        await assert.rejects(() => b.svc.subscribe('u1', { plan: 'starter', interval: 'month' }), (e) => e.code === 'PAYMENT_METHOD_REQUIRED');
        assert.equal(b.stripe.calls.some((c) => c.startsWith('subscribe:')), false);
    });
    it('charges the saved card with the server-side trial and queues the BidBison account set-up once', async () => {
        const b = build();
        await withCard(b);
        const r = await b.svc.subscribe('u1', { plan: 'starter', interval: 'month' });
        assert.ok(b.stripe.calls.includes('subscribe:price_starter_m:pm_seti_fake_1:14'));
        assert.equal(r.requiresAction, false);
        assert.equal(r.hasAccess, true);
        assert.equal(b.store.subRows.length, 1);
        assert.deepEqual(b.pushed.map((p) => p.type), ['account.provision']);
        assert.deepEqual(b.provisioned, ['u1:bidbison']);
        // Stripe's own subscription.created event for it: the set-up message is still waiting, so nothing new is queued.
        b.stripe.setEvent({ id: 'evt_c1', type: 'customer.subscription.created', customerId: 'cus_1', subscriptionId: b.store.subRows[0].stripeSubscriptionId, invoice: null, checkout: null, setupIntentId: null });
        await b.svc.handleWebhook(Buffer.from('{}'), 'good');
        assert.deepEqual(b.pushed.map((p) => p.type), ['account.provision']);
    });
    it('once the account exists in BidBison, every change is a billing.state message (cancel included)', async () => {
        const b = build();
        await withCard(b);
        await b.svc.subscribe('u1', { plan: 'starter', interval: 'month' });
        b.pushed.forEach((p) => { p.status = 'sent'; });
        b.app.status = 'ready';
        await b.svc.cancel('u1', {});
        assert.deepEqual(b.pushed.map((p) => p.type), ['account.provision', 'billing.state']);
    });
    it('returns the 3-D Secure step to the page and does not set up the account until the payment goes through', async () => {
        const b = build();
        await withCard(b);
        b.stripe.nextCreate.status = 'incomplete';
        b.stripe.nextCreate.action = { kind: 'payment', clientSecret: 'pi_1_secret_x' };
        const r = await b.svc.subscribe('u1', { plan: 'scale', interval: 'month' });
        assert.equal(r.requiresAction, true);
        assert.deepEqual(r.action, { kind: 'payment', clientSecret: 'pi_1_secret_x' });
        assert.equal(r.publishableKey, 'pk_test_123');
        assert.equal(b.pushed.length, 0);
        // Trying again replaces the abandoned attempt instead of leaving two subscriptions that could both be charged.
        b.stripe.nextCreate.status = 'trialing';
        b.stripe.nextCreate.action = null;
        await b.svc.subscribe('u1', { plan: 'scale', interval: 'month' });
        assert.ok(b.stripe.calls.includes('cancelNow'));
        assert.deepEqual(b.pushed.map((p) => p.type), ['account.provision']);
    });
    it('refuses a second plan while one is live', async () => {
        const b = build();
        await withCard(b);
        await b.svc.subscribe('u1', { plan: 'starter', interval: 'month' });
        await assert.rejects(() => b.svc.subscribe('u1', { plan: 'growth', interval: 'month' }), (e) => e.code === 'ALREADY_SUBSCRIBED');
    });
});
describe('a person still paying BidBison directly (no double billing)', () => {
    const withCard = async (b) => {
        const { clientSecret } = await b.svc.startCardSetup('u1');
        b.stripe.completeSetup(clientSecret.replace('_secret_x', ''));
        await b.svc.confirmCardSetup('u1', { setupIntentId: clientSecret.replace('_secret_x', '') });
    };
    const live = async () => ({ selfServe: true, status: 'canceling', renewalDate: NOW + 5 * 86400 });
    it('refuses to start an eStore Factory plan, on the saved card or through checkout, and charges nothing', async () => {
        const asked = [];
        const b = build({ selfServe: async (u) => { asked.push(u.email); return live(u); } });
        await withCard(b);
        await assert.rejects(b.svc.subscribe('u1', { plan: 'starter', interval: 'month' }), (e) => {
            assert.equal(e.statusCode, 409);
            assert.equal(e.code, 'SELF_SERVE_ACTIVE');
            assert.match(e.message, /ends on 2026-06-06/);
            return true;
        });
        await assert.rejects(b.svc.startCheckout('u1', { plan: 'starter', interval: 'month' }), (e) => e.code === 'SELF_SERVE_ACTIVE');
        assert.deepEqual(asked, ['u1@example.com', 'u1@example.com']);
        assert.equal(b.stripe.calls.some((c) => c.startsWith('subscribe:') || c.startsWith('checkout')), false);
        assert.equal(b.store.subRows.length, 0);
        assert.ok(b.audits.includes('billing_self_serve_blocked'));
    });
    it('goes ahead when BidBison says there is no live subscription of its own', async () => {
        const b = build({ selfServe: async () => ({ selfServe: false }) });
        await withCard(b);
        await b.svc.subscribe('u1', { plan: 'starter', interval: 'month' });
        assert.equal(b.store.subRows.length, 1);
    });
    it('asks BidBison with a signed call and fails closed when it cannot get an answer', async () => {
        const calls = [];
        const answer = (status, body) => async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); };
        const check = (fetchImpl, url = 'https://bb.internal/internal/v1') => bidbisonSelfServeChecker({ internalUrl: () => url, mintToken: (app, scopes) => `tok:${app}:${scopes.join(' ')}`, fetch: fetchImpl });
        const user = { id: 'u1', email: 'a@b.co' };
        assert.deepEqual(await check(answer(200, { data: { selfServe: false } }))(user), { selfServe: false });
        assert.equal(calls[0].url, 'https://bb.internal/internal/v1/accounts/check');
        assert.equal(calls[0].init.headers.authorization, 'Bearer tok:bidbison:accounts:read');
        assert.deepEqual(JSON.parse(calls[0].init.body), { sfUserId: 'u1', email: 'a@b.co' });
        assert.deepEqual(await check(answer(200, { data: { selfServe: true, status: 'active', renewalDate: 5 } }))(user), { selfServe: true, status: 'active', renewalDate: 5 });
        for (const bad of [answer(500, {}), answer(200, { nope: 1 }), async () => { throw new TypeError('fetch failed'); }]) {
            await assert.rejects(check(bad)(user), (e) => e.statusCode === 503 && e.code === 'BIDBISON_UNREACHABLE');
        }
        assert.equal(await check(answer(200, {}), '')(user), null); // not set up: nothing to ask
    });
});
