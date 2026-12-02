const express = require("express");
const router = express.Router();
const auth = require("../middlewares/Auth/auth.js");
const { getLocation } = require("../middlewares/Auth/getLocation.js");
const { validateSaveCogs, validateBulkSaveCogs, validateAsinParam, validateUploadRows } = require("../middlewares/validator/cogsValidate.js");
const {
  getCogs,
  saveCogs,
  bulkSaveCogs,
  deleteCogs,
  deleteAllCogs,
  getCostProducts,
  bulkUploadCogs,
} = require("../controllers/finance/CogsController.js");

// Every route works on ONE marketplace: the one named by X-Marketplace (validated against the
// seller's own marketplaces by getLocation), else the session's. Costs are per marketplace.

// Products to price (with their costs): ?scope=all for every marketplace the seller owns
router.get("/products", auth, getLocation, getCostProducts);

// Get COGS data for the marketplace
router.get("/", auth, getLocation, getCogs);

// Save or update COGS for a specific ASIN
router.post("/", auth, getLocation, validateSaveCogs, saveCogs);

// Bulk update COGS for multiple ASINs of one marketplace
router.post("/bulk", auth, getLocation, validateBulkSaveCogs, bulkSaveCogs);

// Rows read from the filled-in Excel/CSV template (several marketplaces at once)
router.post("/bulk-upload", auth, validateUploadRows, bulkUploadCogs);

// Delete COGS for a specific ASIN
router.delete("/:asin", auth, getLocation, validateAsinParam, deleteCogs);

// Delete all COGS data of the marketplace
router.delete("/", auth, getLocation, deleteAllCogs);

module.exports = router;
