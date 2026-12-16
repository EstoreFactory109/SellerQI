/**
 * The Stripe calls eStore Factory billing makes (BidBison plans, the saved card, Refunzo
 * commission), on SellerQI's Stripe account and key. Everything it creates says eStore Factory:
 * the customer, the subscription and invoice descriptions, and `metadata.platform`, which is also
 * how SellerQI's one webhook tells these objects from SellerQI's own (PlatformWebhook.js).
 *
 * Stripe objects are turned into small plain objects here, so the services never read Stripe's
 * shapes (which move between API versions: the billing period is on the subscription item, the
 * invoice's subscription under parent.subscription_details).
 */
const Stripe = require('stripe');
const { ApiError } = require('../../utils/ApiError.js');

const PLATFORM = 'estorefactory';
const BRAND = 'eStore Factory';

const idOf = (value) => (typeof value === 'string' ? value : value?.id ?? null);
/**
 * The saved payment method as the pages show it. Mostly a card; customers moved from BidBison may pay with Stripe Link
 * (brand 'link', no number) or a US bank account (brand 'bank', the account's last 4 digits), neither of which expires.
 */
const toCard = (pm) => {
    if (!pm || typeof pm !== 'object') return null;
    const card = pm.card;
    if (card) return { brand: String(card.brand), last4: String(card.last4), expMonth: Number(card.exp_month), expYear: Number(card.exp_year) };
    if (pm.type === 'link') return { brand: 'link', last4: '', expMonth: null, expYear: null };
    if (pm.type === 'us_bank_account' && pm.us_bank_account) return { brand: 'bank', last4: String(pm.us_bank_account.last4 || ''), expMonth: null, expYear: null };
    return null;
};
const toSub = (s) => {
    const item = s.items?.data?.[0];
    const price = item?.price;
    return {
        id: s.id,
        customerId: idOf(s.customer),
        status: s.status,
        cancelAtPeriodEnd: Boolean(s.cancel_at_period_end),
        canceledAt: s.canceled_at ?? null,
        itemId: item?.id ?? '',
        priceId: price?.id ?? '',
        interval: price?.recurring?.interval ?? 'month',
        amountCents: Number(price?.unit_amount ?? 0),
        currency: String(price?.currency ?? 'usd').toUpperCase(),
        currentPeriodStart: item?.current_period_start ?? s.current_period_start ?? null,
        currentPeriodEnd: item?.current_period_end ?? s.current_period_end ?? null,
        trialStart: s.trial_start ?? null,
        trialEnd: s.trial_end ?? null,
        card: toCard(s.default_payment_method),
        metadata: s.metadata ?? {},
    };
};
const toInvoice = (i) => ({
    id: i.id,
    number: i.number ?? null,
    customerId: idOf(i.customer),
    subscriptionId: idOf(i.parent?.subscription_details?.subscription ?? i.subscription),
    amountPaidCents: Number(i.amount_paid ?? 0),
    amountDueCents: Number(i.amount_due ?? 0),
    currency: String(i.currency ?? 'usd').toUpperCase(),
    status: String(i.status ?? 'open'),
    createdAt: Number(i.created ?? 0),
    paidAt: i.status_transitions?.paid_at ?? null,
    metadata: i.metadata ?? {},
    hostedUrl: i.hosted_invoice_url ?? null,
});
const toSetupIntent = (si) => ({
    id: si.id,
    customerId: idOf(si.customer),
    status: String(si.status),
    paymentMethodId: idOf(si.payment_method),
    card: toCard(si.payment_method),
    lastError: si.last_setup_error?.message ?? null,
});
const EXPAND = ['default_payment_method'];

/** The metadata Stripe objects of eStore Factory billing carry. */
const platformMetadata = (userId, product, extra = {}) => ({ platform: PLATFORM, userId: String(userId), ...(product ? { product } : {}), ...extra });

/** An event Stripe sent, already verified by SellerQI's webhook, as the small object the services read. */
const parseEvent = (event) => {
    const object = event.data?.object ?? {};
    const type = String(event.type);
    const invoice = type.startsWith('invoice.') ? toInvoice(object) : null;
    return {
        id: event.id,
        type,
        customerId: idOf(object.customer),
        subscriptionId: type.startsWith('customer.subscription.') ? object.id : invoice?.subscriptionId ?? null,
        invoice,
        setupIntentId: type.startsWith('setup_intent.') ? object.id : null,
    };
};

class StripeGateway {
    constructor(secretKey) {
        this.stripe = Stripe(secretKey, { maxNetworkRetries: 2, timeout: 20_000 });
    }

    async createCustomer({ userId, email, name }) {
        // The user id travels with the customer, so any Stripe event can be traced back to the person.
        const customer = await this.stripe.customers.create(
            { email, name, description: `${BRAND} customer`, metadata: platformMetadata(userId) },
            { idempotencyKey: `${PLATFORM}-customer-${userId}` }
        );
        return { id: customer.id };
    }

    async customerExists(customerId) {
        try {
            const customer = await this.stripe.customers.retrieve(customerId);
            return Boolean(customer && !customer.deleted);
        } catch (_) {
            return false;
        }
    }

    // ---- subscriptions (BidBison plans) ----
    async createSubscription({ customerId, priceId, paymentMethodId, userId, planKey, planName, trialDays, replacing = null }) {
        const created = await this.stripe.subscriptions.create({
            customer: customerId,
            items: [{ price: priceId, quantity: 1 }],
            default_payment_method: paymentMethodId,
            // An unpaid first invoice leaves the subscription `incomplete` for the browser to finish (3-D Secure), never silently failed.
            payment_behavior: 'default_incomplete',
            payment_settings: { save_default_payment_method: 'on_subscription', payment_method_types: ['card'] },
            ...(trialDays > 0 ? { trial_period_days: trialDays, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } } : {}),
            description: `${BRAND} · BidBison ${planName}`,
            metadata: platformMetadata(userId, 'bidbison', { plan: planKey }),
            expand: ['default_payment_method', 'latest_invoice.confirmation_secret', 'pending_setup_intent'],
        // `replacing` = the unfinished attempt just cancelled: a retry in the same minute must not replay that attempt's answer.
        }, { idempotencyKey: `${PLATFORM}-sub-${userId}-${priceId}-${replacing || 'new'}-${Math.floor(Date.now() / 60_000)}` });
        // A paid start that needs 3-D Secure carries the invoice's confirmation secret; a trial that needs it carries a SetupIntent.
        const invoiceSecret = created.status === 'incomplete' ? created.latest_invoice?.confirmation_secret?.client_secret ?? null : null;
        const setupSecret = created.pending_setup_intent?.status === 'requires_action' ? created.pending_setup_intent.client_secret ?? null : null;
        const action = invoiceSecret ? { kind: 'payment', clientSecret: invoiceSecret } : setupSecret ? { kind: 'setup', clientSecret: setupSecret } : null;
        return { sub: toSub(created), action };
    }

    async getSubscription(id) {
        return toSub(await this.stripe.subscriptions.retrieve(id, { expand: EXPAND }));
    }

    async listSubscriptions(customerId) {
        const list = await this.stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20, expand: EXPAND.map((e) => `data.${e}`) });
        return list.data.map(toSub);
    }

    async changePrice(subscriptionId, itemId, priceId, prorate, planName) {
        return toSub(await this.stripe.subscriptions.update(subscriptionId, {
            items: [{ id: itemId, price: priceId }],
            proration_behavior: prorate ? 'create_prorations' : 'none',
            ...(planName ? { description: `${BRAND} · BidBison ${planName}` } : {}),
            expand: EXPAND,
        }));
    }

    async setCancelAtPeriodEnd(subscriptionId, value) {
        return toSub(await this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: value, expand: EXPAND }));
    }

    async cancelNow(subscriptionId) {
        return toSub(await this.stripe.subscriptions.cancel(subscriptionId, { expand: EXPAND }));
    }

    async setDefaultCard(customerId, subscriptionId, paymentMethodId) {
        await this.stripe.customers.update(customerId, { invoice_settings: { default_payment_method: paymentMethodId } });
        if (subscriptionId) await this.stripe.subscriptions.update(subscriptionId, { default_payment_method: paymentMethodId });
    }

    async resumeAndCollect(subscriptionId) {
        // Resuming alone leaves the subscription paused until the invoice is paid, so charge it straight away.
        const resumed = await this.stripe.subscriptions.resume(subscriptionId, { billing_cycle_anchor: { type: 'now' }, expand: ['latest_invoice'] });
        const invoice = resumed.latest_invoice;
        if (invoice && typeof invoice === 'object' && invoice.status === 'open') await this.stripe.invoices.pay(invoice.id, { off_session: true });
    }

    async getPrice(priceId) {
        const price = await this.stripe.prices.retrieve(priceId);
        return { amountCents: Number(price.unit_amount ?? 0), currency: price.currency.toUpperCase() };
    }

    // ---- invoices (Refunzo commission) ----
    async getInvoice(id) {
        return toInvoice(await this.stripe.invoices.retrieve(id));
    }

    async createDraftInvoice({ customerId, currency, description, metadata, idempotencyKey }) {
        return toInvoice(await this.stripe.invoices.create({
            customer: customerId,
            currency: currency.toLowerCase(),
            collection_method: 'charge_automatically',
            // We decide when it is finalized and charged (after the notice period), and it holds only the items we add.
            auto_advance: false,
            pending_invoice_items_behavior: 'exclude',
            description,
            metadata,
        }, { idempotencyKey }));
    }

    async addInvoiceItem({ customerId, invoiceId, amountMinor, currency, description, metadata, idempotencyKey }) {
        await this.stripe.invoiceItems.create({
            customer: customerId, invoice: invoiceId, amount: amountMinor, currency: currency.toLowerCase(), description, metadata,
        }, { idempotencyKey });
    }

    async finalizeInvoice(id) {
        const current = await this.stripe.invoices.retrieve(id);
        if (current.status !== 'draft') return toInvoice(current);
        return toInvoice(await this.stripe.invoices.finalizeInvoice(id, { auto_advance: false }));
    }

    async payInvoice(id, paymentMethodId) {
        try {
            const paid = await this.stripe.invoices.pay(id, { off_session: true, ...(paymentMethodId ? { payment_method: paymentMethodId } : {}) });
            return { invoice: toInvoice(paid), error: null };
        } catch (error) {
            // A decline, a card that needs 3-D Secure, no card at all: the invoice stays open and can be paid on its hosted page.
            if (error?.type !== 'StripeCardError' && error?.type !== 'StripeInvalidRequestError') throw error;
            return { invoice: toInvoice(await this.stripe.invoices.retrieve(id)), error: String(error?.message ?? 'The payment did not go through.').slice(0, 255) };
        }
    }

    // ---- the saved card ----
    async createSetupIntent({ customerId, userId }) {
        const intent = await this.stripe.setupIntents.create({
            customer: customerId,
            usage: 'off_session',
            payment_method_types: ['card'],
            description: `${BRAND} saved card`,
            metadata: platformMetadata(userId, null, { purpose: 'default_card' }),
        });
        if (!intent.client_secret) throw new ApiError(502, 'Stripe did not return a card form. Please try again.');
        return { id: intent.id, clientSecret: intent.client_secret };
    }

    async retrieveSetupIntent(id) {
        return toSetupIntent(await this.stripe.setupIntents.retrieve(id, { expand: ['payment_method'] }));
    }

    async latestSucceededSetupIntentId(customerId) {
        // Stripe lists newest first.
        const list = await this.stripe.setupIntents.list({ customer: customerId, limit: 10 });
        return list.data.find((intent) => intent.status === 'succeeded')?.id ?? null;
    }
}

module.exports = { StripeGateway, PLATFORM, BRAND, platformMetadata, parseEvent, toSub, toInvoice, toCard };
