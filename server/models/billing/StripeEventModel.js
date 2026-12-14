/**
 * Stripe events the eStore Factory billing has handled (BidBison plans, the saved card, Refunzo
 * commission), so a repeated delivery is handled once. A handler that fails deletes its row, so
 * Stripe's retry is handled again. SellerQI's own events keep PaymentLogs for this.
 */
const mongoose = require('mongoose');

const stripeEventSchema = new mongoose.Schema(
    {
        _id: { type: String }, // the Stripe event id
        type: { type: String, required: true },
    },
    { timestamps: { createdAt: 'receivedAt', updatedAt: false } }
);

module.exports = mongoose.model('StripeEvent', stripeEventSchema);
