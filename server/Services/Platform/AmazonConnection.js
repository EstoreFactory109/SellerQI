/**
 * A person's Amazon connection, read from SellerQI's own documents (the only copy): Seller.sellerAccount (one entry
 * per marketplace: SP-API and Ads refresh tokens, Ads profile id) and RegionGrant (the primary marketplace and the
 * Ads profiles' details). Only for the signed push to BidBison and Refunzo; never shown on a page.
 */
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const { MARKETPLACES } = require('../Onboarding/marketplaces.js');

const marketplaceIdOf = (country) => MARKETPLACES.find((m) => m.country === country)?.marketplaceId || null;

// The account entry's selling_partner_id defaults to a random uuid; connecting Seller Central overwrites it with
// Amazon's real Seller ID (Services/Onboarding/amazonGrants.js). A uuid (never set) is not a Seller ID.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const realSellerId = (v) => {
    const id = typeof v === 'string' ? v.trim() : '';
    return id && !UUID.test(id) ? id : null;
};

/** Every marketplace of the person's newest seller document, with its tokens. */
const listAccountsWithTokens = async (userId) => {
    const [seller, grants] = await Promise.all([
        Seller.findOne({ User: userId }).sort({ createdAt: -1 })
            .select('selling_partner_id sellerAccount.country sellerAccount.region sellerAccount.selling_partner_id sellerAccount.spiRefreshToken sellerAccount.spApiCredentials sellerAccount.adsRefreshToken sellerAccount.ProfileId')
            .lean(),
        RegionGrant.find({ User: userId }).select('+spiRefreshToken +adsRefreshToken').lean(),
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
            // The real Selling Partner id: on the grant, else on the account entry (older connections have no grant).
            sellingPartnerId: grant?.sellingPartnerId || realSellerId(a.selling_partner_id),
            spApiRefreshToken: a.spiRefreshToken || null,
            // Which SP-API credential set made the token (Services/Sp_API/config.js): BidBison refreshes it with that set.
            // bidbison = BidBison's own client (a moved customer's connection, copied from BidBison).
            spApiCredentials: a.spApiCredentials === 'new' || a.spApiCredentials === 'bidbison' ? a.spApiCredentials : 'old',
            adsRefreshToken: a.adsRefreshToken || null,
            adsProfileId: a.ProfileId || null,
            adsProfileName: profile?.name || null,
            adsCountryCode: profile?.countryCode || null,
            adsCurrencyCode: profile?.currencyCode || null,
            adsTimezone: profile?.timezone || null,
            adsAccountInfoId: profile?.sellerId || null,
            adsAccountType: profile?.type || null,
        };
    });
};

/**
 * The connection as BidBison and Refunzo take it: one entry per marketplace. Refresh tokens only travel in the signed
 * HTTPS call. Refunzo (`{ app: 'refunzo' }`) holds only SellerQI's two clients, so it is not sent a token made with
 * BidBison's own client (a moved customer's copied connection); it asks them to connect Seller Central itself.
 */
const amazonOf = (accounts, { app = 'bidbison' } = {}) => {
    const connected = accounts.filter((a) => a.spApiRefreshToken);
    const spUsable = app === 'refunzo' ? connected.filter((a) => a.spApiCredentials !== 'bidbison') : connected;
    return {
        spApi: spUsable.map((a) => ({
            country: a.country, region: a.region, marketplaceId: a.marketplaceId, isPrimary: a.isPrimary,
            sellingPartnerId: a.sellingPartnerId, refreshToken: a.spApiRefreshToken, credentials: a.spApiCredentials,
        })),
        ads: connected.filter((a) => a.adsRefreshToken && a.adsProfileId).map((a) => ({
            country: a.country, region: a.region, marketplaceId: a.marketplaceId, profileId: a.adsProfileId,
            countryCode: a.adsCountryCode ?? a.country, currencyCode: a.adsCurrencyCode, timezone: a.adsTimezone,
            accountInfoId: a.adsAccountInfoId, accountName: a.adsProfileName, accountType: a.adsAccountType, refreshToken: a.adsRefreshToken,
        })),
    };
};

module.exports = { listAccountsWithTokens, amazonOf };
