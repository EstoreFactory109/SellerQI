/**
 * Refunzo's commission, billed by eStore Factory: a share (15% by default) of the reimbursements
 * Amazon paid the seller in a month for the cases Refunzo filed.
 *
 *   1. Refunzo reports each month's total per region (recordUsage), stored once per report;
 *   2. the usage is added to that person's draft Stripe invoice for the month and currency;
 *   3. once the notice period is over, the invoice is finalized and charged on the saved card,
 *      and the payment goes into the ledger;
 *   4. Refunzo is told (`billing.state`) when a charge fails (it pauses the account) and when it is paid.
 *
 * Steps 2 and 3 run hourly in the background (run()). Each Stripe call carries an idempotency key,
 * so a step that stopped halfway is simply done again.
 */
const RefunzoUsage = require('../../models/billing/RefunzoUsageModel.js');
const CommissionInvoice = require('../../models/billing/CommissionInvoiceModel.js');
const BillingAccounts = require('./BillingAccounts.js');
const InvoiceLedger = require('./InvoiceLedger.js');
const { platformMetadata, BRAND } = require('./StripeGateway.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const PRODUCT = 'refunzo';
const OUTBOX_BILLING_STATE = 'billing.state';
// Currencies Stripe counts in whole units (no cents).
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const minorUnits = (currency) => (ZERO_DECIMAL.has(String(currency).toUpperCase()) ? 1 : 100);
const formatMoney = (minor, currency) => `${(minor / minorUnits(currency)).toFixed(minorUnits(currency) === 1 ? 0 : 2)} ${currency}`;
const DAY_MS = 24 * 3600 * 1000;
const MAX_CHARGE_ATTEMPTS = 4;
const RETRY_AFTER_DAYS = 3;
const BATCH = 200;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const errorWithCode = (status, message, code) => Object.assign(new ApiError(status, message), { code });

/** Refunzo's report body, checked. */
const usageInput = (input) => {
    const body = input || {};
    const region = String(body.region ?? '').trim().toUpperCase();
    const currency = String(body.currency ?? '').trim().toUpperCase();
    const total = body.totalReimbursed;
    const reportId = body.reportId;
    if (typeof body.period !== 'string' || !PERIOD.test(body.period)) throw new ApiError(400, 'period must be YYYY-MM.');
    if (!/^[A-Z]{2,8}$/.test(region)) throw new ApiError(400, 'Unknown region.');
    if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(400, 'Unknown currency.');
    if (typeof total !== 'number' || !Number.isFinite(total) || total < 0 || total > 100_000_000) throw new ApiError(400, 'totalReimbursed must be a number.');
    const validId = (typeof reportId === 'string' && reportId.trim().length >= 1 && reportId.trim().length <= 64)
        || (Number.isInteger(reportId) && reportId >= 0);
    if (!validId) throw new ApiError(400, 'reportId is required.');
    return { period: body.period, region, currency, totalReimbursed: total, reportId: String(reportId).trim() };
};

/** A card was saved: the person's commission invoices waiting for one are due now. -> how many. */
async function releaseAwaitingCard(userId, now = new Date()) {
    const res = await CommissionInvoice.updateMany(
        { userId, status: 'awaiting_card' },
        { $set: { status: 'draft', chargeAfter: now, lastError: null } }
    );
    if (res.modifiedCount) logger.info(`[Refunzo billing] ${res.modifiedCount} invoice(s) of ${userId} are due now that a card is saved`);
    return res.modifiedCount;
}

/** Whether the person has Refunzo commission waiting for a card (the account page asks them to add one). */
const cardNeeded = async (userId) => Boolean(await CommissionInvoice.exists({ userId, status: 'awaiting_card' }));

class RefunzoCommissionService {
    /**
     * @param {object} deps
     *   gateway     StripeGateway, or null while STRIPE_SECRET_KEY is unset
     *   rate        0.15 = 15%
     *   noticeDays  days between the invoice being drawn up and it being charged
     *   apps        { hasOpen(userId, type), push(userId, type) } (messages to Refunzo)
     */
    constructor(deps) {
        if (!(deps.rate > 0 && deps.rate < 1)) throw new Error('REFUNZO_COMMISSION_RATE must be between 0 and 1 (0.15 = 15%).');
        this.gateway = deps.gateway;
        this.rateBps = Math.round(deps.rate * 10_000);
        this.noticeMs = Math.max(0, deps.noticeDays) * DAY_MS;
        this.apps = deps.apps;
        this.now = deps.now || (() => Date.now());
        // A data-only Refunzo account (SellerQI fetches through it; the person never picked Refunzo) is never billed.
        this.isDataOnly = deps.isDataOnly || (async (userId) => Boolean(await require('../../models/platform/AppAccountModel.js')
            .exists({ userId, app: PRODUCT, dataOnly: true })));
    }

    stripe() {
        if (!this.gateway) throw errorWithCode(503, 'Payments are not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        return this.gateway;
    }

    // ---- 1. Refunzo reports a month's reimbursements ----
    async recordUsage(userId, input) {
        const body = usageInput(input);
        const current = new Date(this.now()).toISOString().slice(0, 7);
        if (body.period > current) throw errorWithCode(400, 'That month has not happened yet.', 'BAD_PERIOD');
        if (await this.isDataOnly(userId)) {
            logger.warn(`[Refunzo billing] usage refused for ${userId}, ${body.period} ${body.region}: the Refunzo account is data-only (not picked)`);
            throw errorWithCode(409, 'This person has not picked Refunzo: nothing is billed.', 'DATA_ONLY');
        }
        const amountMinor = Math.round(body.totalReimbursed * minorUnits(body.currency));
        const commissionMinor = Math.round(amountMinor * this.rateBps / 10_000);
        const externalRef = `report:${body.reportId}`;
        let created = true;
        try {
            await RefunzoUsage.create({
                userId, externalRef, period: body.period, region: body.region, amountMinor, currency: body.currency,
                rateBps: this.rateBps, commissionMinor, status: commissionMinor > 0 ? 'recorded' : 'skipped',
            });
        } catch (error) {
            if (error?.code !== 11000) throw error;
            created = false;
        }
        const record = await RefunzoUsage.findOne({ externalRef }).lean();
        if (String(record.userId) !== String(userId)) throw errorWithCode(409, 'That report belongs to another person.', 'USAGE_CONFLICT');
        if (!created && (record.amountMinor !== amountMinor || record.currency !== body.currency)) {
            // The first figure stands: a corrected report must come with a new report id (and is then billed as an adjustment).
            logger.warn(`[Refunzo billing] report ${externalRef} sent again with a different amount; the first one was kept`);
        }
        if (created) logger.info(`[Refunzo billing] usage recorded for ${userId}, ${body.period} ${body.region}: commission ${formatMoney(commissionMinor, body.currency)}`);
        return { usageId: String(record._id), status: record.status, amountMinor: record.amountMinor, commissionMinor: record.commissionMinor, currency: record.currency, duplicate: !created };
    }

    // ---- 2 and 3. The hourly job ----
    async run() {
        if (!this.gateway) return { invoiced: 0, charged: 0 };
        const invoiced = await this.invoiceDue();
        const charged = await this.chargeDue();
        return { invoiced, charged };
    }

    /** Adds every recorded usage to its person's draft invoice for that month and currency. */
    async invoiceDue() {
        const pending = await RefunzoUsage.find({ status: 'recorded' }).sort({ createdAt: 1 }).limit(BATCH).lean();
        const groups = new Map();
        for (const usage of pending) {
            const key = `${usage.userId}|${usage.period}|${usage.currency}`;
            groups.set(key, [...(groups.get(key) ?? []), usage]);
        }
        let added = 0;
        for (const usages of groups.values()) {
            try {
                added += await this.addToDraft(usages);
            } catch (error) {
                // One person's problem (a deleted Stripe customer, Stripe down) must not hold up everyone else; the next run tries again.
                logger.error(`[Refunzo billing] could not add usage for ${usages[0].userId} ${usages[0].period}: ${error.message}`);
            }
        }
        return added;
    }

    async addToDraft(usages) {
        const { userId, period, currency } = usages[0];
        const gateway = this.stripe();
        const customerId = await BillingAccounts.ensureCustomer(gateway, userId);
        let draft = await CommissionInvoice.findOne({ userId, period, currency, status: 'draft' }).lean();
        if (!draft) {
            draft = (await CommissionInvoice.create({ userId, period, currency, amountMinor: 0, status: 'draft', chargeAfter: new Date(this.now() + this.noticeMs) })).toObject();
        }
        if (!draft.stripeInvoiceId) {
            // The key is the row's id, so a run that stopped after Stripe answered gets the same invoice back.
            const invoice = await gateway.createDraftInvoice({
                customerId, currency, description: `${BRAND} · Refunzo commission for ${period}`,
                metadata: platformMetadata(userId, PRODUCT, { period, commissionInvoiceId: String(draft._id) }),
                idempotencyKey: `estorefactory-commission-${draft._id}`,
            });
            await CommissionInvoice.updateOne({ _id: draft._id }, { $set: { stripeInvoiceId: invoice.id, hostedUrl: invoice.hostedUrl ?? null } });
            draft = { ...draft, stripeInvoiceId: invoice.id };
        }
        let added = 0;
        for (const usage of usages) {
            const percent = (usage.rateBps / 100).toString();
            await gateway.addInvoiceItem({
                customerId, invoiceId: draft.stripeInvoiceId, amountMinor: usage.commissionMinor, currency,
                description: `Refunzo: ${percent}% commission on ${usage.region} reimbursements for ${period} (${formatMoney(usage.amountMinor, currency)} recovered)`,
                metadata: platformMetadata(userId, PRODUCT, { usageId: String(usage._id), region: usage.region }),
                idempotencyKey: `estorefactory-usage-${usage._id}`,
            });
            const marked = await RefunzoUsage.updateOne({ _id: usage._id, status: 'recorded' }, { $set: { status: 'invoiced', commissionInvoiceId: draft._id } });
            if (marked.matchedCount > 0) {
                await CommissionInvoice.updateOne({ _id: draft._id }, { $inc: { amountMinor: usage.commissionMinor } });
                added += 1;
            }
        }
        return added;
    }

    /** Charges every invoice whose notice period is over (and retries failed ones). */
    async chargeDue() {
        const due = await CommissionInvoice.find({ status: { $in: ['draft', 'open', 'failed'] }, chargeAfter: { $ne: null, $lte: new Date(this.now()) } })
            .sort({ chargeAfter: 1 }).limit(BATCH).lean();
        let paid = 0;
        for (const row of due) {
            try {
                if (await this.charge(row)) paid += 1;
            } catch (error) {
                logger.error(`[Refunzo billing] could not charge invoice ${row._id} for ${row.userId}: ${error.message}`);
            }
        }
        return paid;
    }

    /** Moves the invoice on only if it is still in one of `from` (the job and the webhook may both report the same payment). */
    async transition(id, from, set) {
        return (await CommissionInvoice.updateOne({ _id: id, status: { $in: from } }, { $set: set })).matchedCount > 0;
    }

    async charge(row) {
        if (!row.stripeInvoiceId) return false; // still being drawn up; the next run finishes it
        // No card on eStore Factory yet (customers moved from Refunzo): the draft waits for one. It is not finalized,
        // not a failure, and the person is not paused; saving a card makes it due again (releaseAwaitingCard).
        if (row.status === 'draft' && !(await BillingAccounts.savedCard(row.userId))?.stripePaymentMethodId) {
            if (await this.transition(row._id, ['draft'], { status: 'awaiting_card', chargeAfter: null, lastError: 'Waiting for a card on eStore Factory.' })) {
                logger.info(`[Refunzo billing] invoice ${row._id} for ${row.userId} waits for a card`);
            }
            return false;
        }
        const gateway = this.stripe();
        const attempts = row.attempts + 1;
        if (!(await this.transition(row._id, [row.status], { status: 'open', attempts }))) return false; // someone else has it
        const finalized = await gateway.finalizeInvoice(row.stripeInvoiceId);
        await CommissionInvoice.updateOne({ _id: row._id }, { $set: { number: finalized.number?.slice(0, 32) ?? null, hostedUrl: finalized.hostedUrl ?? null } });
        if (finalized.status === 'paid') return this.markPaid(row, finalized);
        if (finalized.status === 'void' || finalized.status === 'uncollectible') return this.close(row, finalized.status);
        const card = await BillingAccounts.savedCard(row.userId);
        const { invoice, error } = await gateway.payInvoice(row.stripeInvoiceId, card?.stripePaymentMethodId ?? null);
        if (invoice.status === 'paid') return this.markPaid(row, invoice);
        const retry = attempts < MAX_CHARGE_ATTEMPTS ? new Date(this.now() + RETRY_AFTER_DAYS * DAY_MS) : null;
        await this.transition(row._id, ['open'], {
            status: 'failed', lastError: (error ?? (card ? 'The payment did not go through.' : 'No card on file.')).slice(0, 255),
            chargeAfter: retry, hostedUrl: invoice.hostedUrl ?? finalized.hostedUrl ?? null,
        });
        logger.warn(`[Refunzo billing] charge failed for invoice ${row._id} (${row.userId}), attempt ${attempts}; ${retry ? `retry ${retry.toISOString()}` : 'no more retries'}`);
        await this.notify(row.userId);
        return false;
    }

    async markPaid(row, invoice) {
        const paidAt = invoice.paidAt ? new Date(invoice.paidAt * 1000) : new Date(this.now());
        const done = await this.transition(row._id, ['draft', 'open', 'failed'], {
            status: 'paid', paidAt, lastError: null, chargeAfter: null, number: invoice.number?.slice(0, 32) ?? row.number, hostedUrl: invoice.hostedUrl ?? row.hostedUrl,
        });
        if (!done) return false;
        await InvoiceLedger.record({
            userId: row.userId, product: PRODUCT, description: `Refunzo commission for ${row.period}`,
            amountCents: invoice.amountPaidCents, currency: invoice.currency, number: invoice.number, status: 'paid',
            stripeInvoiceId: invoice.id || row.stripeInvoiceId, hostedUrl: invoice.hostedUrl, issuedAt: paidAt,
        });
        logger.info(`[Refunzo billing] commission paid for ${row.userId}: ${formatMoney(invoice.amountPaidCents, invoice.currency)}`);
        await this.notify(row.userId);
        return true;
    }

    async close(row, status) {
        // Voided or written off in the Stripe dashboard: nothing more to collect, and it no longer counts against the person.
        await this.transition(row._id, ['draft', 'open', 'failed'], { status: 'void', chargeAfter: null, lastError: `Marked ${status} in Stripe.` });
        await this.notify(row.userId);
        return false;
    }

    releaseAwaitingCard(userId) { return releaseAwaitingCard(userId, new Date(this.now())); }

    // ---- 4. What Refunzo is told ----
    async billingState(userId) {
        const unpaid = await CommissionInvoice.find({ userId, status: 'failed' }).sort({ createdAt: 1 }).lean();
        return {
            status: unpaid.length ? 'payment_failed' : 'active',
            unpaid: unpaid.map((row) => ({
                invoiceId: String(row._id), period: row.period, currency: row.currency, amount: row.amountMinor / minorUnits(row.currency), hostedUrl: row.hostedUrl, lastError: row.lastError,
            })),
        };
    }

    /** The message is built when it is sent, from the state then, so one waiting message is enough. */
    async notify(userId) {
        if (await this.apps.hasOpen(userId, OUTBOX_BILLING_STATE)) return;
        await this.apps.push(userId, OUTBOX_BILLING_STATE);
    }

    /** Stripe events for commission invoices: paid on the hosted page, or voided in the dashboard. */
    async handleEvent(_userId, _customerId, event) {
        if (!event.type.startsWith('invoice.') || !event.invoice) return false;
        const row = await CommissionInvoice.findOne({ stripeInvoiceId: event.invoice.id }).lean();
        if (!row) {
            logger.warn(`[Refunzo billing] Stripe event ${event.type} for a commission invoice we do not know: ${event.invoice.id}`);
            return true;
        }
        const invoice = await this.stripe().getInvoice(event.invoice.id); // the event may be stale; Stripe's current state decides
        if (invoice.status === 'paid') await this.markPaid(row, invoice);
        else if (invoice.status === 'void' || invoice.status === 'uncollectible') await this.close(row, invoice.status);
        return true;
    }
}

module.exports = { RefunzoCommissionService, PRODUCT, OUTBOX_BILLING_STATE, minorUnits, formatMoney, releaseAwaitingCard, cardNeeded };
