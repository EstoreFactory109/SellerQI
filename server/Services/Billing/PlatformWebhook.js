/**
 * The eStore Factory part of SellerQI's one Stripe webhook (/app/stripe/webhook,
 * StripeWebhookService). Objects eStore Factory billing created carry metadata.platform =
 * 'estorefactory' (StripeGateway.js); their events come here, everything else stays with SellerQI
 * (its plans and Fix it, whose objects carry purchaseType / planType).
 */
const StripeEvent = require('../../models/billing/StripeEventModel.js');
const BillingAccounts = require('./BillingAccounts.js');
const { PLATFORM, parseEvent } = require('./StripeGateway.js');
const logger = require('../../utils/Logger.js');

// Where an object's metadata can be, across Stripe API versions and object kinds (an invoice
// carries its subscription's metadata under subscription_details or parent.subscription_details).
const metadataOf = (object) => [
    object?.metadata,
    object?.subscription_details?.metadata,
    object?.parent?.subscription_details?.metadata,
    object?.lines?.data?.[0]?.metadata,
].find((m) => m && m.platform) || null;

const isPlatformEvent = (event) => metadataOf(event?.data?.object)?.platform === PLATFORM;

/**
 * Handles one platform event once. A failure forgets the event (so Stripe's retry is handled) and is
 * rethrown, so the webhook answers 500 and Stripe tries again.
 */
const handle = async (event, services = require('./index.js')) => {
    try {
        await StripeEvent.create({ _id: event.id, type: event.type });
    } catch (error) {
        if (error?.code === 11000) return { skipped: true, reason: 'duplicate' };
        throw error;
    }
    try {
        const parsed = parseEvent(event);
        const account = parsed.customerId ? await BillingAccounts.forCustomer(parsed.customerId) : null;
        if (!account) {
            logger.warn(`[Billing] Stripe event ${event.id} (${event.type}) for a customer with no billing account, ignored`);
            return { skipped: true, reason: 'unknown_customer' };
        }
        const product = metadataOf(event.data.object)?.product;
        const handler = product === 'refunzo' ? services.refunzoCommission() : services.bidbisonBilling();
        const handled = await handler.handleEvent(String(account.userId), account.stripeCustomerId, parsed);
        return handled ? { handled: true } : { skipped: true, reason: 'not_needed' };
    } catch (error) {
        await StripeEvent.deleteOne({ _id: event.id }).catch(() => undefined);
        throw error;
    }
};

module.exports = { isPlatformEvent, handle, metadataOf };
