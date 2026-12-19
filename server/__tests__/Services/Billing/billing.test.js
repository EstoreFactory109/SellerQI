// eStore Factory billing (Services/Billing): one Stripe customer and card per person, BidBison plans,
// Refunzo commission, the Stripe webhook part and the billing page's data. Runs against a real MongoDB
// (in memory) with a fake Stripe; each test is skipped when there is no mongod to start.
require('../../helpers/platformSetup.js');

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const User = require('../../../models/user-auth/userModel.js');
const FixItPurchase = require('../../../models/system/FixItPurchaseModel.js');
const FixItSubscription = require('../../../models/system/FixItSubscriptionModel.js');
const BillingAccount = require('../../../models/billing/BillingAccountModel.js');
const ProductSubscription = require('../../../models/billing/ProductSubscriptionModel.js');
const CustomerInvoice = require('../../../models/billing/CustomerInvoiceModel.js');
const RefunzoUsage = require('../../../models/billing/RefunzoUsageModel.js');
const CommissionInvoice = require('../../../models/billing/CommissionInvoiceModel.js');
const StripeEvent = require('../../../models/billing/StripeEventModel.js');
const BillingAccounts = require('../../../Services/Billing/BillingAccounts.js');
const InvoiceLedger = require('../../../Services/Billing/InvoiceLedger.js');
const PlatformWebhook = require('../../../Services/Billing/PlatformWebhook.js');
const { overview } = require('../../../Services/Billing/BillingOverview.js');
const { BidBisonBillingService } = require('../../../Services/Billing/BidBisonBillingService.js');
const { RefunzoCommissionService } = require('../../../Services/Billing/RefunzoCommissionService.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });

const DAY = 24 * 3600 * 1000;
const PRICES = { starter: { month: 'price_starter_m', year: 'price_starter_y' }, growth: { month: 'price_growth_m', year: '' }, scale: { month: '', year: '' }, unlimited: { month: '', year: '' } };

let people = 0;
let stripeIds = 0; // shared by every fake Stripe, so ids never repeat across tests (real Stripe ids are unique)
const newPerson = async () => {
    people += 1;
    const _id = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id, email: `p${people}@example.com`, firstName: 'Ada', lastName: `Person${people}`, sfUserId: `sf-${people}` });
    return String(_id);
};

/** A Stripe stand-in that keeps customers, subscriptions, setup intents and invoices in memory. */
const fakeStripe = () => {
    const s = { customers: new Map(), subs: new Map(), setupIntents: new Map(), invoices: new Map(), calls: [], payFails: false };
    const id = (prefix) => `${prefix}_${(stripeIds += 1)}`;
    const nowSec = () => Math.floor(Date.now() / 1000);
    const sub = (x) => ({ ...x });
    s.gateway = {
        createCustomer: async ({ userId, email }) => { const c = { id: id('cus'), userId, email }; s.customers.set(c.id, c); s.calls.push(['createCustomer', userId]); return { id: c.id }; },
        customerExists: async (cid) => s.customers.has(cid),
        getPrice: async (priceId) => ({ amountCents: priceId.startsWith('price_growth') ? 7900 : 4900, currency: 'USD' }),
        createSubscription: async ({ customerId, priceId, paymentMethodId, planKey, trialDays }) => {
            const x = {
                id: id('sub'), customerId, status: trialDays ? 'trialing' : 'active', cancelAtPeriodEnd: false, canceledAt: null, itemId: id('si'), priceId,
                interval: priceId.endsWith('_y') ? 'year' : 'month', amountCents: 4900, currency: 'USD', currentPeriodStart: nowSec(), currentPeriodEnd: nowSec() + 30 * 86400,
                trialStart: trialDays ? nowSec() : null, trialEnd: trialDays ? nowSec() + trialDays * 86400 : null,
                card: { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 }, metadata: { platform: 'estorefactory', product: 'bidbison', plan: planKey }, paymentMethodId,
            };
            s.subs.set(x.id, x);
            s.calls.push(['createSubscription', planKey, trialDays]);
            return { sub: sub(x), action: null };
        },
        getSubscription: async (sid) => sub(s.subs.get(sid)),
        listSubscriptions: async (cid) => [...s.subs.values()].filter((x) => x.customerId === cid).map(sub),
        changePrice: async (sid, _item, priceId) => { const x = s.subs.get(sid); x.priceId = priceId; return sub(x); },
        setCancelAtPeriodEnd: async (sid, value) => { const x = s.subs.get(sid); x.cancelAtPeriodEnd = value; return sub(x); },
        cancelNow: async (sid) => { const x = s.subs.get(sid); x.status = 'canceled'; x.canceledAt = nowSec(); return sub(x); },
        setDefaultCard: async (cid, sid, pm) => { s.calls.push(['setDefaultCard', cid, sid, pm]); },
        resumeAndCollect: async (sid) => { s.subs.get(sid).status = 'active'; },
        createSetupIntent: async ({ customerId }) => { const si = { id: id('seti_abcdef'), customerId, status: 'requires_payment_method' }; s.setupIntents.set(si.id, si); return { clientSecret: `${si.id}_secret` }; },
        retrieveSetupIntent: async (sid) => ({ lastError: null, card: null, paymentMethodId: null, ...s.setupIntents.get(sid) }),
        latestSucceededSetupIntentId: async (cid) => [...s.setupIntents.values()].filter((x) => x.customerId === cid && x.status === 'succeeded').at(-1)?.id ?? null,
        createDraftInvoice: async ({ customerId, currency, description }) => { const inv = { id: id('in'), customerId, currency, description, items: [], status: 'draft', number: null }; s.invoices.set(inv.id, inv); return { id: inv.id, hostedUrl: null }; },
        addInvoiceItem: async ({ invoiceId, amountMinor, description }) => { s.invoices.get(invoiceId).items.push({ amountMinor, description }); },
        finalizeInvoice: async (iid) => { const inv = s.invoices.get(iid); inv.status = 'open'; inv.number = `INV-${iid}`; return { id: iid, number: inv.number, status: 'open', hostedUrl: `https://pay/${iid}` }; },
        payInvoice: async (iid, pm) => {
            const inv = s.invoices.get(iid);
            const total = inv.items.reduce((sum, item) => sum + item.amountMinor, 0);
            if (s.payFails || !pm) return { invoice: { id: iid, status: 'open', hostedUrl: `https://pay/${iid}` }, error: 'Your card was declined.' };
            inv.status = 'paid';
            return { invoice: { id: iid, number: inv.number, status: 'paid', amountPaidCents: total, currency: inv.currency, paidAt: nowSec(), hostedUrl: `https://pay/${iid}` }, error: null };
        },
        getInvoice: async (iid) => { const inv = s.invoices.get(iid); return { id: iid, number: inv.number, status: inv.status, amountPaidCents: inv.items.reduce((a, b) => a + b.amountMinor, 0), currency: inv.currency, paidAt: nowSec(), hostedUrl: null }; },
    };
    // The page saved a card: Stripe has a succeeded setup intent with this card.
    s.saveCard = (customerId, last4 = '4242') => {
        const si = { id: id('seti_abcdef'), customerId, status: 'succeeded', paymentMethodId: id('pm'), card: { brand: 'visa', last4, expMonth: 12, expYear: 2031 } };
        s.setupIntents.set(si.id, si);
        return si;
    };
    return s;
};

/** Messages to the other app (keyed by SellerQI user id), recorded instead of written to the outbox. */
const fakeApps = () => {
    const a = { ready: new Set(), open: new Set(), pushed: [], ensured: [] };
    a.api = {
        ensureAccount: async (userId) => { a.ensured.push(userId); },
        accountReady: async (userId) => a.ready.has(userId),
        hasOpen: async (userId, type) => a.open.has(`${userId}|${type}`),
        push: async (userId, type) => { a.pushed.push([String(userId), type]); a.open.add(`${userId}|${type}`); },
    };
    return a;
};

describe('eStore Factory billing', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('billing_test'));
            await Promise.all([BillingAccount, ProductSubscription, CustomerInvoice, RefunzoUsage, CommissionInvoice, FixItPurchase].map((m) => m.syncIndexes()));
            ready = true;
        } catch (error) {
            console.warn(`SKIPPING billing tests: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    }, 120000);
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });

    describe('one Stripe customer and card per person', () => {
        it('is created once, even when asked twice at once, and again if it was deleted in Stripe', async () => {
            const stripe = fakeStripe();
            const userId = await newPerson();
            const [a, b] = await Promise.all([BillingAccounts.ensureCustomer(stripe.gateway, userId), BillingAccounts.ensureCustomer(stripe.gateway, userId)]);
            assert.equal(a, b);
            assert.equal(await BillingAccount.countDocuments({ userId }), 1);
            stripe.customers.delete(a);
            const again = await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            assert.notEqual(again, a);
            assert.equal((await BillingAccounts.forUser(userId)).stripeCustomerId, again);
        });

        it('a card read off a subscription keeps the payment method id we already hold', async () => {
            const stripe = fakeStripe();
            const userId = await newPerson();
            await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            await BillingAccounts.saveCard(userId, { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 }, 'pm_1');
            await BillingAccounts.saveCard(userId, { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 });
            assert.equal((await BillingAccounts.savedCard(userId)).stripePaymentMethodId, 'pm_1');
            await BillingAccounts.saveCard(userId, { brand: 'mastercard', last4: '4444' });
            assert.equal((await BillingAccounts.savedCard(userId)).stripePaymentMethodId, null);
        });

        it('keeps Stripe Link (no number) and a bank account as the saved payment method', async () => {
            const stripe = fakeStripe();
            const userId = await newPerson();
            await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            await BillingAccounts.saveCard(userId, { brand: 'link', last4: '', expMonth: null, expYear: null }, 'pm_link');
            assert.deepEqual(await BillingAccounts.savedCard(userId), { brand: 'link', last4: '', expMonth: null, expYear: null, stripePaymentMethodId: 'pm_link' });
            await BillingAccounts.saveCard(userId, { brand: 'bank', last4: '6789', expMonth: null, expYear: null }, 'pm_bank');
            assert.equal((await BillingAccounts.savedCard(userId)).last4, '6789');
        });
    });

    describe('the ledger and the eStore Factory invoice', () => {
        it('a charge reported twice is one row; a later report only moves its status', async () => {
            const userId = await newPerson();
            const entry = { userId, product: 'bidbison', description: 'BidBison Starter plan', amountCents: 4900, currency: 'usd', number: 'INV-1', status: 'due', stripeInvoiceId: 'in_ledger_1' };
            await Promise.all([InvoiceLedger.record(entry), InvoiceLedger.record(entry)]);
            await InvoiceLedger.record({ ...entry, status: 'paid', amountCents: 1 });
            const rows = await CustomerInvoice.find({ userId }).lean();
            assert.equal(rows.length, 1);
            assert.deepEqual([rows[0].status, rows[0].amountCents, rows[0].currency], ['paid', 4900, 'USD']);
        });

        it('a late failed or void report never undoes a payment; a new one is still recorded as due', async () => {
            const userId = await newPerson();
            const entry = { userId, product: 'bidbison', description: 'BidBison renewal', amountCents: 4900, stripeInvoiceId: 'in_late_1' };
            await InvoiceLedger.record({ ...entry, status: 'paid' });
            await InvoiceLedger.record({ ...entry, status: 'due' });
            await InvoiceLedger.record({ ...entry, status: 'void' });
            assert.equal((await CustomerInvoice.findOne({ stripeInvoiceId: 'in_late_1' }).lean()).status, 'paid');
            await InvoiceLedger.record({ ...entry, stripeInvoiceId: 'in_late_2', status: 'due' });
            assert.equal((await CustomerInvoice.findOne({ stripeInvoiceId: 'in_late_2' }).lean()).status, 'due');
            await InvoiceLedger.record({ ...entry, stripeInvoiceId: 'in_late_2', status: 'void' });
            assert.equal((await CustomerInvoice.findOne({ stripeInvoiceId: 'in_late_2' }).lean()).status, 'void');
            await InvoiceLedger.record({ ...entry, stripeInvoiceId: 'in_late_1', status: 'refunded' });
            assert.equal((await CustomerInvoice.findOne({ stripeInvoiceId: 'in_late_1' }).lean()).status, 'refunded');
        });

        it('lists Fix it payments from SellerQI\'s own purchases (paid and refunded only), newest first, next to the ledger', async () => {
            const userId = await newPerson();
            await InvoiceLedger.record({ userId, product: 'refunzo', description: 'Refunzo commission for 2026-10', amountCents: 1500, stripeInvoiceId: 'in_ledger_2', issuedAt: new Date('2026-11-05') });
            const base = { userId, packageId: 'standard', packageName: 'Standard', tasks: 30, currency: 'USD', country: 'US' };
            await FixItPurchase.create([
                { ...base, stripeSessionId: 'cs_paid', status: 'paid', amount: 199, paidAt: new Date('2026-11-20'), period: 1 },
                { ...base, stripeSessionId: 'cs_refunded', status: 'refunded', amount: 199, amountRefunded: 199, paidAt: new Date('2026-10-01') },
                { ...base, stripeSessionId: 'cs_pending', status: 'pending', amount: 199 },
            ]);
            const list = await InvoiceLedger.list(userId);
            assert.deepEqual(list.map((i) => [i.product, i.status]), [['sellerqi', 'paid'], ['refunzo', 'paid'], ['sellerqi', 'refunded']]);
            const fixIt = InvoiceLedger.publicInvoice(list[0]);
            assert.deepEqual([fixIt.productName, fixIt.amount, fixIt.description], ['Fix it', 199, 'Fix it Standard · US · month 1']);
        });

        it('prints an eStore Factory invoice, escaped, only for its owner', async () => {
            const userId = await newPerson();
            const other = await newPerson();
            const row = await InvoiceLedger.record({ userId, product: 'bidbison', description: '<script>x</script>', amountCents: 14900, stripeInvoiceId: 'in_ledger_3', number: 'INV-3' });
            const { html, filename } = await InvoiceLedger.invoiceHtml(userId, String(row._id));
            assert.equal(filename, 'estorefactory-invoice-INV-3.html');
            assert.ok(html.includes('eStore Factory') && html.includes('$149.00') && !html.includes('<script>x'));
            assert.ok(!/SellerQI/i.test(html));
            await assert.rejects(InvoiceLedger.invoiceHtml(other, String(row._id)), { statusCode: 404 });
            await assert.rejects(InvoiceLedger.invoiceHtml(userId, 'not-an-id'), { statusCode: 404 });
            const purchase = await FixItPurchase.create({ userId, packageId: 'trial', packageName: 'Trial', tasks: 5, stripeSessionId: 'cs_print', status: 'paid', amount: 49, paidAt: new Date() });
            assert.ok((await InvoiceLedger.invoiceHtml(userId, String(purchase._id))).html.includes('Fix it Trial'));
            await assert.rejects(InvoiceLedger.invoiceHtml(other, String(purchase._id)), { statusCode: 404 });
        });
    });

    describe('BidBison plans', () => {
        const setup = async ({ selfServe = null } = {}) => {
            const stripe = fakeStripe();
            const apps = fakeApps();
            const svc = new BidBisonBillingService({ gateway: stripe.gateway, prices: PRICES, publishableKey: 'pk_test', apps: apps.api, selfServe });
            const userId = await newPerson();
            return { stripe, apps, svc, userId };
        };
        const saveCard = async ({ stripe, svc, userId }) => {
            await svc.startCardSetup(userId);
            const customerId = (await BillingAccounts.forUser(userId)).stripeCustomerId;
            const si = stripe.saveCard(customerId);
            return svc.confirmCardSetup(userId, { setupIntentId: si.id });
        };

        it('needs a saved card first; saving one charges nothing', async () => {
            const ctx = await setup();
            await assert.rejects(ctx.svc.subscribe(ctx.userId, { plan: 'starter' }), { code: 'PAYMENT_METHOD_REQUIRED' });
            const saved = await saveCard(ctx);
            assert.equal(saved.saved, true);
            assert.deepEqual(saved.card, { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2031 });
            assert.ok(!ctx.stripe.calls.some(([name]) => name === 'createSubscription'));
        });

        it('starts a 14-day trial (60 for yearly), sets up the BidBison account, and refuses a second plan', async () => {
            const ctx = await setup();
            await saveCard(ctx);
            const out = await ctx.svc.subscribe(ctx.userId, { plan: 'starter', interval: 'month' });
            assert.equal(out.status, 'trialing');
            assert.equal(out.subscription.planName, 'Starter');
            assert.deepEqual(ctx.stripe.calls.find(([name]) => name === 'createSubscription'), ['createSubscription', 'starter', 14]);
            const row = await ProductSubscription.findOne({ userId: ctx.userId }).lean();
            assert.deepEqual([row.product, row.planKey, row.status], ['bidbison', 'starter', 'trialing']);
            assert.deepEqual(ctx.apps.pushed, [[ctx.userId, 'account.provision']]);
            await assert.rejects(ctx.svc.subscribe(ctx.userId, { plan: 'growth' }), { code: 'ALREADY_SUBSCRIBED' });

            const yearly = await setup();
            await saveCard(yearly);
            await yearly.svc.subscribe(yearly.userId, { plan: 'starter', interval: 'year' });
            assert.equal(yearly.stripe.calls.find(([name]) => name === 'createSubscription')[2], 60);
        });

        it('refuses someone still paying BidBison directly, and a plan with no price', async () => {
            const ctx = await setup({ selfServe: async () => ({ selfServe: true, status: 'active', renewalDate: null }) });
            await saveCard(ctx);
            await assert.rejects(ctx.svc.subscribe(ctx.userId, { plan: 'starter' }), { code: 'SELF_SERVE_ACTIVE' });
            await assert.rejects(ctx.svc.subscribe(ctx.userId, { plan: 'scale' }), { code: 'PLAN_UNAVAILABLE' });
            await assert.rejects(ctx.svc.subscribe(ctx.userId, { plan: 'gold' }), { statusCode: 400 });
            assert.equal(await ProductSubscription.countDocuments({ userId: ctx.userId }), 0);
        });

        it('cancelling a trial ends it now; a paid plan runs to the end of its period and can be kept', async () => {
            const ctx = await setup();
            await saveCard(ctx);
            await ctx.svc.subscribe(ctx.userId, { plan: 'starter' });
            const canceled = await ctx.svc.cancel(ctx.userId);
            assert.equal(canceled.status, 'canceled');

            const paid = await setup();
            await saveCard(paid);
            await paid.svc.subscribe(paid.userId, { plan: 'starter' });
            const sub = [...paid.stripe.subs.values()][0];
            sub.status = 'active';
            await paid.svc.sync(paid.userId, sub);
            assert.equal((await paid.svc.cancel(paid.userId)).status, 'canceling');
            assert.equal((await paid.svc.reactivate(paid.userId)).status, 'active');
            assert.equal((await paid.svc.changePlan(paid.userId, { plan: 'growth' })).subscription.plan, 'growth');
        });

        it('a plan invoice from Stripe goes into the ledger once; the free start of a trial does not', async () => {
            const ctx = await setup();
            await saveCard(ctx);
            await ctx.svc.subscribe(ctx.userId, { plan: 'starter' });
            const sub = [...ctx.stripe.subs.values()][0];
            const customerId = sub.customerId;
            const invoice = (id, cents) => ({ id, number: `N-${id}`, subscriptionId: sub.id, amountPaidCents: cents, amountDueCents: cents, currency: 'USD', status: 'paid', createdAt: Math.floor(Date.now() / 1000), hostedUrl: null });
            await ctx.svc.handleEvent(ctx.userId, customerId, { type: 'invoice.paid', invoice: invoice('in_trial', 0), subscriptionId: sub.id });
            await ctx.svc.handleEvent(ctx.userId, customerId, { type: 'invoice.paid', invoice: invoice('in_m1', 4900), subscriptionId: sub.id });
            await ctx.svc.handleEvent(ctx.userId, customerId, { type: 'invoice.paid', invoice: invoice('in_m1', 4900), subscriptionId: sub.id });
            const rows = await CustomerInvoice.find({ userId: ctx.userId }).lean();
            assert.deepEqual(rows.map((r) => [r.stripeInvoiceId, r.description, r.amountCents]), [['in_m1', 'BidBison Starter plan', 4900]]);
        });
    });

    describe('Refunzo commission', () => {
        // The hourly job works through everyone's usage, so each test starts from an empty month.
        beforeEach(async () => { if (ready) await Promise.all([RefunzoUsage.deleteMany({}), CommissionInvoice.deleteMany({})]); });
        const setup = async () => {
            const stripe = fakeStripe();
            const apps = fakeApps();
            let now = Date.parse('2026-11-10T00:00:00Z');
            const svc = new RefunzoCommissionService({ gateway: stripe.gateway, rate: 0.15, noticeDays: 5, apps: apps.api, now: () => now });
            const userId = await newPerson();
            return { stripe, apps, svc, userId, later: (days) => { now += days * DAY; } };
        };
        const report = (reportId, total = 1000, extra = {}) => ({ period: '2026-10', region: 'NA', currency: 'USD', totalReimbursed: total, reportId, ...extra });

        it('stores a report once, refuses a month to come, and refuses another person\'s report id', async () => {
            const { svc, userId } = await setup();
            const first = await svc.recordUsage(userId, report('r-1'));
            assert.deepEqual([first.duplicate, first.commissionMinor], [false, 15000]);
            assert.equal((await svc.recordUsage(userId, report('r-1', 999))).duplicate, true);
            assert.equal(await RefunzoUsage.countDocuments({ userId }), 1);
            await assert.rejects(svc.recordUsage(userId, report('r-2', 1, { period: '2026-12' })), { code: 'BAD_PERIOD' });
            await assert.rejects(svc.recordUsage(await newPerson(), report('r-1')), { code: 'USAGE_CONFLICT' });
            await assert.rejects(svc.recordUsage(userId, report('r-3', -5)), { statusCode: 400 });
        });

        it('refuses usage for a data-only Refunzo account (the person never picked Refunzo)', async () => {
            const stripe = fakeStripe();
            const svc = new RefunzoCommissionService({ gateway: stripe.gateway, rate: 0.15, noticeDays: 5, apps: fakeApps().api,
                now: () => Date.parse('2026-11-10T00:00:00Z'), isDataOnly: async () => true });
            const userId = await newPerson();
            await assert.rejects(svc.recordUsage(userId, report('r-do')), { code: 'DATA_ONLY' });
            assert.equal(await RefunzoUsage.countDocuments({ userId }), 0);
        });

        it('adds the month to one draft invoice, charges the saved card after the notice period, and records the payment', async () => {
            const ctx = await setup();
            await ctx.svc.recordUsage(ctx.userId, report('r-a', 1000));
            await ctx.svc.recordUsage(ctx.userId, report('r-b', 200, { region: 'EU' }));
            const customerId = await BillingAccounts.ensureCustomer(ctx.stripe.gateway, ctx.userId);
            await BillingAccounts.saveCard(ctx.userId, { brand: 'visa', last4: '4242' }, 'pm_card');
            assert.deepEqual(await ctx.svc.run(), { invoiced: 2, charged: 0 }); // drawn up, not charged yet
            const draft = await CommissionInvoice.findOne({ userId: ctx.userId }).lean();
            assert.deepEqual([draft.status, draft.amountMinor], ['draft', 18000]);
            assert.ok(ctx.stripe.invoices.get(draft.stripeInvoiceId).description.startsWith('eStore Factory'));
            assert.equal(ctx.stripe.invoices.get(draft.stripeInvoiceId).customerId, customerId);
            ctx.later(6);
            assert.deepEqual(await ctx.svc.run(), { invoiced: 0, charged: 1 });
            assert.equal((await CommissionInvoice.findById(draft._id).lean()).status, 'paid');
            const [ledger] = await CustomerInvoice.find({ userId: ctx.userId }).lean();
            assert.deepEqual([ledger.product, ledger.amountCents, ledger.description], ['refunzo', 18000, 'Refunzo commission for 2026-10']);
            assert.deepEqual(await ctx.svc.billingState(ctx.userId), { status: 'active', unpaid: [] });
        });

        it('a failed charge tells Refunzo (it pauses the account) and is retried', async () => {
            const ctx = await setup();
            await ctx.svc.recordUsage(ctx.userId, report('r-f', 100));
            await BillingAccounts.ensureCustomer(ctx.stripe.gateway, ctx.userId);
            await BillingAccounts.saveCard(ctx.userId, { brand: 'visa', last4: '0002' }, 'pm_declines');
            ctx.stripe.payFails = true;
            await ctx.svc.run();
            ctx.later(6);
            assert.deepEqual(await ctx.svc.run(), { invoiced: 0, charged: 0 });
            const state = await ctx.svc.billingState(ctx.userId);
            assert.equal(state.status, 'payment_failed');
            assert.equal(state.unpaid[0].amount, 15);
            assert.deepEqual(ctx.apps.pushed, [[ctx.userId, 'billing.state']]);
            ctx.stripe.payFails = false;
            await BillingAccounts.saveCard(ctx.userId, { brand: 'visa', last4: '4242' }, 'pm_new');
            ctx.later(4);
            assert.deepEqual(await ctx.svc.run(), { invoiced: 0, charged: 1 });
            assert.equal((await ctx.svc.billingState(ctx.userId)).status, 'active');
        });
    });

    describe('Refunzo commission without a card (customers moved from Refunzo)', () => {
        beforeEach(async () => { if (ready) await Promise.all([RefunzoUsage.deleteMany({}), CommissionInvoice.deleteMany({})]); });

        it('waits for a card: not charged, not failed, nobody paused; saving a card makes it due and it is charged', async () => {
            const stripe = fakeStripe();
            const apps = fakeApps();
            let now = Date.parse('2026-11-10T00:00:00Z');
            const svc = new RefunzoCommissionService({ gateway: stripe.gateway, rate: 0.15, noticeDays: 5, apps: apps.api, now: () => now });
            const userId = await newPerson();
            await svc.recordUsage(userId, { period: '2026-10', region: 'NA', currency: 'USD', totalReimbursed: 400, reportId: 'r-w' });
            await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            await svc.run();
            now += 6 * DAY;
            assert.deepEqual(await svc.run(), { invoiced: 0, charged: 0 });
            const row = await CommissionInvoice.findOne({ userId }).lean();
            assert.deepEqual([row.status, row.chargeAfter, row.attempts], ['awaiting_card', null, 0]);
            assert.equal(stripe.invoices.get(row.stripeInvoiceId).status ?? 'draft', 'draft');
            assert.deepEqual(await svc.billingState(userId), { status: 'active', unpaid: [] });
            assert.deepEqual(apps.pushed, []);
            assert.equal((await overview(userId)).cardNeeded, true);
            // later runs leave it alone
            now += 10 * DAY;
            assert.deepEqual(await svc.run(), { invoiced: 0, charged: 0 });

            await BillingAccounts.saveCard(userId, { brand: 'visa', last4: '4242' }, 'pm_ok');
            const released = await CommissionInvoice.findOne({ userId }).lean();
            assert.equal(released.status, 'draft');
            assert.equal((await overview(userId)).cardNeeded, false);
            now = Date.now() + 1000; // released as due at the real time of saving
            assert.deepEqual(await svc.run(), { invoiced: 0, charged: 1 });
            assert.equal((await CommissionInvoice.findById(row._id).lean()).status, 'paid');
        });
    });

    describe('the Stripe webhook part', () => {
        const event = (id, customer, product = 'bidbison') => ({ id, type: 'customer.subscription.updated', data: { object: { id: 'sub_x', customer, metadata: { platform: 'estorefactory', product } } } });

        it('routes by product, handles each event once, and forgets one whose handling failed', async () => {
            const stripe = fakeStripe();
            const userId = await newPerson();
            const customerId = await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            const seen = [];
            let fail = true;
            const services = {
                bidbisonBilling: () => ({ handleEvent: async (u, c, e) => { seen.push(['bidbison', u, c, e.type]); return true; } }),
                refunzoCommission: () => ({ handleEvent: async () => { if (fail) throw new Error('stripe down'); seen.push(['refunzo']); return true; } }),
            };
            assert.deepEqual(await PlatformWebhook.handle(event('evt_b1', customerId), services), { handled: true });
            assert.deepEqual(await PlatformWebhook.handle(event('evt_b1', customerId), services), { skipped: true, reason: 'duplicate' });
            assert.deepEqual(seen, [['bidbison', userId, customerId, 'customer.subscription.updated']]);
            await assert.rejects(PlatformWebhook.handle(event('evt_r1', customerId, 'refunzo'), services), /stripe down/);
            assert.equal(await StripeEvent.countDocuments({ _id: 'evt_r1' }), 0); // Stripe's retry is handled
            fail = false;
            assert.deepEqual(await PlatformWebhook.handle(event('evt_r1', customerId, 'refunzo'), services), { handled: true });
            assert.deepEqual(await PlatformWebhook.handle(event('evt_u1', 'cus_nobody'), services), { skipped: true, reason: 'unknown_customer' });
        });

        it('tells eStore Factory objects from SellerQI\'s own (Fix it, plans)', () => {
            assert.equal(PlatformWebhook.isPlatformEvent(event('e', 'c')), true);
            assert.equal(PlatformWebhook.isPlatformEvent({ data: { object: { metadata: { purchaseType: 'fixit' } } } }), false);
            assert.equal(PlatformWebhook.isPlatformEvent({ data: { object: { parent: { subscription_details: { metadata: { platform: 'estorefactory' } } } } } }), true);
        });
    });

    describe('the billing page', () => {
        it('shows every product, the card and every payment in one answer', async () => {
            const stripe = fakeStripe();
            const userId = await newPerson();
            await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            await BillingAccounts.saveCard(userId, { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 }, 'pm_1');
            await ProductSubscription.create({ userId, product: 'bidbison', stripeCustomerId: 'cus_page', stripeSubscriptionId: 'sub_page', status: 'trialing', planKey: 'growth', amountCents: 7900, currency: 'USD', trialEnd: new Date('2026-12-01') });
            await FixItSubscription.create({ userId, stripeSubscriptionId: 'sub_fix_page', packageId: 'standard', packageName: 'Standard', tasks: 30, priceUsd: 199, status: 'active', country: 'US' });
            await RefunzoUsage.create({ userId, externalRef: `page-${userId}`, period: '2026-10', region: 'NA', amountMinor: 100, currency: 'USD', rateBps: 1500, commissionMinor: 15 });
            await CommissionInvoice.create({ userId, period: '2026-10', currency: 'USD', status: 'failed', amountMinor: 15 });
            await FixItPurchase.create({ userId, packageId: 'standard', packageName: 'Standard', tasks: 30, stripeSessionId: `cs_page_${userId}`, status: 'paid', amount: 199, paidAt: new Date() });
            const page = await overview(userId);
            assert.deepEqual(page.subscriptions.map((s) => [s.app, s.plan, s.status]), [['bidbison', 'Growth', 'trial'], ['sellerqi', 'Fix it Standard · US', 'active'], ['refunzo', '15% commission', 'past_due']]);
            assert.deepEqual(page.paymentMethod, { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 });
            assert.deepEqual(page.invoices.map((i) => [i.app, i.amount]), [['sellerqi', 199]]);
        });

        it('Refunzo: subscribed with a Refunzo account and a saved card, not before', async () => {
            const AppAccount = require('../../../models/platform/AppAccountModel.js');
            const stripe = fakeStripe();
            const userId = await newPerson();
            const refunzoOf = async () => (await overview(userId)).subscriptions.find((s) => s.app === 'refunzo');
            assert.equal(await refunzoOf(), undefined);
            await AppAccount.create({ userId, app: 'refunzo', status: 'ready', appUserRef: `rz-${userId}` });
            assert.equal(await refunzoOf(), undefined, 'no card yet: nothing can be charged');
            await BillingAccounts.ensureCustomer(stripe.gateway, userId);
            await BillingAccounts.saveCard(userId, { brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 }, 'pm_rz');
            assert.deepEqual((({ plan, status }) => ({ plan, status }))(await refunzoOf()), { plan: '15% commission', status: 'active' });
            await CommissionInvoice.create({ userId, period: '2026-11', currency: 'USD', status: 'failed', amountMinor: 15 });
            assert.equal((await refunzoOf()).status, 'past_due');
        });

        describe('a BidBison customer moved to the eStore Factory sign-in', () => {
            const AppAccount = require('../../../models/platform/AppAccountModel.js');
            const { _directCache } = require('../../../Services/Billing/BillingOverview.js');
            const moved = async () => {
                const userId = await newPerson();
                await AppAccount.create({ userId, app: 'bidbison', status: 'ready', appUserRef: '7', readyAt: new Date(), dataReadyAt: new Date() });
                return userId;
            };
            beforeEach(() => _directCache.clear());
            const bidbisonOf = (page) => page.subscriptions.find((s) => s.app === 'bidbison');

            it('who pays BidBison directly is listed as active, billed by BidBison', async () => {
                const userId = await moved();
                const page = await overview(userId, { directCheck: async () => ({ selfServe: true, status: 'active', renewalDate: 1_800_000_000 }) });
                const entry = bidbisonOf(page);
                assert.equal(entry.status, 'active');
                assert.equal(entry.billedBy, 'bidbison');
                assert.equal(entry.plan, 'Billed by BidBison');
                assert.equal(entry.price, null);
                assert.equal(entry.renewsAt.getTime(), 1_800_000_000_000);
            });

            it('who pays nobody is not subscribed', async () => {
                const userId = await moved();
                const page = await overview(userId, { directCheck: async () => ({ selfServe: false }) });
                assert.equal(bidbisonOf(page), undefined);
            });

            it('BidBison not answering: listed as unavailable, never as not subscribed, and asked again next time', async () => {
                const userId = await moved();
                let calls = 0;
                const down = async () => { calls += 1; throw new Error('unreachable'); };
                assert.equal(bidbisonOf(await overview(userId, { directCheck: down })).plan, 'Plan status unavailable');
                await overview(userId, { directCheck: down });
                assert.equal(calls, 2);
            });

            it('an eStore Factory plan wins, and BidBison is not asked', async () => {
                const userId = await moved();
                await ProductSubscription.create({ userId, product: 'bidbison', stripeCustomerId: `cus_${userId}`, stripeSubscriptionId: `sub_${userId}`, status: 'active', planKey: 'growth', amountCents: 7900, currency: 'USD' });
                let asked = false;
                const page = await overview(userId, { directCheck: async () => { asked = true; return { selfServe: true, status: 'active' }; } });
                assert.equal(bidbisonOf(page).plan, 'Growth');
                assert.equal(asked, false);
            });

            it('someone without a BidBison account is never asked', async () => {
                const userId = await newPerson();
                let asked = false;
                await overview(userId, { directCheck: async () => { asked = true; return { selfServe: true, status: 'active' }; } });
                assert.equal(asked, false);
            });
        });
    });
});


describe('Stripe gateway: the saved payment method', () => {
    const { toCard } = require('../../../Services/Billing/StripeGateway.js');
    global.it('reads a card, Stripe Link and a US bank account (customers moved from BidBison), nothing else', () => {
        assert.deepEqual(toCard({ type: 'card', card: { brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2028 } }), { brand: 'visa', last4: '4242', expMonth: 8, expYear: 2028 });
        assert.deepEqual(toCard({ type: 'link', link: { email: 'a@b.c' } }), { brand: 'link', last4: '', expMonth: null, expYear: null });
        assert.deepEqual(toCard({ type: 'us_bank_account', us_bank_account: { last4: '6789', bank_name: 'X' } }), { brand: 'bank', last4: '6789', expMonth: null, expYear: null });
        assert.equal(toCard({ type: 'sepa_debit', sepa_debit: {} }), null);
        assert.equal(toCard('pm_123'), null);
    });
});

describe('Stripe gateway: starting a BidBison plan', () => {
    const { StripeGateway } = require('../../../Services/Billing/StripeGateway.js');
    const gatewayWith = (keys) => {
        const gateway = new StripeGateway('sk_test_fake');
        gateway.stripe = { subscriptions: { create: async (_body, opts) => { keys.push(opts.idempotencyKey); return { id: 'sub_x', status: 'active', items: { data: [] } }; } } };
        return gateway;
    };
    global.it('a retry that replaces an unfinished attempt is a new request to Stripe, not a replay of the cancelled one', async () => {
        const keys = [];
        const gateway = gatewayWith(keys);
        const input = { customerId: 'cus_1', priceId: 'price_1', paymentMethodId: 'pm_1', userId: 'u1', planKey: 'starter', planName: 'Starter', trialDays: 0 };
        await gateway.createSubscription(input);
        await gateway.createSubscription(input);
        await gateway.createSubscription({ ...input, replacing: 'sub_incomplete_1' });
        assert.equal(keys[0], keys[1]);
        assert.notEqual(keys[2], keys[0]);
        assert.ok(keys[2].includes('sub_incomplete_1'));
    });
});
