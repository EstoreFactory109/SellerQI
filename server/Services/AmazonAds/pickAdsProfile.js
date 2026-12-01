/**
 * Which Amazon Ads profile belongs to a seller's marketplace.
 *
 * An Ads login can see MANY sellers' profiles (an agency login, or ESF staff connecting a
 * client: hundreds, dozens of them in the same country). The country alone says nothing about
 * whose profile it is; the profile's own accountInfo.id is the seller's Selling Partner ID, and
 * that is what ties it to this account. So a profile is only ever picked when BOTH match.
 *
 * Never fall back to "the first profile in that country": on a shared login that is another
 * seller's profile, and Ads actions (pause a keyword, add a negative keyword) would run on
 * their campaigns.
 */
const { fromAmazonCountryCode } = require('../Onboarding/marketplaces.js');

/** The Selling Partner ID an Ads profile belongs to (Amazon's accountInfo.id). */
const profileSellerId = (profile) => String(profile?.accountInfo?.id ?? profile?.sellerId ?? '').trim() || null;

/** SellerQI's country code for a profile (UK, not GB). */
const profileCountry = (profile) => fromAmazonCountryCode(profile?.countryCode);

/** Every profile that belongs to this seller, in any country. Empty when the ID is unknown. */
const ownedBySeller = (profiles, sellingPartnerId) => {
    const sellerId = String(sellingPartnerId || '').trim();
    if (!sellerId || !Array.isArray(profiles)) return [];
    return profiles.filter((p) => profileSellerId(p) === sellerId);
};

/**
 * The one profile for this seller in this marketplace, or null when there is none or it is
 * ambiguous (a seller and a vendor profile, say: a person picks). A seller-type profile wins
 * over a vendor one only when it is the single seller-type candidate.
 *
 * @param {object[]} profiles  Amazon's /v2/profiles (or our stored copy with sellerId)
 * @param {{ country: string, sellingPartnerId: string }} account
 */
const pickSellerProfile = (profiles, { country, sellingPartnerId }) => {
    const want = fromAmazonCountryCode(country);
    const mine = ownedBySeller(profiles, sellingPartnerId).filter((p) => profileCountry(p) === want);
    if (mine.length === 1) return mine[0];
    const sellerType = mine.filter((p) => String(p.accountInfo?.type ?? p.type ?? 'seller') === 'seller');
    return sellerType.length === 1 ? sellerType[0] : null;
};

module.exports = { pickSellerProfile, ownedBySeller, profileSellerId, profileCountry };
