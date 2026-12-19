// A finished Amazon report another app (Refunzo) fetched for a seller, announced so SellerQI can read the
// same document instead of asking Amazon again (central fetch, Phase 3 step 3). Kept 3 days.
const mongoose = require('mongoose');

const sharedAppReportSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        app: { type: String, required: true }, // who fetched it: 'refunzo'
        type: { type: String, required: true }, // ledger_summary | ledger_detail | reimbursements
        country: { type: String, required: true },
        region: { type: String, required: true },
        marketplaceId: { type: String, required: true },
        reportId: { type: String, required: true },
        reportDocumentId: { type: String, required: true },
        from: { type: Date, required: true }, // the times the app asked Amazon for
        to: { type: Date, required: true },
        status: { type: String, enum: ['waiting', 'used', 'failed'], default: 'waiting' },
        note: { type: String, default: null },
        receivedAt: { type: Date, default: Date.now },
        expireAt: { type: Date, required: true },
    },
    { timestamps: false },
);

sharedAppReportSchema.index({ userId: 1, country: 1, region: 1, type: 1, receivedAt: -1 });
sharedAppReportSchema.index({ userId: 1, type: 1, reportDocumentId: 1 }, { unique: true });
sharedAppReportSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('SharedAppReport', sharedAppReportSchema);
