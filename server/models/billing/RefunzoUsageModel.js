/**
 * A month of reimbursements Refunzo reported for one person and marketplace region, and the
 * commission due on it. Stored once per Refunzo report (externalRef); a report sent again changes
 * nothing. `recorded` until it is added to that month's commission invoice, then `invoiced`;
 * `skipped` when the commission is zero.
 */
const mongoose = require('mongoose');

const refunzoUsageSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        externalRef: { type: String, required: true, unique: true },
        period: { type: String, required: true }, // YYYY-MM
        region: { type: String, required: true },
        amountMinor: { type: Number, required: true }, // reimbursed, in the currency's minor unit
        currency: { type: String, required: true },
        rateBps: { type: Number, required: true }, // 1500 = 15%
        commissionMinor: { type: Number, required: true },
        status: { type: String, enum: ['recorded', 'invoiced', 'skipped'], default: 'recorded' },
        commissionInvoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'CommissionInvoice', default: null },
    },
    { timestamps: true }
);

refunzoUsageSchema.index({ status: 1, createdAt: 1 });
refunzoUsageSchema.index({ userId: 1, period: 1 });

module.exports = mongoose.model('RefunzoUsage', refunzoUsageSchema);
