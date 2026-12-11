require('./setup.js');
const assert = require('assert/strict');
const { RefunzoBillingService, minorUnits } = require('../../esf/services/refunzoBillingService.js');
const { refunzoPayloadBuilders } = require('../../esf/workers/refunzoPayloads.js');
const USER = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const DAY = 24 * 3600 * 1000;
const START = Date.parse('2026-12-05T10:00:00Z');
// An in-memory CommissionStore with the same rules as the MySQL one.
const memoryStore = () => {
    const usages = new Map();
    const invoices = new Map();
    const store = {
        addUsage: async (row) => {
            const existing = [...usages.values()].find((u) => u.app === row.app && u.externalRef === row.externalRef);
            if (existing)
                return { record: existing, created: false };
            const record = { status: 'recorded', commissionInvoiceId: null, ...row };
            usages.set(record.id, record);
            return { record, created: true };
        },
        findUsageByRef: async (app, ref) => [...usages.values()].find((u) => u.app === app && u.externalRef === ref),
        pendingUsage: async (app) => [...usages.values()].filter((u) => u.app === app && u.status === 'recorded'),
        markUsageInvoiced: async (id, invoiceId) => {
            const u = usages.get(id);
            if (!u || u.status !== 'recorded')
                return false;
            usages.set(id, { ...u, status: 'invoiced', commissionInvoiceId: invoiceId });
            return true;
        },
        findDraftInvoice: async (userId, app, period, currency) => [...invoices.values()].find((i) => i.userId === userId && i.app === app && i.period === period && i.currency === currency && i.status === 'draft'),
        createInvoice: async (row) => {
            const full = { stripeInvoiceId: null, number: null, hostedUrl: null, attempts: 0, lastError: null, paidAt: null, updatedAt: new Date(), ...row };
            invoices.set(full.id, full);
            return full;
        },
        findInvoice: async (id) => invoices.get(id),
        findInvoiceByStripeId: async (id) => [...invoices.values()].find((i) => i.stripeInvoiceId === id),
        updateInvoice: async (id, set) => { invoices.set(id, { ...invoices.get(id), ...set }); },
        addToInvoice: async (id, amount) => { const i = invoices.get(id); invoices.set(id, { ...i, amountMinor: i.amountMinor + amount }); },
        transitionInvoice: async (id, from, set) => {
            const i = invoices.get(id);
            if (!i || !from.includes(i.status))
                return false;
            invoices.set(id, { ...i, ...set });
            return true;
        },
        dueInvoices: async (app, now) => [...invoices.values()].filter((i) => i.app === app && ['draft', 'open', 'failed'].includes(i.status) && i.chargeAfter && i.chargeAfter <= now),
        unpaidInvoices: async (userId, app) => [...invoices.values()].filter((i) => i.userId === userId && i.app === app && i.status === 'failed')
    };
    return { store, usages, invoices };
};
const world = () => {
    const { store, usages, invoices } = memoryStore();
    let now = START;
    let invSeq = 0;
    const stripeInvoices = new Map();
    const itemKeys = new Set();
    const draftKeys = new Map();
    const pushed = [];
    const accountInvoices = [];
    let card = { stripePaymentMethodId: 'pm_1' };
    let bank = 'pays';
    const gateway = {
        createCustomer: async () => ({ id: 'cus_1' }),
        createDraftInvoice: async (input) => {
            const known = draftKeys.get(input.idempotencyKey);
            if (known)
                return stripeInvoices.get(known);
            const inv = {
                id: `in_${++invSeq}`, number: null, customerId: 'cus_1', subscriptionId: null, amountPaidCents: 0, amountDueCents: 0, currency: input.currency,
                status: 'draft', createdAt: now / 1000, billingReason: 'manual', periodEnd: null, paidAt: null, metadata: input.metadata, hostedUrl: null, items: []
            };
            stripeInvoices.set(inv.id, inv);
            draftKeys.set(input.idempotencyKey, inv.id);
            return inv;
        },
        addInvoiceItem: async (input) => {
            if (itemKeys.has(input.idempotencyKey))
                return; // Stripe answers a repeated key with the first result
            itemKeys.add(input.idempotencyKey);
            const inv = stripeInvoices.get(input.invoiceId);
            assert.equal(inv.status, 'draft', 'items only go on drafts');
            inv.items.push({ amount: input.amountMinor, key: input.idempotencyKey });
            inv.amountDueCents += input.amountMinor;
        },
        finalizeInvoice: async (id) => {
            const inv = stripeInvoices.get(id);
            if (inv.status === 'draft')
                Object.assign(inv, { status: 'open', number: `RFZ-${id}`, hostedUrl: `https://invoice.stripe.test/${id}` });
            return { ...inv };
        },
        payInvoice: async (id, pm) => {
            const inv = stripeInvoices.get(id);
            if (bank === 'pays' && pm) {
                Object.assign(inv, { status: 'paid', amountPaidCents: inv.amountDueCents, paidAt: now / 1000 });
                return { invoice: { ...inv }, error: null };
            }
            return { invoice: { ...inv }, error: pm ? 'Your card was declined.' : 'No payment method.' };
        },
        getInvoice: async (id) => ({ ...stripeInvoices.get(id) })
    };
    const service = new RefunzoBillingService({
        gateway, rate: 0.15, noticeDays: 5, store,
        customers: { findCustomer: async () => ({ stripeCustomerId: 'cus_1' }), saveCustomer: async () => ({ stripeCustomerId: 'cus_1' }) },
        users: { findById: async (id) => ({ id, email: 'a@b.c', firstName: 'A', lastName: 'B' }) },
        accounts: {
            paymentMethod: async () => card,
            insertInvoice: async (row) => { accountInvoices.push(row); }
        },
        push: {
            add: async (row) => { pushed.push(row); return 'outbox-id'; },
            hasOpen: async () => false
        },
        now: () => now
    });
    return {
        service, store, usages, invoices, stripeInvoices, pushed, accountInvoices,
        advance: (ms) => { now += ms; },
        setCard: (value) => { card = value; },
        setBank: (value) => { bank = value; }
    };
};
const usage = (overrides = {}) => ({ period: '2026-11', region: 'USA', totalReimbursed: 1234.56, currency: 'USD', reportId: 101, ...overrides });
describe('Refunzo commission: recording usage', () => {
    let w;
    beforeEach(() => { w = world(); });
    it('stores 15% of the reimbursements in the smallest currency unit', async () => {
        const result = await w.service.recordUsage(USER, usage());
        assert.deepEqual({ ...result, usageId: undefined }, { usageId: undefined, status: 'recorded', amountMinor: 123456, commissionMinor: 18518, currency: 'USD', duplicate: false });
    });
    it('counts yen in whole yen', async () => {
        assert.equal(minorUnits('JPY'), 1);
        const result = await w.service.recordUsage(USER, usage({ region: 'JPN', currency: 'jpy', totalReimbursed: 10_001, reportId: 'r-9' }));
        assert.equal(result.amountMinor, 10_001);
        assert.equal(result.commissionMinor, 1500);
    });
    it('records the same report once', async () => {
        const first = await w.service.recordUsage(USER, usage());
        const again = await w.service.recordUsage(USER, usage({ totalReimbursed: 9999 }));
        assert.equal(again.usageId, first.usageId);
        assert.equal(again.duplicate, true);
        assert.equal(again.amountMinor, 123456, 'the first figure stands');
        assert.equal(w.usages.size, 1);
    });
    it('skips a month with nothing recovered', async () => {
        const result = await w.service.recordUsage(USER, usage({ totalReimbursed: 0 }));
        assert.equal(result.status, 'skipped');
        assert.equal(await w.service.invoiceDue(), 0);
        assert.equal(w.stripeInvoices.size, 0);
    });
    it('refuses a month in the future, a bad period and another person\'s report', async () => {
        await assert.rejects(w.service.recordUsage(USER, usage({ period: '2027-01' })), /not happened yet/);
        await assert.rejects(w.service.recordUsage(USER, usage({ period: '2026-13' })));
        await assert.rejects(w.service.recordUsage(USER, usage({ totalReimbursed: -1 })));
        await assert.rejects(w.service.recordUsage(USER, usage({ extra: true })));
        await w.service.recordUsage(USER, usage());
        await assert.rejects(w.service.recordUsage(OTHER, usage()), /another person/);
    });
    it('refuses a rate outside 0..1', () => {
        assert.throws(() => new RefunzoBillingService({ gateway: null, rate: 15, noticeDays: 5 }), /between 0 and 1/);
    });
});
describe('Refunzo commission: invoicing and charging', () => {
    let w;
    beforeEach(() => { w = world(); });
    it('puts every region of a month on one draft invoice and charges it after the notice period', async () => {
        await w.service.recordUsage(USER, usage({ region: 'USA', totalReimbursed: 1000, reportId: 1 }));
        await w.service.recordUsage(USER, usage({ region: 'CAN', totalReimbursed: 200, reportId: 2 }));
        assert.equal(await w.service.invoiceDue(), 2);
        assert.equal(w.invoices.size, 1);
        const [row] = [...w.invoices.values()];
        assert.equal(row.amountMinor, 18000);
        assert.equal(w.stripeInvoices.get(row.stripeInvoiceId).items.length, 2);
        // Not yet: the notice period is 5 days.
        assert.equal(await w.service.chargeDue(), 0);
        assert.equal(w.invoices.get(row.id).status, 'draft');
        // A region reported later in the notice period joins the same invoice.
        await w.service.recordUsage(USER, usage({ region: 'MEX', totalReimbursed: 100, reportId: 3 }));
        await w.service.invoiceDue();
        assert.equal(w.invoices.get(row.id).amountMinor, 19500);
        w.advance(5 * DAY + 1);
        assert.equal(await w.service.chargeDue(), 1);
        const paid = w.invoices.get(row.id);
        assert.equal(paid.status, 'paid');
        assert.equal(paid.number, `RFZ-${row.stripeInvoiceId}`);
        assert.deepEqual(w.accountInvoices.map((i) => [i.app, i.amountCents, i.currency]), [['refunzo', 19500, 'USD']]);
        assert.deepEqual(w.pushed.map((p) => [p.app, p.type]), [['refunzo', 'billing.state']]);
        // Nothing more to do, and a second round changes nothing.
        assert.equal(await w.service.chargeDue(), 0);
        assert.equal(w.accountInvoices.length, 1);
    });
    it('keeps months and currencies on separate invoices, and usage after a charge on a new one', async () => {
        await w.service.recordUsage(USER, usage({ reportId: 1 }));
        await w.service.recordUsage(USER, usage({ reportId: 2, period: '2026-10' }));
        await w.service.recordUsage(USER, usage({ reportId: 3, region: 'GBR', currency: 'GBP' }));
        await w.service.invoiceDue();
        assert.equal(w.invoices.size, 3);
        w.advance(5 * DAY + 1);
        await w.service.chargeDue();
        await w.service.recordUsage(USER, usage({ reportId: 4, region: 'CAN' }));
        await w.service.invoiceDue();
        assert.equal(w.invoices.size, 4, 'a paid invoice is never reopened');
    });
    it('marks a declined charge failed, tells Refunzo, retries, and clears the state once paid', async () => {
        await w.service.recordUsage(USER, usage());
        await w.service.invoiceDue();
        w.advance(5 * DAY + 1);
        w.setBank('declines');
        await w.service.chargeDue();
        const [row] = [...w.invoices.values()];
        assert.equal(row.status, 'failed');
        assert.equal(row.attempts, 1);
        assert.equal(row.lastError, 'Your card was declined.');
        const state = await w.service.billingState(USER);
        assert.equal(state.status, 'payment_failed');
        assert.equal(state.unpaid[0].amount, 185.18);
        assert.equal(state.unpaid[0].hostedUrl, `https://invoice.stripe.test/${row.stripeInvoiceId}`);
        assert.equal(w.pushed.length, 1);
        // Retried after 3 days, not before.
        w.advance(DAY);
        await w.service.chargeDue();
        assert.equal(w.invoices.get(row.id).attempts, 1);
        w.setBank('pays');
        w.advance(2 * DAY + 1);
        await w.service.chargeDue();
        assert.equal(w.invoices.get(row.id).status, 'paid');
        assert.equal((await w.service.billingState(USER)).status, 'active');
        assert.equal(w.pushed.length, 2);
    });
    it('stops retrying after 4 attempts but still counts the invoice as owed', async () => {
        await w.service.recordUsage(USER, usage());
        await w.service.invoiceDue();
        w.setCard(undefined);
        for (let i = 0; i < 6; i += 1) {
            w.advance(5 * DAY);
            await w.service.chargeDue();
        }
        const [row] = [...w.invoices.values()];
        assert.equal(row.attempts, 4);
        assert.equal(row.chargeAfter, null);
        assert.equal(row.lastError, 'No payment method.');
        assert.equal((await w.service.billingState(USER)).status, 'payment_failed');
    });
    it('finishes a charge a stopped worker left open without charging twice', async () => {
        await w.service.recordUsage(USER, usage());
        await w.service.invoiceDue();
        w.advance(5 * DAY + 1);
        const [row] = [...w.invoices.values()];
        // The worker stopped after Stripe took the money but before the row was updated.
        await w.store.transitionInvoice(row.id, ['draft'], { status: 'open', attempts: 1 });
        const inv = w.stripeInvoices.get(row.stripeInvoiceId);
        Object.assign(inv, { status: 'paid', amountPaidCents: inv.amountDueCents, number: 'RFZ-1', paidAt: START / 1000 });
        await w.service.chargeDue();
        assert.equal(w.invoices.get(row.id).status, 'paid');
        assert.equal(w.accountInvoices.length, 1);
    });
    it('a usage added twice to Stripe (stopped mid-way) is billed once', async () => {
        await w.service.recordUsage(USER, usage());
        await w.service.invoiceDue();
        const [u] = [...w.usages.values()];
        // Pretend the usage was never marked: the next round adds it again with the same idempotency key.
        w.usages.set(u.id, { ...u, status: 'recorded', commissionInvoiceId: null });
        await w.service.invoiceDue();
        const [row] = [...w.invoices.values()];
        assert.equal(w.stripeInvoices.get(row.stripeInvoiceId).items.length, 1);
    });
});
describe('Refunzo commission: webhook', () => {
    it('records a payment the person made on the hosted invoice page', async () => {
        const w = world();
        await w.service.recordUsage(USER, usage());
        await w.service.invoiceDue();
        w.advance(5 * DAY + 1);
        w.setBank('declines');
        await w.service.chargeDue();
        const [row] = [...w.invoices.values()];
        const inv = w.stripeInvoices.get(row.stripeInvoiceId);
        Object.assign(inv, { status: 'paid', amountPaidCents: inv.amountDueCents, paidAt: START / 1000 + 6 * 86400 });
        const event = { id: 'evt_1', type: 'invoice.paid', customerId: 'cus_1', subscriptionId: null, invoice: { ...inv, status: 'open' }, checkout: null,
            setupIntentId: null, paymentIntentId: null, refund: null };
        assert.equal(await w.service.handleEvent(USER, event), true);
        assert.equal(w.invoices.get(row.id).status, 'paid');
        assert.equal((await w.service.billingState(USER)).status, 'active');
        // Someone else's invoice (no refunzo metadata) is not ours.
        assert.equal(await w.service.handleEvent(USER, { ...event, invoice: { ...inv, metadata: { app: 'sellerqi' } } }), false);
        assert.equal(await w.service.handleEvent(USER, { ...event, type: 'customer.subscription.updated' }), false);
    });
    it('a voided invoice stops counting against the person', async () => {
        const w = world();
        await w.service.recordUsage(USER, usage());
        await w.service.invoiceDue();
        w.advance(5 * DAY + 1);
        w.setBank('declines');
        await w.service.chargeDue();
        const [row] = [...w.invoices.values()];
        const inv = w.stripeInvoices.get(row.stripeInvoiceId);
        inv.status = 'void';
        await w.service.handleEvent(USER, { id: 'evt_2', type: 'invoice.voided', customerId: 'cus_1', subscriptionId: null, invoice: { ...inv },
            checkout: null, setupIntentId: null, paymentIntentId: null, refund: null });
        assert.equal(w.invoices.get(row.id).status, 'void');
        assert.equal((await w.service.billingState(USER)).status, 'active');
    });
});
describe('Refunzo payloads', () => {
    const row = (type) => ({ id: 'o1', seq: 7, app: 'refunzo', type, userId: USER, aggregateId: null, data: null });
    const ready = [];
    const builders = refunzoPayloadBuilders({
        users: { findById: async () => ({ id: USER, email: 'a@b.c', firstName: 'A', lastName: 'B', phone: '' }) },
        amazon: {
            listAccountsWithTokens: async () => [{
                    marketplaceId: 'ATVPDKIKX0DER', countryCode: 'US', region: 'NA', sellingPartnerId: 'A1', spApiRefreshToken: 'Atzr|secret', sellerName: 'Shop',
                    adsRefreshToken: 'Atzr|ads', adsProfileId: '123'
                }]
        },
        appAccounts: { markReady: async (...args) => { ready.push(args); } },
        billing: { billingState: async () => ({ status: 'payment_failed', unpaid: [] }) }
    });
    it('sends the person and their SP-API tokens, without the Ads connection', async () => {
        const built = await builders['account.provision'].build(row('account.provision'));
        assert.equal(built?.path, '/accounts');
        assert.equal(built?.scope, 'accounts:write');
        const body = built.body;
        assert.equal(body.user.sfUserId, USER);
        assert.equal(body.user.phone, null);
        assert.deepEqual(Object.keys(body.amazon), ['spApi']);
        await builders['account.provision'].onAccepted(row('account.provision'), { data: { appUserRef: 42 } });
        assert.deepEqual(ready, [[USER, 'refunzo', '42']]);
    });
    it('sends the billing state as it is now, with the row\'s seq', async () => {
        const built = await builders['billing.state'].build(row('billing.state'));
        assert.deepEqual(built, { path: '/billing-state', scope: 'billing:write', body: { sfUserId: USER, seq: 7, status: 'payment_failed', unpaid: [] } });
    });
});
