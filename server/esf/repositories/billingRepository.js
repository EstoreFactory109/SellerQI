const { randomUUID } = require('crypto');
const { isDuplicateKey } = require('../db/client.js');
const { collection, specs, toDoc, toRow, toUpsert } = require('../db/schema.js');
const customers = () => collection(specs.billingCustomers);
const subscriptions = () => collection(specs.billingSubscriptions);
const events = () => collection(specs.stripeEvents);
class BillingRepository {
    // The person's one Stripe customer (shared by every app).
    async findCustomer(userId) {
        return toRow(specs.billingCustomers, await customers().findOne({ userId }));
    }
    async findCustomerByStripeId(stripeCustomerId) {
        return toRow(specs.billingCustomers, await customers().findOne({ stripeCustomerId }));
    }
    // One Stripe customer per person. If two requests race, the first one wins and both get the same customer back
    // (the loser's Stripe customer is never used; Stripe's idempotency key normally makes it the same customer anyway).
    async saveCustomer(userId, stripeCustomerId) {
        try {
            await customers().insertOne(toDoc(specs.billingCustomers, { id: randomUUID(), userId, app: 'platform', stripeCustomerId }));
        }
        catch (error) {
            if (!isDuplicateKey(error))
                throw error;
        }
        return (await this.findCustomer(userId));
    }
    // One row per Stripe subscription: a second save for the same subscription updates the first.
    async upsertSubscription(data) {
        // userId and app never change for a Stripe subscription, so they are written on insert only.
        await subscriptions().updateOne({ stripeSubscriptionId: data.stripeSubscriptionId }, toUpsert(specs.billingSubscriptions, { id: randomUUID(), ...data }, ['userId', 'app', 'stripeSubscriptionId']), { upsert: true });
    }
    // The newest subscription the person has for the app (a person who cancelled and came back has several rows).
    async latestSubscription(userId, app) {
        const rows = await subscriptions().find({ userId, app }).sort({ createdAt: -1 }).limit(1).toArray();
        return toRow(specs.billingSubscriptions, rows[0]);
    }
    async findSubscription(stripeSubscriptionId) {
        return toRow(specs.billingSubscriptions, await subscriptions().findOne({ stripeSubscriptionId }));
    }
    // ---- webhook idempotency ----
    // true = first time we see this event id (go ahead and handle it); false = already handled or being handled.
    async claimEvent(id, type) {
        try {
            await events().insertOne(toDoc(specs.stripeEvents, { id, type }));
            return true;
        }
        catch (error) {
            if (isDuplicateKey(error))
                return false;
            throw error;
        }
    }
    // Handling failed: forget the event so Stripe's retry is handled again.
    async releaseEvent(id) {
        await events().deleteOne({ _id: id });
    }
}

module.exports = { BillingRepository };
