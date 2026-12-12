/**
 * A person's eStore Factory billing account: their one Stripe customer and their saved card.
 *
 * One per person, for every product (Fix it, BidBison, Refunzo), so one card and one invoice
 * history serve them all. The card is the one saved on the eStore Factory card page (a Stripe
 * SetupIntent; nothing charged) or the last one a BidBison subscription was paid with.
 */
const mongoose = require('mongoose');

const cardSchema = new mongoose.Schema(
    {
        brand: { type: String, required: true },
        last4: { type: String, required: true },
        expMonth: { type: Number, default: null },
        expYear: { type: Number, default: null },
        // Known when the card was saved on the card page; a card copied from a subscription may not carry it.
        stripePaymentMethodId: { type: String, default: null },
    },
    { _id: false }
);

const billingAccountSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
        stripeCustomerId: { type: String, required: true, unique: true },
        card: { type: cardSchema, default: null },
    },
    { timestamps: true }
);

module.exports = mongoose.model('BillingAccount', billingAccountSchema);
