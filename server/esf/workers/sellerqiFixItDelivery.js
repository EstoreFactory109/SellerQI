// Fix it payments reach SellerQI through the outbox like every other app message, but are handed over in-process (SellerQI is
// this backend): FixItEsfBilling.applyPurchase / applySubscription run SellerQI's after-payment work (acknowledgement email,
// ESF client, Zoho task, team email). The outbox keeps the retries: a failure there is tried again, never lost.
const { fixItPackage } = require('../billing/sellerqiPackages.js');
const { AppPurchaseRepository } = require('../repositories/appPurchaseRepository.js');
const iso = (value) => (value ? new Date(value).toISOString() : null);
const parseContext = (text) => {
    if (!text)
        return null;
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
};
const purchaseOf = (row) => {
    const pkg = fixItPackage(row.packageKey);
    return {
        purchaseId: row.id,
        packageId: row.packageKey,
        packageName: pkg?.name ?? row.packageKey,
        tasks: pkg?.tasks ?? null,
        billing: row.billing,
        country: row.country,
        region: row.region,
        status: row.status, // paid | refunded
        amount: row.amountCents / 100,
        currency: row.currency,
        amountRefunded: row.amountRefundedCents / 100,
        period: row.period,
        periodEnd: iso(row.periodEnd),
        paidAt: iso(row.paidAt),
        refundedAt: iso(row.refundedAt),
        stripeSubscriptionId: row.stripeSubscriptionId,
        stripeInvoiceId: row.stripeInvoiceId,
        stripePaymentIntentId: row.stripePaymentIntentId,
        card: row.cardLast4 ? { brand: row.cardBrand, last4: row.cardLast4 } : null,
        context: parseContext(row.context)
    };
};
const subscriptionOf = (row, seq) => {
    const pkg = fixItPackage(row.planKey ?? '');
    return {
        seq,
        esfSubscriptionId: row.id, // what SellerQI names when it asks eStore Factory to cancel or resume it
        stripeSubscriptionId: row.stripeSubscriptionId,
        packageId: row.planKey,
        packageName: pkg?.name ?? row.planKey,
        tasks: pkg?.tasks ?? null,
        priceUsd: row.amountCents / 100,
        country: row.country,
        region: row.region,
        status: row.status, // Stripe's own vocabulary, as SellerQI stores it
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        currentPeriodEnd: iso(row.currentPeriodEnd),
        startedAt: iso(row.createdAt),
        canceledAt: iso(row.canceledAt),
        endedAt: row.status === 'canceled' ? iso(row.canceledAt ?? row.updatedAt) : null
    };
};
const defaultApply = () => require('../../Services/Stripe/FixItEsfBilling.js');
const sellerqiFixItDelivery = ({ purchases = new AppPurchaseRepository(), apply = defaultApply } = {}) => ({
    'sellerqi:fixit.purchase': {
        // null: nothing to hand over (the row is gone or not paid).
        deliver: async (row) => {
            if (!row.userId || !row.aggregateId)
                return null;
            const purchase = await purchases.find(row.aggregateId);
            if (!purchase || (purchase.status !== 'paid' && purchase.status !== 'refunded'))
                return null;
            await apply().applyPurchase(row.userId, purchaseOf(purchase));
            return true;
        }
    },
    'sellerqi:fixit.subscription': {
        deliver: async (row) => {
            if (!row.userId || !row.aggregateId)
                return null;
            const sub = await purchases.findSubscription(row.aggregateId);
            if (!sub)
                return null;
            await apply().applySubscription(row.userId, subscriptionOf(sub, Number(row.seq)));
            return true;
        }
    }
});

module.exports = { purchaseOf, subscriptionOf, sellerqiFixItDelivery };
