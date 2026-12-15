const { resendAmazonConnection } = require('../../Services/Platform/AmazonResync.js');
const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const { fetchAdsProfiles } = require('../../Services/AmazonAds/GenerateProfileId.js');
const authCache = require('../../utils/authCache.js');
const {generateAdsAccessToken}=require('../../Services/AmazonAds/GenerateToken.js');
const sellercentral=require('../../models/user-auth/sellerCentralModel.js');
const logger = require('../../utils/Logger.js');
const { pickSellerProfile, ownedBySeller, profileCountry } = require('../../Services/AmazonAds/pickAdsProfile.js');
const { fromAmazonCountryCode } = require('../../Services/Onboarding/marketplaces.js');

const NO_PROFILES = "No advertising profiles found for this Amazon account. Please ensure Amazon Advertising is set up for this marketplace, or reconnect using the account that manages your ads.";

/** An Ads access token: the cached one if still valid, else a fresh one. Throws ApiError. */
const adsAccessToken = async (refreshToken, { fresh = false } = {}) => {
    if (!fresh) {
        const cached = await authCache.getToken('ads', refreshToken);
        if (cached) return { token: cached, cached: true };
    }
    return { token: await generateAdsAccessToken(refreshToken), cached: false };
};

/**
 * GET /app/profile/getProfileId — the profiles the "choose your Ads profile" pages list.
 *   200 the profiles · 404 Amazon has none for this login · 503 Amazon failed for now (rate
 *   limit, slow, down: retry) · 409 the Ads connection must be redone (not 401: the client
 *   treats a 401 as an expired login) · 502 no access token.
 * A temporary Amazon failure must never read as "no profiles": the page shows that as final.
 */
const getProfileId=asyncHandler(async(req,res)=>{
    const region = req.region;
    const country = req.country;
    const userId= req.userId;

    const sellerCentral=await sellercentral.findOne({User:userId}).sort({createdAt: -1});
    if(!sellerCentral){
        return res.status(404).json(new ApiResponse(404,"","SellerCentral not found"));
    }

    const sellerAccount=sellerCentral.sellerAccount.find(account=>account.country===country && account.region===region);
    if(!sellerAccount){
        return res.status(404).json(new ApiResponse(404,"","Seller account not found for the specified region and country"));
    }

    const refreshToken=sellerAccount.adsRefreshToken;
    if(!refreshToken || refreshToken.trim() === '') {
        return res.status(400).json(new ApiResponse(400,"","Amazon Ads account is not connected. Please connect your Amazon Ads account first."));
    }

    let access;
    try {
        access = await adsAccessToken(refreshToken);
    } catch (error) {
        if (error?.code === 'invalid_grant' || error?.statusCode === 401) {
            return res.status(409).json(new ApiResponse(409,"","Your Amazon Ads connection has expired. Please reconnect Amazon Ads."));
        }
        logger.error(`[ProfileId] ${userId}: no Ads access token: ${error?.message}`);
        return res.status(502).json(new ApiResponse(502,"","Could not reach Amazon Ads right now. Please try again."));
    }
    if(!access?.token){
        return res.status(502).json(new ApiResponse(502,"","Could not reach Amazon Ads right now. Please try again."));
    }

    let result = await fetchAdsProfiles(access.token, region, { cacheFor: refreshToken });
    // A cached access token Amazon no longer accepts: drop it and try once with a fresh one.
    if (!result.ok && (result.status === 401 || result.status === 403) && access.cached) {
        await authCache.invalidateToken('ads', refreshToken);
        try {
            access = await adsAccessToken(refreshToken, { fresh: true });
            result = await fetchAdsProfiles(access.token, region, { cacheFor: refreshToken });
        } catch (_) { /* reported below as it stands */ }
    }

    if (!result.ok) {
        if (result.status === 401 || result.status === 403) {
            return res.status(409).json(new ApiResponse(409,"","Amazon Ads did not accept this connection. Please reconnect Amazon Ads."));
        }
        logger.warn(`[ProfileId] ${userId} ${country}-${region}: Amazon Ads profiles unavailable (${result.status ?? 'network'})`);
        return res.status(503).json(new ApiResponse(503,"","Amazon is slow to respond. Please try again."));
    }

    const profileId = result.profiles;
    if (profileId.length === 0) {
        return res.status(404).json(new ApiResponse(404,"",NO_PROFILES));
    }

    // An Ads login (an agency's, or ESF staff connecting a client) can see other sellers'
    // profiles. When some belong to THIS seller (their Selling Partner ID), offer only those,
    // marking the ones in this marketplace; otherwise leave the list as Amazon sent it.
    const own = ownedBySeller(profileId, sellerAccount.selling_partner_id);
    const here = fromAmazonCountryCode(country);
    const list = (own.length > 0 ? own : profileId).map((p) => ({
        ...p,
        matchesSeller: own.length > 0 && profileCountry(p) === here,
    }));
    list.sort((a, b) => Number(b.matchesSeller) - Number(a.matchesSeller));

    // Exactly one of the seller's own profiles in this marketplace, and none saved yet: save it,
    // so Ads data flows even if the setup page is left before a profile is chosen. Never replaces
    // a profile that is already set.
    let autoSelected = null;
    const pick = !sellerAccount.ProfileId ? pickSellerProfile(profileId, { country, sellingPartnerId: sellerAccount.selling_partner_id }) : null;
    if (pick) {
        const saved = await sellercentral.updateOne(
            { _id: sellerCentral._id },
            { $set: { 'sellerAccount.$[acc].ProfileId': String(pick.profileId), 'sellerAccount.$[acc].countryCode': pick.currencyCode } },
            { arrayFilters: [{ 'acc.country': country, 'acc.region': region, $or: [{ 'acc.ProfileId': null }, { 'acc.ProfileId': '' }] }] }
        );
        if (saved.modifiedCount) {
            autoSelected = { profileId: String(pick.profileId), currencyCode: pick.currencyCode };
            logger.info(`[ProfileId] ${userId} ${country}-${region}: profile ${pick.profileId} matched this seller and was saved automatically`);
        }
    }

    const body = new ApiResponse(200, list, 'Profile ID fetched successfully');
    return res.status(200).json(autoSelected ? { ...body, autoSelected } : body);
});

const saveProfileId=asyncHandler(async(req,res)=>{
    const {profileId,currencyCode}=req.body;
    if(!profileId || !currencyCode){
        return res.status(400).json(new ApiResponse(400,"","Profile ID and currency code are required"));
    }
    const country = req.country;
    const region = req.region;
    const userId= req.userId;
    const sellerCentral=await sellercentral.findOne({User:userId}).sort({createdAt: -1});
    if(!sellerCentral){
        return res.status(404).json(new ApiResponse(404,"","SellerCentral not found"));
    }
    const sellerAccount=sellerCentral.sellerAccount.find(account=>account.country===country && account.region===region);
    if(!sellerAccount){
        return res.status(404).json(new ApiResponse(404,"","Seller account not found for the specified region and country"));
    }
    sellerAccount.ProfileId=profileId;
    sellerAccount.countryCode=currencyCode;
    await sellerCentral.save();
    await resendAmazonConnection(userId);
    return res.status(200).json(new ApiResponse(200,profileId,'Profile ID saved successfully'));
});

module.exports={getProfileId,saveProfileId};