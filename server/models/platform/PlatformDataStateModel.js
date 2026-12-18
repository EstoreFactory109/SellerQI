// Central fetch, "one last updated date": the last day all of a seller's data kinds are complete for one marketplace, as last sent
// to BidBison and Refunzo (Services/Platform/DataState.js). One row per user, country and region.
const mongoose = require('mongoose');

const platformDataStateSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        country: { type: String, required: true },
        region: { type: String, required: true },
        marketplaceId: { type: String, default: null },
        through: { type: String, default: null }, // YYYY-MM-DD, the marketplace's day
        kinds: { type: mongoose.Schema.Types.Mixed, default: null }, // { finance, ads, refunds }: each kind's own newest complete day
        sentAt: { type: Date, default: null },
        tasksHeldSince: { type: Date, default: null }, // first task rebuild held for incomplete data (DataState.holdTasks); null = not held
    },
    { timestamps: true },
);

platformDataStateSchema.index({ userId: 1, country: 1, region: 1 }, { unique: true });

module.exports = mongoose.model('PlatformDataState', platformDataStateSchema);
