/**
 * A person's Refunzo commission invoice for one month and currency: a draft Stripe invoice that
 * collects the month's usage, then is finalized and charged on the saved card once the notice
 * period (chargeAfter) is over.
 *
 *   draft -> open (being charged) -> paid
 *                                 -> failed (retried every few days, a few times) -> paid
 *   any of those -> void (voided or written off in Stripe)
 */
const mongoose = require('mongoose');

const commissionInvoiceSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        period: { type: String, required: true }, // YYYY-MM
        currency: { type: String, required: true },
        amountMinor: { type: Number, default: 0 },
        status: { type: String, enum: ['draft', 'open', 'failed', 'paid', 'void'], default: 'draft' },
        stripeInvoiceId: { type: String, default: null },
        number: { type: String, default: null },
        hostedUrl: { type: String, default: null },
        chargeAfter: { type: Date, default: null },
        attempts: { type: Number, default: 0 },
        lastError: { type: String, default: null },
        paidAt: { type: Date, default: null },
    },
    { timestamps: true }
);

commissionInvoiceSchema.index({ status: 1, chargeAfter: 1 });
commissionInvoiceSchema.index({ userId: 1, period: 1, currency: 1 });
commissionInvoiceSchema.index({ stripeInvoiceId: 1 }, { unique: true, partialFilterExpression: { stripeInvoiceId: { $type: 'string' } } });

module.exports = mongoose.model('CommissionInvoice', commissionInvoiceSchema);
