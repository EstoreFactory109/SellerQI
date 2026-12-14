/**
 * The ledger of the BidBison plan invoices and Refunzo commission invoices eStore Factory charges,
 * one row per charge. The billing page (access.estorefactory.com) lists these next to the Fix it
 * payments (SellerQI's FixItPurchase rows), and each one prints as an eStore Factory invoice.
 *
 * A charge is found again by its Stripe invoice, else its payment intent, so a webhook and the
 * page reporting the same payment write one row.
 */
const mongoose = require('mongoose');

const PRODUCTS = ['bidbison', 'refunzo'];

const customerInvoiceSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        product: { type: String, enum: PRODUCTS, required: true },
        // What the person sees, e.g. "BidBison Growth plan".
        description: { type: String, required: true, maxlength: 255 },
        amountCents: { type: Number, required: true },
        currency: { type: String, default: 'USD' },
        status: { type: String, enum: ['paid', 'due', 'void', 'refunded'], default: 'paid' },
        // Stripe's invoice number when there is one, else one of ours (ESF-…).
        number: { type: String, required: true, unique: true },
        stripeInvoiceId: { type: String, default: null },
        stripePaymentIntentId: { type: String, default: null },
        hostedUrl: { type: String, default: null },
        issuedAt: { type: Date, required: true },
        amountRefundedCents: { type: Number, default: 0 },
    },
    { timestamps: true }
);

customerInvoiceSchema.index({ userId: 1, issuedAt: -1 });
// Optional Stripe ids: unique only when set, so rows without one never collide.
customerInvoiceSchema.index({ stripeInvoiceId: 1 }, { unique: true, partialFilterExpression: { stripeInvoiceId: { $type: 'string' } } });
customerInvoiceSchema.index({ stripePaymentIntentId: 1 }, { unique: true, partialFilterExpression: { stripePaymentIntentId: { $type: 'string' } } });

const CustomerInvoice = mongoose.model('CustomerInvoice', customerInvoiceSchema);
CustomerInvoice.PRODUCTS = PRODUCTS;
module.exports = CustomerInvoice;
