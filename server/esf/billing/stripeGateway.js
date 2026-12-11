const Stripe = require('stripe-esf');
const { HttpError } = require('../utils/httpError.js');
const idOf = (value) => (typeof value === 'string' ? value : value?.id ?? null);
const toCard = (pm) => {
    const card = pm && typeof pm === 'object' ? pm.card : null;
    return card ? { brand: String(card.brand), last4: String(card.last4), expMonth: Number(card.exp_month), expYear: Number(card.exp_year) } : null;
};
const toSub = (s) => {
    const item = s.items?.data?.[0];
    const price = item?.price;
    // The billing period lives on the subscription item in current Stripe API versions.
    const periodStart = item?.current_period_start ?? s.current_period_start ?? null;
    const periodEnd = item?.current_period_end ?? s.current_period_end ?? null;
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
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        trialStart: s.trial_start ?? null,
        trialEnd: s.trial_end ?? null,
        card: toCard(s.default_payment_method),
        metadata: (s.metadata ?? {}),
        latestInvoiceId: idOf(s.latest_invoice)
    };
};
const toInvoice = (i) => ({
    id: i.id,
    number: i.number ?? null,
    customerId: idOf(i.customer),
    // Newer API versions moved the subscription under parent.subscription_details.
    subscriptionId: idOf(i.parent?.subscription_details?.subscription ?? i.subscription),
    amountPaidCents: Number(i.amount_paid ?? 0),
    amountDueCents: Number(i.amount_due ?? 0),
    currency: String(i.currency ?? 'usd').toUpperCase(),
    status: String(i.status ?? 'open'),
    createdAt: Number(i.created ?? 0),
    billingReason: i.billing_reason ?? null,
    periodEnd: i.lines?.data?.[0]?.period?.end ?? null,
    paidAt: i.status_transitions?.paid_at ?? null,
    metadata: (i.metadata ?? {}),
    hostedUrl: i.hosted_invoice_url ?? null
});
const toPaymentIntent = (pi) => {
    const pm = pi.payment_method && typeof pi.payment_method === 'object' ? pi.payment_method.card : null;
    const charged = pi.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge.payment_method_details?.card : null;
    const card = pm ?? charged;
    return {
        id: pi.id,
        customerId: idOf(pi.customer),
        status: String(pi.status),
        amountCents: Number(pi.amount ?? 0),
        currency: String(pi.currency ?? 'usd').toUpperCase(),
        clientSecret: pi.client_secret ?? null,
        card: card?.last4 ? { brand: String(card.brand ?? ''), last4: String(card.last4) } : null,
        lastError: pi.last_payment_error?.message ?? null,
        metadata: (pi.metadata ?? {})
    };
};
const toCheckout = (c) => ({
    id: c.id,
    customerId: idOf(c.customer),
    status: String(c.status),
    mode: String(c.mode),
    subscriptionId: idOf(c.subscription),
    setupPaymentMethodId: idOf(c.setup_intent?.payment_method),
    userId: c.metadata?.esfUserId ?? null
});
const toSetupIntent = (si) => ({
    id: si.id,
    customerId: idOf(si.customer),
    status: String(si.status),
    paymentMethodId: idOf(si.payment_method),
    card: toCard(si.payment_method),
    userId: si.metadata?.esfUserId ?? null,
    lastError: si.last_setup_error?.message ?? null
});
const EXPAND = ['default_payment_method'];
class StripeSdkGateway {
    constructor(secretKey, webhookSecret) {
        this.webhookSecret = webhookSecret;
        this.stripe = new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 20_000 });
    }
    async createCustomer(input) {
        // The user id travels with the customer so a Stripe event can always be traced back to the person.
        // One customer per person for every app, so one saved card and one invoice history serve SellerQI, BidBison and Refunzo.
        const customer = await this.stripe.customers.create({ email: input.email, name: input.name, metadata: { esfUserId: input.userId, app: 'platform' } }, { idempotencyKey: `esf-customer-${input.userId}` });
        return { id: customer.id };
    }
    async createSubscriptionCheckout(input) {
        const session = await this.stripe.checkout.sessions.create({
            mode: 'subscription',
            customer: input.customerId,
            line_items: [{ price: input.priceId, quantity: 1 }],
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            payment_method_collection: input.collectCard ? 'always' : 'if_required',
            client_reference_id: input.userId,
            metadata: { esfUserId: input.userId, app: 'bidbison', plan: input.planKey },
            subscription_data: {
                trial_period_days: input.trialDays,
                metadata: { esfUserId: input.userId, app: 'bidbison', plan: input.planKey },
                // With a card the subscription is cancelled if the card is missing at trial end; without one it pauses (the person can add a card and resume).
                trial_settings: { end_behavior: { missing_payment_method: input.collectCard ? 'cancel' : 'pause' } }
            }
        });
        if (!session.url)
            throw new HttpError(502, 'Stripe did not return a checkout page. Please try again.');
        return { id: session.id, url: session.url };
    }
    async createSubscription(input) {
        const metadata = input.metadata ?? { esfUserId: input.userId, app: 'bidbison', plan: input.planKey };
        const created = await this.stripe.subscriptions.create({
            customer: input.customerId,
            items: [{ price: input.priceId, quantity: 1 }],
            default_payment_method: input.paymentMethodId,
            // Never charge silently into a failed state: an unpaid first invoice leaves the subscription `incomplete` for the browser to finish.
            payment_behavior: 'default_incomplete',
            payment_settings: { save_default_payment_method: 'on_subscription', payment_method_types: ['card'] },
            ...(input.trialDays > 0 ? { trial_period_days: input.trialDays, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } } : {}),
            metadata,
            ...(input.description ? { description: input.description } : {}),
            expand: ['default_payment_method', 'latest_invoice.confirmation_secret', 'pending_setup_intent']
        }, { idempotencyKey: `esf-sub-${input.userId}-${input.priceId}-${metadata.country ?? ''}${metadata.region ?? ''}-${Math.floor(Date.now() / 60_000)}` });
        // A paid start that needs 3-D Secure carries the invoice's confirmation secret; a trial that needs it carries a SetupIntent.
        const invoiceSecret = created.status === 'incomplete' ? created.latest_invoice?.confirmation_secret?.client_secret ?? null : null;
        const setupSecret = created.pending_setup_intent?.status === 'requires_action' ? created.pending_setup_intent.client_secret ?? null : null;
        const action = invoiceSecret ? { kind: 'payment', clientSecret: invoiceSecret } : setupSecret ? { kind: 'setup', clientSecret: setupSecret } : null;
        return { sub: toSub(created), action };
    }
    async chargeCard(input) {
        const created = await this.stripe.paymentIntents.create({
            amount: input.amountCents,
            currency: input.currency.toLowerCase(),
            customer: input.customerId,
            payment_method: input.paymentMethodId,
            allowed_payment_method_types: ['card'],
            confirm: true,
            description: input.description,
            metadata: input.metadata,
            ...(input.receiptEmail ? { receipt_email: input.receiptEmail } : {}),
            expand: ['payment_method', 'latest_charge']
        }, { idempotencyKey: input.idempotencyKey }).catch((error) => {
            // A declined card comes back as an error carrying the payment intent: report it as a failed intent, not a crash.
            if (error?.raw?.payment_intent)
                return error.raw.payment_intent;
            throw error;
        });
        return toPaymentIntent(created);
    }
    async retrievePaymentIntent(id) {
        return toPaymentIntent(await this.stripe.paymentIntents.retrieve(id, { expand: ['payment_method', 'latest_charge'] }));
    }
    async getInvoice(id) {
        return toInvoice(await this.stripe.invoices.retrieve(id));
    }
    async createDraftInvoice(input) {
        const invoice = await this.stripe.invoices.create({
            customer: input.customerId,
            currency: input.currency.toLowerCase(),
            collection_method: 'charge_automatically',
            // We decide when it is finalized and charged (after the notice period), and it holds only the items we add to it.
            auto_advance: false,
            pending_invoice_items_behavior: 'exclude',
            description: input.description,
            metadata: input.metadata
        }, { idempotencyKey: input.idempotencyKey });
        return toInvoice(invoice);
    }
    async addInvoiceItem(input) {
        await this.stripe.invoiceItems.create({
            customer: input.customerId,
            invoice: input.invoiceId,
            amount: input.amountMinor,
            currency: input.currency.toLowerCase(),
            description: input.description,
            metadata: input.metadata
        }, { idempotencyKey: input.idempotencyKey });
    }
    async finalizeInvoice(id) {
        const current = await this.stripe.invoices.retrieve(id);
        if (current.status !== 'draft')
            return toInvoice(current);
        return toInvoice(await this.stripe.invoices.finalizeInvoice(id, { auto_advance: false }));
    }
    async payInvoice(id, paymentMethodId) {
        try {
            const paid = await this.stripe.invoices.pay(id, { off_session: true, ...(paymentMethodId ? { payment_method: paymentMethodId } : {}) });
            return { invoice: toInvoice(paid), error: null };
        }
        catch (error) {
            // A decline, a card that needs 3-D Secure, no card at all: the invoice stays open and the person can pay it on its hosted page.
            const e = error;
            if (e?.type !== 'StripeCardError' && e?.type !== 'StripeInvalidRequestError')
                throw error;
            return { invoice: toInvoice(await this.stripe.invoices.retrieve(id)), error: String(e?.message ?? 'The payment did not go through.').slice(0, 255) };
        }
    }
    async cancelPaymentIntent(id) {
        const pi = await this.stripe.paymentIntents.retrieve(id);
        if (['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(pi.status))
            await this.stripe.paymentIntents.cancel(id);
    }
    async findPriceByLookupKey(lookupKey) {
        const { data } = await this.stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
        const price = data[0];
        if (!price)
            return null;
        return {
            id: price.id, active: price.active, amountCents: Number(price.unit_amount ?? 0), currency: price.currency.toUpperCase(), type: price.type,
            interval: price.recurring?.interval ?? null, intervalCount: price.recurring?.interval_count ?? 1
        };
    }
    async createSetupCheckout(input) {
        const session = await this.stripe.checkout.sessions.create({
            mode: 'setup',
            customer: input.customerId,
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            metadata: { esfUserId: input.userId, app: 'bidbison', ...(input.subscriptionId ? { subscriptionId: input.subscriptionId } : {}) }
        });
        if (!session.url)
            throw new HttpError(502, 'Stripe did not return a page. Please try again.');
        return { id: session.id, url: session.url };
    }
    async retrieveCheckout(sessionId) {
        return toCheckout(await this.stripe.checkout.sessions.retrieve(sessionId, { expand: ['setup_intent'] }));
    }
    async getSubscription(id) {
        return toSub(await this.stripe.subscriptions.retrieve(id, { expand: EXPAND }));
    }
    async listSubscriptions(customerId) {
        const list = await this.stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20, expand: EXPAND.map((e) => `data.${e}`) });
        return list.data.map(toSub);
    }
    async changePrice(subscriptionId, itemId, priceId, prorate) {
        const updated = await this.stripe.subscriptions.update(subscriptionId, {
            items: [{ id: itemId, price: priceId }],
            proration_behavior: prorate ? 'create_prorations' : 'none',
            expand: EXPAND
        });
        return toSub(updated);
    }
    async setCancelAtPeriodEnd(subscriptionId, value) {
        return toSub(await this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: value, expand: EXPAND }));
    }
    async cancelNow(subscriptionId) {
        return toSub(await this.stripe.subscriptions.cancel(subscriptionId, { expand: EXPAND }));
    }
    async setDefaultCard(customerId, subscriptionId, paymentMethodId) {
        await this.stripe.customers.update(customerId, { invoice_settings: { default_payment_method: paymentMethodId } });
        if (subscriptionId)
            await this.stripe.subscriptions.update(subscriptionId, { default_payment_method: paymentMethodId });
    }
    async resumeAndCollect(subscriptionId) {
        // Resuming alone leaves the subscription paused until the invoice is paid, so charge it straight away.
        const resumed = await this.stripe.subscriptions.resume(subscriptionId, { billing_cycle_anchor: { type: 'now' }, expand: ['latest_invoice'] });
        const invoice = resumed.latest_invoice;
        if (invoice && typeof invoice === 'object' && invoice.status === 'open') {
            await this.stripe.invoices.pay(invoice.id, { off_session: true });
        }
    }
    async getPrice(priceId) {
        const price = await this.stripe.prices.retrieve(priceId);
        return { amountCents: Number(price.unit_amount ?? 0), currency: price.currency.toUpperCase() };
    }
    async createSetupIntent(input) {
        const intent = await this.stripe.setupIntents.create({
            customer: input.customerId,
            usage: 'off_session',
            allowed_payment_method_types: ['card'],
            metadata: { esfUserId: input.userId, purpose: 'default_card' }
        });
        if (!intent.client_secret)
            throw new HttpError(502, 'Stripe did not return a card form. Please try again.');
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
    verifyWebhook(rawBody, signature) {
        // An unset secret makes every delivery fail verification (fails closed).
        let event;
        try {
            event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
        }
        catch {
            throw new HttpError(400, 'Invalid webhook signature.', 'BAD_SIGNATURE');
        }
        const object = event.data.object;
        const type = event.type;
        const isInvoice = type.startsWith('invoice.');
        const isCheckout = type.startsWith('checkout.session.');
        const invoice = isInvoice ? toInvoice(object) : null;
        return {
            id: event.id,
            type,
            customerId: idOf(object.customer),
            subscriptionId: type.startsWith('customer.subscription.') ? object.id : invoice?.subscriptionId ?? (isCheckout ? idOf(object.subscription) : null),
            invoice,
            paymentIntentId: type.startsWith('payment_intent.') ? object.id : type === 'charge.refunded' ? idOf(object.payment_intent) : null,
            refund: type === 'charge.refunded' ? { amountRefundedCents: Number(object.amount_refunded ?? 0), amountCents: Number(object.amount ?? 0) } : null,
            checkout: isCheckout ? { id: object.id, customerId: idOf(object.customer), status: String(object.status), mode: String(object.mode), subscriptionId: idOf(object.subscription), setupPaymentMethodId: null, userId: object.metadata?.esfUserId ?? null } : null,
            setupIntentId: type.startsWith('setup_intent.') ? object.id : null
        };
    }
}

module.exports = { StripeSdkGateway };
