/**
 * Saves an Amazon approval (the refresh token) on the seller's marketplace, for the single-marketplace "connect
 * accounts" screen and the agency client flow. The multi-marketplace checklist saves its own through
 * multiMarketplaceOnboarding.js. Called by the backend's /auth/callback (controllers/user-auth/AmazonConnectController.js).
 */
const mongoose = require('mongoose');
const User = require('../../models/user-auth/userModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const { generateRefreshToken, generateAdsRefreshToken } = require('../Sp_API/GenerateTokens.js');
const { clearRevocation } = require('../BackgroundJobs/accountCredentials.js');
const { ApiError } = require('../../utils/ApiError.js');

/** The seller account (one marketplace) a grant is saved on, inside the seller's latest Seller record. */
const marketplaceAccount = async ({ userId, country, region }) => {
    const sellerCentral = await Seller.findOne({ User: userId }).sort({ createdAt: -1 });
    if (!sellerCentral) throw new ApiError(404, 'SellerCentral not found');
    const account = sellerCentral.sellerAccount.find((a) => a.country === country && a.region === region);
    if (!account) throw new ApiError(404, 'Seller account not found for the specified region and country');
    return { sellerCentral, account };
};

const refreshTokenOf = (tokenData, what) => {
    if (!tokenData || !tokenData.refreshToken) throw new ApiError(502, `Amazon did not return a ${what} refresh token`);
    return tokenData.refreshToken;
};

/** Seller Central (SP-API) approval. */
const saveSpApiGrant = async ({ userId, country, region, authCode, sellingPartnerId }) => {
    if (!country || !region) throw new ApiError(400, 'Region and country are missing');
    if (!authCode || !sellingPartnerId) throw new ApiError(400, 'Authorization code and selling partner id are missing');
    const tokens = await generateRefreshToken(authCode, region);
    const refreshToken = refreshTokenOf(tokens, 'Seller Central');
    const { sellerCentral, account } = await marketplaceAccount({ userId, country, region });
    account.spiRefreshToken = refreshToken;
    // The credential set that made the token: a reconnect moves this marketplace to the set for new connections.
    account.spApiCredentials = tokens.credentialSet;
    account.selling_partner_id = sellingPartnerId;
    // A new grant supersedes any recorded revocation of the old one.
    clearRevocation(account, 'sp');
    await sellerCentral.save();
};

/** Amazon Ads approval. */
const saveAdsGrant = async ({ userId, country, region, authCode }) => {
    if (!country || !region) throw new ApiError(400, 'Region and country are missing');
    if (!authCode) throw new ApiError(400, 'Authorization code is missing');
    const refreshToken = refreshTokenOf(await generateAdsRefreshToken(authCode, region), 'Amazon Ads');
    const { sellerCentral, account } = await marketplaceAccount({ userId, country, region });
    account.adsRefreshToken = refreshToken;
    clearRevocation(account, 'ads');
    await sellerCentral.save();
};

/** The agency's client, or an error when the account is not an agency or the client is not one of its own. */
const agencyClient = async ({ adminId, clientId }) => {
    if (!mongoose.isValidObjectId(clientId)) throw new ApiError(400, 'clientId is not valid');
    const owner = await User.findById(adminId).select('packageType').lean();
    if (!owner || owner.packageType !== 'AGENCY') throw new ApiError(403, 'Only agency accounts can use this endpoint');
    const client = await User.findOne({ _id: clientId, $or: [{ agencyId: adminId }, { adminId }] }).select('_id').lean();
    if (!client) throw new ApiError(404, 'Client not found or does not belong to your agency');
    return client;
};

module.exports = { saveSpApiGrant, saveAdsGrant, agencyClient };
