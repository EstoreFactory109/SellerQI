const CogsService = require("../../Services/Finance/CogsService");
const { listCostProducts, applyCostRows } = require("../../Services/Finance/CogsProductsService");
const logger = require("../../utils/Logger");
const { clearAnalyseCache } = require("../../middlewares/redisCache");

const errorInfoOf = (error) => ({
  message: error.message || String(error),
  name: error.name || 'Error',
  code: error.code,
});

/** The marketplace the request is for (getLocation: X-Marketplace header, else the session's). */
const marketplaceOf = (req) => ({ country: req.country, region: req.region });

/**
 * Costs change profit figures that are cached per page (profitability, the All-marketplaces
 * Dashboard...): drop this marketplace's caches so the next read is computed with the new costs.
 * Best effort — a cache problem must never fail a save.
 */
const bust = async (userId, country, region) => {
  try { await clearAnalyseCache(userId, country, region); } catch (_) { /* fail open */ }
};

const noMarketplace = (res) => res.status(400).json({ success: false, message: "No marketplace selected" });

/**
 * Get the costs of ONE marketplace: the one the request names (X-Marketplace), else the session's.
 */
const getCogs = async (req, res) => {
  try {
    const { country, region } = marketplaceOf(req);
    if (!country) return noMarketplace(res);
    const result = await CogsService.getCogsForMarketplace(req.userId, country, region);
    return res.status(200).json(result);
  } catch (error) {
    const errorInfo = errorInfoOf(error);
    logger.error("Error in getCogs controller:", JSON.stringify(errorInfo, null, 2));
    return res.status(500).json({
      success: false,
      message: "Failed to fetch COGS data",
      error: errorInfo.message,
    });
  }
};

/**
 * Save or update COGS for a specific ASIN in the request's marketplace
 */
const saveCogs = async (req, res) => {
  try {
    const { asin, sku, cogs } = req.body;

    if (!asin) {
      return res.status(400).json({ success: false, message: "ASIN is required" });
    }
    if (cogs === undefined || cogs === null || isNaN(parseFloat(cogs))) {
      return res.status(400).json({ success: false, message: "Valid COGS value is required" });
    }
    const { country, region } = marketplaceOf(req);
    if (!country) return noMarketplace(res);

    const result = await CogsService.upsertCogs(req.userId, { country, region }, asin, sku, parseFloat(cogs));
    await bust(req.userId, country, region);
    return res.status(200).json(result);
  } catch (error) {
    const errorInfo = errorInfoOf(error);
    if (error.code === 11000) {
      errorInfo.message = "Duplicate COGS entry detected. Retrying with update...";
    }
    logger.error("Error in saveCogs controller:", JSON.stringify(errorInfo, null, 2));
    return res.status(500).json({
      success: false,
      message: "Failed to save COGS data",
      error: errorInfo.message,
    });
  }
};

/**
 * Bulk update COGS for multiple ASINs in the request's marketplace
 */
const bulkSaveCogs = async (req, res) => {
  try {
    const { cogsValues } = req.body;

    if (!cogsValues || typeof cogsValues !== "object") {
      return res.status(400).json({ success: false, message: "COGS values object is required" });
    }
    const { country, region } = marketplaceOf(req);
    if (!country) return noMarketplace(res);

    const parsedCogsValues = {};
    for (const [asin, cogs] of Object.entries(cogsValues)) {
      const parsedCogs = parseFloat(cogs);
      if (!isNaN(parsedCogs) && parsedCogs >= 0) {
        parsedCogsValues[asin] = parsedCogs;
      }
    }

    const result = await CogsService.bulkUpdateCogs(req.userId, { country, region }, parsedCogsValues);
    await bust(req.userId, country, region);
    return res.status(200).json(result);
  } catch (error) {
    const errorInfo = errorInfoOf(error);
    logger.error("Error in bulkSaveCogs controller:", JSON.stringify(errorInfo, null, 2));
    return res.status(500).json({
      success: false,
      message: "Failed to bulk save COGS data",
      error: errorInfo.message,
    });
  }
};

/**
 * Delete COGS for a specific ASIN in the request's marketplace
 */
const deleteCogs = async (req, res) => {
  try {
    const { asin } = req.params;
    if (!asin) {
      return res.status(400).json({ success: false, message: "ASIN is required" });
    }
    const { country, region } = marketplaceOf(req);
    if (!country) return noMarketplace(res);

    const result = await CogsService.deleteCogs(req.userId, { country, region }, asin);
    await bust(req.userId, country, region);
    return res.status(200).json(result);
  } catch (error) {
    const errorInfo = errorInfoOf(error);
    logger.error("Error in deleteCogs controller:", JSON.stringify(errorInfo, null, 2));
    return res.status(500).json({
      success: false,
      message: "Failed to delete COGS data",
      error: errorInfo.message,
    });
  }
};

/**
 * Delete all COGS data for the request's marketplace
 */
const deleteAllCogs = async (req, res) => {
  try {
    const { country, region } = marketplaceOf(req);
    if (!country) return noMarketplace(res);
    const result = await CogsService.deleteAllCogs(req.userId, { country, region });
    await bust(req.userId, country, region);
    return res.status(200).json(result);
  } catch (error) {
    const errorInfo = errorInfoOf(error);
    logger.error("Error in deleteAllCogs controller:", JSON.stringify(errorInfo, null, 2));
    return res.status(500).json({
      success: false,
      message: "Failed to delete all COGS data",
      error: errorInfo.message,
    });
  }
};

/**
 * GET /api/cogs/products — the products to price, with their costs.
 *   ?scope=all  every marketplace the seller owns (one entry each, empty ones left out)
 *   otherwise   the request's marketplace only
 */
const getCostProducts = async (req, res) => {
  try {
    const all = req.query.scope === 'all';
    const { country, region } = marketplaceOf(req);
    if (!all && !country) return noMarketplace(res);
    const data = await listCostProducts(req.userId, { all, country, region });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    const errorInfo = errorInfoOf(error);
    logger.error("Error in getCostProducts controller:", JSON.stringify(errorInfo, null, 2));
    return res.status(500).json({ success: false, message: "Failed to load products", error: errorInfo.message });
  }
};

/**
 * POST /api/cogs/bulk-upload — rows read from the filled-in template by the browser:
 *   { rows: [{ row, marketplace: 'US:NA', asin, cost }] }
 * The spreadsheet itself never reaches the server (it is read in the browser), so there is no file
 * to store or delete. Every row is validated here against the seller's own marketplaces/products.
 */
const bulkUploadCogs = async (req, res) => {
  try {
    const { changedMarketplaces = [], ...result } = await applyCostRows(req.userId, req.body?.rows);
    for (const m of changedMarketplaces) await bust(req.userId, m.country, m.region);
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) logger.error("Error in bulkUploadCogs controller:", JSON.stringify(errorInfoOf(error), null, 2));
    return res.status(status).json({
      success: false,
      message: status === 400 ? error.message : "Failed to update costs",
    });
  }
};

module.exports = {
  getCogs,
  saveCogs,
  bulkSaveCogs,
  deleteCogs,
  deleteAllCogs,
  getCostProducts,
  bulkUploadCogs,
};
