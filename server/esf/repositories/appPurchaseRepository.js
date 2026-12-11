const { randomUUID } = require('crypto');
const { collection, specs, toDoc, toRow, toRows } = require('../db/schema.js');
const purchases = () => collection(specs.appPurchases);
const subscriptions = () => collection(specs.billingSubscriptions);
const touch = (fields) => ({ ...fields, updatedAt: new Date() });
// One row per paid period of an app's per-marketplace packages (esf_app_purchases), and those apps' subscriptions
// (esf_billing_subscriptions rows with a country/region).
class AppPurchaseRepository {
    async create(input) {
        const id = randomUUID();
        await purchases().insertOne(toDoc(specs.appPurchases, { id, ...input }));
        return (await this.find(id));
    }
    async find(id) {
        return toRow(specs.appPurchases, await purchases().findOne({ _id: id }));
    }
    async findByPaymentIntent(paymentIntentId) {
        return toRow(specs.appPurchases, await purchases().findOne({ stripePaymentIntentId: paymentIntentId }));
    }
    async findByInvoice(invoiceId) {
        return toRow(specs.appPurchases, await purchases().findOne({ stripeInvoiceId: invoiceId }));
    }
    async update(id, set) {
        await purchases().updateOne({ _id: id }, { $set: touch(set) });
    }
    // pending -> paid exactly once (the page and the webhook may both report the same payment). true = this call did it.
    async markPaid(id, set) {
        const result = await purchases().updateOne({ _id: id, status: { $in: ['pending', 'failed'] } }, { $set: touch({ ...set, status: 'paid' }) });
        return result.matchedCount > 0;
    }
    async countPaidMonths(stripeSubscriptionId) {
        return purchases().countDocuments({ stripeSubscriptionId, status: { $in: ['paid', 'refunded'] } });
    }
    // A paid (not fully refunded) one-time package for this marketplace: it can be bought once.
    async firstPaidTrial(userId, app, packageKey, country, region) {
        const rows = await purchases().find({ userId, app, packageKey, country, region, status: 'paid' }).sort({ paidAt: 1 }).limit(1).toArray();
        return toRow(specs.appPurchases, rows[0]);
    }
    // One-time charges for this marketplace still waiting for the bank (an earlier try left at 3-D Secure).
    async pendingOneTime(userId, app, packageKey, country, region) {
        return toRows(specs.appPurchases, await purchases().find({ userId, app, packageKey, country, region, status: 'pending', billing: 'one_time' }).toArray());
    }
    async listSubscriptions(userId, app) {
        return toRows(specs.billingSubscriptions, await subscriptions().find({ userId, app }).sort({ createdAt: -1 }).toArray());
    }
    async findSubscription(id) {
        return toRow(specs.billingSubscriptions, await subscriptions().findOne({ _id: id }));
    }
    async listLiveSubscriptions(userId, app, country, region, statuses) {
        return toRows(specs.billingSubscriptions, await subscriptions().find({ userId, app, country, region, status: { $in: [...statuses] } }).toArray());
    }
}

module.exports = { AppPurchaseRepository };
