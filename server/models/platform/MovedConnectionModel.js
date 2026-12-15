/**
 * The Amazon connections of a customer moved from BidBison (scripts/migrations/linkBidBisonAccounts.js), held here
 * until they say yes to the eStore Factory dashboard on the services page.
 *
 * Nothing reads these tokens before then: they are not on Seller.sellerAccount or RegionGrant, which every fetch,
 * schedule and worker reads, so no SellerQI fetching starts on its own. On "yes"
 * (Services/Platform/MovedDashboardAccess.js) they are written there and the first fetch starts; the tokens are then
 * removed from this document.
 */
const mongoose = require('mongoose');

const movedMarketplaceSchema = new mongoose.Schema({
    country: String,          // SellerQI code (UK, not GB)
    region: { type: String, enum: ['NA', 'EU', 'FE'] },
    marketplaceId: String,
    primary: { type: Boolean, default: false },
    sellingPartnerId: { type: String, default: null },
    sellerName: { type: String, default: null },
    spiRefreshToken: { type: String, default: null },
    // Which client made the Seller Central token: bidbison (BidBison's own), old or new (SellerQI's).
    spApiCredentials: { type: String, enum: ['old', 'new', 'bidbison'], default: 'bidbison' },
    spNeedsReconnect: { type: Boolean, default: false },
    adsRefreshToken: { type: String, default: null },
    adsProfile: {
        profileId: String,
        countryCode: String,
        currencyCode: String,
        name: String,
        type: { type: String }, // seller | vendor | agency (written this way: a bare `type` key would name the path's type)
        sellerId: String,
        timezone: String,
    },
    adsNeedsReconnect: { type: Boolean, default: false },
}, { _id: false });

const movedConnectionSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    from: { type: String, enum: ['bidbison'], default: 'bidbison' },
    appUserRef: { type: String, default: null, maxlength: 64 },
    // offered: waiting for the customer's answer; activating: their "yes" is being written; accepted: written to
    // SellerQI and fetching; unusable: nothing could be used (they connect Amazon the usual way).
    status: { type: String, enum: ['offered', 'activating', 'accepted', 'unusable'], default: 'offered' },
    // Never returned by accident: every reader that needs tokens opts in with select('+marketplaces').
    marketplaces: { type: [movedMarketplaceSchema], default: [], select: false },
    // Kept without tokens, for the offer card (which marketplaces will be connected).
    summary: { type: [{ country: String, region: String, primary: Boolean, ads: Boolean, _id: false }], default: [] },
    copiedAt: { type: Date, default: Date.now },
    acceptedAt: { type: Date, default: null },
    connected: { type: [String], default: [] },
    skipped: { type: [{ country: String, reason: String, _id: false }], default: [] },
}, { timestamps: true });

movedConnectionSchema.index({ userId: 1 }, { unique: true });

module.exports = mongoose.models.MovedConnection || mongoose.model('MovedConnection', movedConnectionSchema);
