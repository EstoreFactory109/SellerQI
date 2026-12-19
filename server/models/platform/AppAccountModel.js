/**
 * Whether a person has an account inside BidBison or Refunzo yet (SellerQI is this backend, so it needs none).
 * One row per person and app: `pending` while the account.provision message is on its way, `ready` once the app
 * confirmed it, `failed` when it could not be set up (asked again on the next open, up to the attempt cap).
 */
const mongoose = require('mongoose');

const appAccountSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        app: { type: String, enum: ['bidbison', 'refunzo'], required: true },
        status: { type: String, enum: ['pending', 'ready', 'failed'], default: 'pending' },
        attempts: { type: Number, default: 0 },
        lastError: { type: String, default: null, maxlength: 255 },
        // The person's id inside the app, as it answered.
        appUserRef: { type: String, default: null, maxlength: 64 },
        requestedAt: { type: Date, default: Date.now },
        readyAt: { type: Date, default: null },
        // BidBison: when the person's first Amazon fetch had arrived (Open tool unlocks; never asked again after).
        dataReadyAt: { type: Date, default: null },
        // Made only so the app fetches the person's data for eStore Factory (central fetch): the person is not the app's
        // customer, so they are told nothing, billed nothing and shown nothing there. Cleared when they start the app.
        dataOnly: { type: Boolean, default: false },
        activatedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

appAccountSchema.index({ userId: 1, app: 1 }, { unique: true });

module.exports = mongoose.model('AppAccount', appAccountSchema);
