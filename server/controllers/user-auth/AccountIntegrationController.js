const SellerCentralModel = require('../../models/user-auth/sellerCentralModel.js');
const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const logger = require('../../utils/Logger.js');
const { defaultReclaimsVat, invalidateReclaimsVat } = require('../../utils/taxReclaim.js');
const { clearAnalyseCache } = require('../../middlewares/redisCache.js');

/**
 * Get all seller accounts for the logged-in user directly from the database.
 * This intentionally bypasses any dashboard/cache layer so that the
 * Account Integrations page always sees the latest data.
 */
const getSellerAccountsForUser = asyncHandler(async (req, res) => {
  const userId = req.userId;

  if (!userId) {
    logger.error(new ApiError(400, 'User id is missing'));
    return res
      .status(400)
      .json(new ApiResponse(400, [], 'User id is missing'));
  }

  const sellerCentral = await SellerCentralModel.findOne({ User: userId });

  if (!sellerCentral) {
    logger.error(new ApiError(404, 'Seller central not found'));
    return res
      .status(404)
      .json(new ApiResponse(404, [], 'Seller central not found'));
  }

  const accounts = (sellerCentral.sellerAccount || [])
    .filter((acc) => acc && acc.country && acc.region)
    .map((acc) => ({
      _id: acc._id,
      brand: sellerCentral.brand || 'Amazon Seller',
      country: acc.country,
      region: acc.region,
      SpAPIrefreshTokenStatus:
        !!(acc.spiRefreshToken && acc.spiRefreshToken.trim() !== ''),
      AdsAPIrefreshTokenStatus:
        !!(acc.adsRefreshToken && acc.adsRefreshToken.trim() !== ''),
      // VAT/GST on Amazon's fees and ads: the seller's choice (null = not chosen) and the default.
      reclaimsVat: typeof acc.reclaimsVat === 'boolean' ? acc.reclaimsVat : null,
      defaultReclaimsVat: defaultReclaimsVat(acc.country),
    }));

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { accounts },
        'Seller accounts fetched from database successfully'
      )
    );
});

/**
 * PUT /app/token/tax-reclaim — { country, region, reclaimsVat: true | false | null }
 * Does the seller get back the VAT/GST Amazon charges on its fees and ads in this marketplace?
 * null goes back to the country default. Profit figures change, so this marketplace's cached pages
 * are dropped.
 */
const setTaxReclaim = asyncHandler(async (req, res) => {
  const userId = req.userId;
  const { country, region, reclaimsVat } = req.body || {};
  if (!country || !region || !(reclaimsVat === true || reclaimsVat === false || reclaimsVat === null)) {
    return res.status(400).json(new ApiResponse(400, null, 'country, region and reclaimsVat (true, false or null) are required'));
  }
  const update = reclaimsVat === null
    ? { $unset: { 'sellerAccount.$[acc].reclaimsVat': '' } }
    : { $set: { 'sellerAccount.$[acc].reclaimsVat': reclaimsVat } };
  const result = await SellerCentralModel.updateOne(
    { User: userId, sellerAccount: { $elemMatch: { country, region } } },
    update,
    { arrayFilters: [{ 'acc.country': country, 'acc.region': region }] }
  );
  if (!result.matchedCount) {
    return res.status(404).json(new ApiResponse(404, null, 'That marketplace is not on your account'));
  }
  invalidateReclaimsVat(String(userId), country, region);
  try { await clearAnalyseCache(String(userId), country, region); } catch (_) { /* cache only */ }
  logger.info(`[TaxReclaim] ${userId} ${country}:${region} reclaimsVat=${reclaimsVat}`);
  return res.status(200).json(new ApiResponse(200, {
    country, region, reclaimsVat, defaultReclaimsVat: defaultReclaimsVat(country),
  }, 'Saved'));
});

module.exports = {
  getSellerAccountsForUser,
  setTaxReclaim,
};

