// A person's Amazon connection, read from SellerQI's own documents (the only copy): Seller.sellerAccount (one entry per
// marketplace: SP-API and Ads refresh tokens, Ads profile id) and RegionGrant (the primary marketplace and the Ads profiles'
// details). The rows have the shape the BidBison and Refunzo payloads were built on.
const User = require('../../models/user-auth/userModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const { MARKETPLACES } = require('../../Services/Onboarding/marketplaces.js');
const marketplaceIdOf = (country) => MARKETPLACES.find((m) => m.country === country)?.marketplaceId || null;
class AmazonConnectionRepository {
    constructor(models = { User, Seller, RegionGrant }) {
        this.models = models;
    }
    // Every marketplace of the person's newest seller document, with its tokens. Only for the signed push to an app.
    async listAccountsWithTokens(sfUserId) {
        const user = await this.models.User.findOne({ sfUserId }).select('_id').lean();
        if (!user)
            return [];
        const [seller, grants] = await Promise.all([
            this.models.Seller.findOne({ User: user._id }).sort({ createdAt: -1 })
                .select('selling_partner_id sellerAccount.country sellerAccount.region sellerAccount.selling_partner_id sellerAccount.spiRefreshToken sellerAccount.adsRefreshToken sellerAccount.ProfileId')
                .lean(),
            this.models.RegionGrant.find({ User: user._id }).select('+spiRefreshToken +adsRefreshToken').lean()
        ]);
        const grantOf = new Map(grants.map((g) => [g.region, g]));
        const primary = grants.find((g) => g.primaryCountry);
        return (seller?.sellerAccount || []).filter((a) => a.country && a.region).map((a) => {
            const grant = grantOf.get(a.region);
            const profile = a.ProfileId ? (grant?.adsProfiles || []).find((p) => String(p.profileId) === String(a.ProfileId)) : undefined;
            return {
                country: a.country,
                region: a.region,
                marketplaceId: marketplaceIdOf(a.country),
                isPrimary: Boolean(primary && primary.primaryCountry === a.country && primary.region === a.region),
                // The real Selling Partner id is on the grant; the account entry's own field defaults to a random uuid.
                sellingPartnerId: grant?.sellingPartnerId || null,
                spApiRefreshToken: a.spiRefreshToken || null,
                adsRefreshToken: a.adsRefreshToken || null,
                adsProfileId: a.ProfileId || null,
                adsProfileName: profile?.name || null,
                adsCountryCode: profile?.countryCode || null,
                adsCurrencyCode: profile?.currencyCode || null,
                adsTimezone: profile?.timezone || null,
                adsAccountInfoId: profile?.sellerId || null,
                adsAccountType: profile?.type || null
            };
        });
    }
}

module.exports = { AmazonConnectionRepository };
