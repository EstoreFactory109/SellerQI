const { randomUUID } = require('crypto');
const { z } = require('zod');
const { AccountRepository } = require('../repositories/accountRepository.js');
const { BillingRepository } = require('../repositories/billingRepository.js');
const { CommissionRepository } = require('../repositories/commissionRepository.js');
const { IntegrationOutboxRepository } = require('../repositories/integrationOutboxRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
// Refunzo's commission: a share (15% by default) of the reimbursements Amazon paid the seller in a month for the cases Refunzo
// filed. Refunzo reports each month's total per marketplace region (POST /internal/v1/billing/refunzo/usage); this service
//
//   1. records it once per Refunzo report (usage_records),
//   2. adds it as a line to that person's draft Stripe invoice for the month and currency (commission_invoices),
//   3. once the notice period is over, finalizes the invoice and charges the card saved on eStore Factory's card page,
//   4. tells Refunzo (`billing.state`) when a charge fails (Refunzo pauses the account) and when it is paid again.
//
// Steps 2 and 3 run in the worker process (`run()`, every hour). Each Stripe call carries an idempotency key, so a step that
// stopped halfway is simply done again.
const REFUNZO_APP = 'refunzo';
const OUTBOX_BILLING_STATE = 'billing.state';
// Currencies Stripe counts in whole units (no cents).
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const minorUnits = (currency) => (ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100);
const formatMoney = (minor, currency) => `${(minor / minorUnits(currency)).toFixed(minorUnits(currency) === 1 ? 0 : 2)} ${currency}`;
const DAY_MS = 24 * 3600 * 1000;
const MAX_CHARGE_ATTEMPTS = 4;
const RETRY_AFTER_DAYS = 3;
const BATCH = 200;
const periodPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const usageSchema = z.object({
    period: z.string().regex(periodPattern, 'period must be YYYY-MM.'),
    region: z.string().trim().toUpperCase().regex(/^[A-Z]{2,8}$/, 'Unknown region.'),
    totalReimbursed: z.number().finite().min(0).max(100_000_000),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Unknown currency.'),
    reportId: z.union([z.string().trim().min(1).max(64), z.number().int().nonnegative()])
}).strict();
class RefunzoBillingService {
    constructor(deps) {
        if (!(deps.rate > 0 && deps.rate < 1))
            throw new Error('REFUNZO_COMMISSION_RATE must be between 0 and 1 (0.15 = 15%).');
        this.gateway = deps.gateway;
        this.rateBps = Math.round(deps.rate * 10_000);
        this.noticeMs = Math.max(0, deps.noticeDays) * DAY_MS;
        this.store = deps.store ?? new CommissionRepository();
        this.customers = deps.customers ?? new BillingRepository();
        this.users = deps.users ?? new UserRepository();
        this.accounts = deps.accounts ?? new AccountRepository();
        this.push = deps.push ?? new IntegrationOutboxRepository();
        this.now = deps.now ?? (() => Date.now());
    }
    stripe() {
        if (!this.gateway)
            throw new HttpError(503, 'Payments are not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        return this.gateway;
    }
    // ---- 1. Refunzo reports a month's reimbursements ----
    async recordUsage(userId, input) {
        const body = usageSchema.parse(input);
        const current = new Date(this.now()).toISOString().slice(0, 7);
        if (body.period > current)
            throw new HttpError(400, 'That month has not happened yet.', 'BAD_PERIOD');
        const amountMinor = Math.round(body.totalReimbursed * minorUnits(body.currency));
        const commissionMinor = Math.round(amountMinor * this.rateBps / 10_000);
        const externalRef = `report:${body.reportId}`;
        const { record, created } = await this.store.addUsage({
            id: randomUUID(), userId, app: REFUNZO_APP, period: body.period, region: body.region, externalRef, amountMinor, currency: body.currency,
            rateBps: this.rateBps, commissionMinor, status: commissionMinor > 0 ? 'recorded' : 'skipped', createdAt: new Date(this.now())
        });
        if (record.userId !== userId)
            throw new HttpError(409, 'That report belongs to another person.', 'USAGE_CONFLICT');
        if (!created && (record.amountMinor !== amountMinor || record.currency !== body.currency)) {
            // The first figure stands: a corrected report must come with a new report id (and is then billed as an adjustment).
            logger.warn('Refunzo sent a report again with a different amount; the first one was kept', { userId, externalRef, kept: record.amountMinor, sent: amountMinor });
        }
        if (created)
            logger.info('Refunzo usage recorded', { userId, period: body.period, region: body.region, commission: formatMoney(commissionMinor, body.currency) });
        return { usageId: record.id, status: record.status, amountMinor: record.amountMinor, commissionMinor: record.commissionMinor, currency: record.currency, duplicate: !created };
    }
    // ---- 2 and 3. The hourly worker job ----
    async run() {
        if (!this.gateway)
            return { invoiced: 0, charged: 0 };
        const invoiced = await this.invoiceDue();
        const charged = await this.chargeDue();
        return { invoiced, charged };
    }
    async ensureCustomer(userId) {
        const existing = await this.customers.findCustomer(userId);
        if (existing)
            return existing.stripeCustomerId;
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        const created = await this.stripe().createCustomer({ email: user.email, name: `${user.firstName} ${user.lastName}`.trim(), userId });
        return (await this.customers.saveCustomer(userId, created.id)).stripeCustomerId;
    }
    // Adds every recorded usage to its person's draft invoice for that month and currency. Returns how many usages were added.
    async invoiceDue() {
        const pending = await this.store.pendingUsage(REFUNZO_APP, BATCH);
        const groups = new Map();
        for (const usage of pending) {
            const key = `${usage.userId}|${usage.period}|${usage.currency}`;
            groups.set(key, [...(groups.get(key) ?? []), usage]);
        }
        let added = 0;
        for (const usages of groups.values()) {
            try {
                added += await this.addToDraft(usages);
            }
            catch (error) {
                // One person's problem (a deleted Stripe customer, Stripe down) must not hold up everyone else; the next run tries again.
                logger.error('Could not add Refunzo usage to a commission invoice', { userId: usages[0].userId, period: usages[0].period, error: error.message });
            }
        }
        return added;
    }
    async addToDraft(usages) {
        const { userId, period, currency } = usages[0];
        const gateway = this.stripe();
        const customerId = await this.ensureCustomer(userId);
        let draft = await this.store.findDraftInvoice(userId, REFUNZO_APP, period, currency);
        if (!draft) {
            draft = await this.store.createInvoice({
                id: randomUUID(), userId, app: REFUNZO_APP, period, currency, amountMinor: 0, status: 'draft',
                chargeAfter: new Date(this.now() + this.noticeMs), createdAt: new Date(this.now())
            });
        }
        if (!draft.stripeInvoiceId) {
            // The key is the row's id, so a run that stopped after Stripe answered gets the same invoice back.
            const invoice = await gateway.createDraftInvoice({
                customerId, currency, description: `Refunzo commission for ${period}`,
                metadata: { esfUserId: userId, app: REFUNZO_APP, period, commissionInvoiceId: draft.id }, idempotencyKey: `esf-commission-${draft.id}`
            });
            await this.store.updateInvoice(draft.id, { stripeInvoiceId: invoice.id, hostedUrl: invoice.hostedUrl ?? null });
            draft = { ...draft, stripeInvoiceId: invoice.id };
        }
        let added = 0;
        for (const usage of usages) {
            const percent = (usage.rateBps / 100).toString();
            await gateway.addInvoiceItem({
                customerId, invoiceId: draft.stripeInvoiceId, amountMinor: usage.commissionMinor, currency,
                description: `${percent}% commission on ${usage.region} reimbursements for ${period} (${formatMoney(usage.amountMinor, currency)} recovered)`,
                metadata: { esfUserId: userId, app: REFUNZO_APP, usageId: usage.id, region: usage.region }, idempotencyKey: `esf-usage-${usage.id}`
            });
            if (await this.store.markUsageInvoiced(usage.id, draft.id)) {
                await this.store.addToInvoice(draft.id, usage.commissionMinor);
                added += 1;
            }
        }
        return added;
    }
    // Charges every invoice whose notice period is over (and retries failed ones). Returns how many were paid.
    async chargeDue() {
        const due = await this.store.dueInvoices(REFUNZO_APP, new Date(this.now()), BATCH);
        let paid = 0;
        for (const row of due) {
            try {
                if (await this.charge(row))
                    paid += 1;
            }
            catch (error) {
                logger.error('Could not charge a Refunzo commission invoice', { invoiceId: row.id, userId: row.userId, error: error.message });
            }
        }
        return paid;
    }
    async charge(row) {
        if (!row.stripeInvoiceId)
            return false; // still being drawn up; the next invoiceDue finishes it
        const gateway = this.stripe();
        const attempts = row.attempts + 1;
        if (!(await this.store.transitionInvoice(row.id, [row.status], { status: 'open', attempts })))
            return false; // someone else has it
        const finalized = await gateway.finalizeInvoice(row.stripeInvoiceId);
        await this.store.updateInvoice(row.id, { number: finalized.number?.slice(0, 32) ?? null, hostedUrl: finalized.hostedUrl ?? null });
        if (finalized.status === 'paid')
            return this.markPaid(row, finalized);
        if (finalized.status === 'void' || finalized.status === 'uncollectible')
            return this.close(row, finalized.status);
        const card = await this.accounts.paymentMethod(row.userId);
        const { invoice, error } = await gateway.payInvoice(row.stripeInvoiceId, card?.stripePaymentMethodId ?? null);
        if (invoice.status === 'paid')
            return this.markPaid(row, invoice);
        const retry = attempts < MAX_CHARGE_ATTEMPTS ? new Date(this.now() + RETRY_AFTER_DAYS * DAY_MS) : null;
        await this.store.transitionInvoice(row.id, ['open'], {
            status: 'failed', lastError: (error ?? (card ? 'The payment did not go through.' : 'No card on file.')).slice(0, 255),
            chargeAfter: retry, hostedUrl: invoice.hostedUrl ?? finalized.hostedUrl ?? null
        });
        logger.warn('Refunzo commission charge failed', { invoiceId: row.id, userId: row.userId, attempts, retry: retry?.toISOString() ?? 'no more retries' });
        await this.notify(row.userId);
        return false;
    }
    async markPaid(row, invoice) {
        const paidAt = invoice.paidAt ? new Date(invoice.paidAt * 1000) : new Date(this.now());
        const done = await this.store.transitionInvoice(row.id, ['draft', 'open', 'failed'], {
            status: 'paid', paidAt, lastError: null, chargeAfter: null, number: invoice.number?.slice(0, 32) ?? row.number, hostedUrl: invoice.hostedUrl ?? row.hostedUrl
        });
        if (!done)
            return false;
        // The account page's invoice list (every app's invoices in one place).
        await this.accounts.insertInvoice({
            id: row.id, userId: row.userId, number: (invoice.number ?? `RFZ-${row.id.slice(0, 8).toUpperCase()}`).slice(0, 32), app: REFUNZO_APP,
            description: `Refunzo commission for ${row.period}`, amountCents: invoice.amountPaidCents, currency: invoice.currency, status: 'paid', issuedAt: paidAt
        });
        logger.info('Refunzo commission paid', { invoiceId: row.id, userId: row.userId, amount: formatMoney(invoice.amountPaidCents, invoice.currency) });
        await this.notify(row.userId);
        return true;
    }
    async close(row, status) {
        // Voided or written off in the Stripe dashboard: nothing more to collect, and it no longer counts against the person.
        await this.store.transitionInvoice(row.id, ['draft', 'open', 'failed'], { status: 'void', chargeAfter: null, lastError: `Marked ${status} in Stripe.` });
        await this.notify(row.userId);
        return false;
    }
    // ---- 4. What Refunzo is told ----
    async billingState(userId) {
        const unpaid = await this.store.unpaidInvoices(userId, REFUNZO_APP);
        return {
            status: unpaid.length ? 'payment_failed' : 'active',
            unpaid: unpaid.map((row) => ({
                invoiceId: row.id, period: row.period, currency: row.currency, amount: row.amountMinor / minorUnits(row.currency), hostedUrl: row.hostedUrl, lastError: row.lastError
            }))
        };
    }
    // The message is built when it is sent, from the state then, so one waiting message is enough.
    async notify(userId) {
        if (await this.push.hasOpen(userId, REFUNZO_APP, OUTBOX_BILLING_STATE))
            return;
        await this.push.add({ app: REFUNZO_APP, type: OUTBOX_BILLING_STATE, userId });
    }
    // ---- Stripe webhook (the person paid the invoice on its hosted page, or it was voided in the dashboard) ----
    async handleEvent(_userId, event) {
        if (!event.type.startsWith('invoice.') || !event.invoice || event.invoice.metadata?.app !== REFUNZO_APP)
            return false;
        const row = await this.store.findInvoiceByStripeId(event.invoice.id);
        if (!row) {
            logger.warn('Stripe event for a Refunzo commission invoice we do not know', { type: event.type, invoice: event.invoice.id });
            return true;
        }
        const invoice = await this.stripe().getInvoice(event.invoice.id); // the event may be stale; Stripe's current state decides
        if (invoice.status === 'paid')
            await this.markPaid(row, invoice);
        else if (invoice.status === 'void' || invoice.status === 'uncollectible')
            await this.close(row, invoice.status);
        return true;
    }
}

module.exports = { REFUNZO_APP, OUTBOX_BILLING_STATE, minorUnits, formatMoney, RefunzoBillingService };
