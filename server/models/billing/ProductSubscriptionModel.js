/**
 * A subscription eStore Factory bills for another product (BidBison plans today), copied from
 * Stripe. One row per Stripe subscription; a person who cancelled and came back has several, and
 * the newest one is theirs now. Always written from a subscription just read from Stripe, never
 * from a webhook body, so a late event cannot move it backwards.
 *
 * Fix it subscriptions keep SellerQI's own FixItSubscription; SellerQI plans keep Subscription.
 */
const mongoose = require('mongoose');

const productSubscriptionSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        product: { type: String, enum: ['bidbison'], required: true },
        stripeSubscriptionId: { type: String, required: true, unique: true },
        stripeCustomerId: { type: String, required: true },
        // Stripe's own status (trialing, active, past_due, paused, canceled, incomplete...).
        status: { type: String, required: true },
        planKey: { type: String, default: null },
        priceId: { type: String, default: null },
        billingInterval: { type: String, enum: ['month', 'year'], default: 'month' },
        amountCents: { type: Number, default: 0 },
        currency: { type: String, default: 'USD' },
        currentPeriodStart: { type: Date, default: null },
        currentPeriodEnd: { type: Date, default: null },
        trialStart: { type: Date, default: null },
        trialEnd: { type: Date, default: null },
        cancelAtPeriodEnd: { type: Boolean, default: false },
        canceledAt: { type: Date, default: null },
    },
    { timestamps: true }
);

productSubscriptionSchema.index({ userId: 1, product: 1, createdAt: -1 });

module.exports = mongoose.model('ProductSubscription', productSubscriptionSchema);
