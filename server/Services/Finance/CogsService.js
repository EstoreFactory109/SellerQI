const Cogs = require("../../models/finance/CogsModel");
const logger = require("../../utils/Logger");
const { getCurrencyCode } = require("../../utils/marketplaceCurrency");

/**
 * COGS Service - Handles all COGS-related database operations
 */
class CogsService {
  /**
   * Get COGS data for a user and marketplace.
   *
   * Accepts EITHER key that identifies a marketplace in this codebase, because
   * the write and read paths historically disagree:
   *   - CogsController saves keyed on `sellerAccount.countryCode`, which
   *     actually holds a CURRENCY code ('AUD', 'INR', 'GBP', 'USD') despite
   *     the field name.
   *   - Analyse.js and QMateService read with the real marketplace COUNTRY
   *     code ('AU', 'IN', 'UK', 'US').
   * Matching only one of them silently returned {} for every calculation-side
   * caller, which zeroed out every COGS-derived recoverable amount
   * (unfulfillable + stranded inventory). Matching both is unambiguous by
   * construction: country codes are 2 chars and currency codes are 3, so the
   * two key spaces can never collide.
   *
   * @param {string} userId - User ID
   * @param {string} marketplaceKey - Marketplace country code ('US', 'AU') or
   *   the currency-style code stored as `countryCode` ('USD', 'AUD')
   * @returns {Object} - COGS data with entries as an object keyed by ASIN
   */
  static async getCogs(userId, marketplaceKey) {
    try {
      const cogsData = marketplaceKey
        ? await Cogs.findOne({
            userId,
            $or: [{ country: marketplaceKey }, { countryCode: marketplaceKey }],
          })
        : null;

      if (!cogsData) {
        return {
          success: true,
          data: {
            cogsValues: {},
            country: null,
            region: null,
          },
        };
      }

      // Convert cogsEntries array to object keyed by ASIN for frontend compatibility
      const cogsValues = {};
      if (cogsData.cogsEntries && Array.isArray(cogsData.cogsEntries)) {
        cogsData.cogsEntries.forEach((entry) => {
          if (entry && entry.asin) {
            cogsValues[entry.asin] = entry.cogs;
          }
        });
      }

      return {
        success: true,
        data: {
          cogsValues,
          country: cogsData.country,
          countryCode: cogsData.countryCode,
          region: cogsData.region,
        },
      };
    } catch (error) {
      logger.error(`Error fetching COGS for user ${userId}:`, JSON.stringify({
        message: error.message || String(error),
        name: error.name,
        code: error.code,
      }));
      throw error;
    }
  }

  // ───────────────────────── per-marketplace access ─────────────────────────
  // A COGS document belongs to ONE marketplace: { userId, country, region }. Documents written
  // before that (keyed by the currency-style `countryCode`, always for the first marketplace) are
  // adopted by the marketplace they belong to the first time that marketplace reads or writes.

  /** Entries -> { asin: cogs }. */
  static toValues(doc) {
    const values = {};
    (doc?.cogsEntries || []).forEach((entry) => {
      if (entry && entry.asin) values[entry.asin] = entry.cogs;
    });
    return values;
  }

  static shape(doc, message) {
    return {
      success: true,
      data: {
        cogsValues: CogsService.toValues(doc),
        country: doc.country,
        countryCode: doc.countryCode,
        region: doc.region,
      },
      ...(message ? { message } : {}),
    };
  }

  /**
   * The user's COGS document for one marketplace, or null.
   * Exact { country, region } first; else a legacy document (no country/region of its own, or the
   * same ones) keyed by this marketplace's country or currency code — never one that names another
   * marketplace, so two euro marketplaces cannot take each other's costs.
   */
  static async findForMarketplace(userId, country, region) {
    if (!country) return null;
    const exact = await Cogs.findOne({ userId, country, region: region || null });
    if (exact) return exact;
    const currency = getCurrencyCode(country);
    const keys = [country, ...(currency && currency !== country ? [currency] : [])];
    return Cogs.findOne({
      userId,
      countryCode: { $in: keys },
      $and: [
        { $or: [{ country: null }, { country: { $exists: false } }, { country }] },
        { $or: [{ region: null }, { region: { $exists: false } }, { region: region || null }] },
      ],
    });
  }

  /** Like findForMarketplace, but creates (unsaved) when there is none, and stamps the identity. */
  static async loadForWrite(userId, country, region) {
    let doc = await CogsService.findForMarketplace(userId, country, region);
    if (!doc) {
      doc = new Cogs({ userId, country, countryCode: country, region: region || null, cogsEntries: [] });
    } else {
      doc.country = country;
      doc.region = region || null;
      doc.countryCode = country;
    }
    return doc;
  }

  /** Costs of one marketplace: { success, data: { cogsValues, ... } } (empty when none). */
  static async getCogsForMarketplace(userId, country, region) {
    const doc = await CogsService.findForMarketplace(userId, country, region);
    if (!doc) return { success: true, data: { cogsValues: {}, country: null, region: null } };
    return CogsService.shape(doc);
  }

  /** Save with one retry when two requests created the same marketplace document at once. */
  static async saveWithRetry(userId, country, region, apply) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const doc = await CogsService.loadForWrite(userId, country, region);
      apply(doc);
      try {
        await doc.save();
        return doc;
      } catch (error) {
        if (error.code === 11000 && attempt === 1) continue; // the other request won: merge into its document
        throw error;
      }
    }
    return null;
  }

  static setEntry(doc, asin, cogs, sku) {
    const entry = doc.cogsEntries.find((e) => e.asin === asin);
    if (entry) {
      entry.cogs = cogs;
      entry.updatedAt = new Date();
      if (sku) entry.sku = sku;
    } else {
      doc.cogsEntries.push({ asin, sku: sku || null, cogs, updatedAt: new Date() });
    }
  }

  /** Create or update one ASIN's cost in a marketplace. */
  static async upsertCogs(userId, { country, region }, asin, sku, cogs) {
    try {
      const doc = await CogsService.saveWithRetry(userId, country, region, (d) => CogsService.setEntry(d, asin, cogs, sku));
      return CogsService.shape(doc, "COGS saved successfully");
    } catch (error) {
      logger.error(`Error upserting COGS for user ${userId}, ASIN ${asin}:`, JSON.stringify({ message: error.message || String(error), name: error.name, code: error.code }));
      throw error;
    }
  }

  /** Update many ASINs' costs in a marketplace: { asin: cogs }. Negative / non-numeric values are ignored. */
  static async bulkUpdateCogs(userId, { country, region }, cogsValues, skus = {}) {
    try {
      const clean = Object.entries(cogsValues || {}).filter(([, v]) => Number.isFinite(Number(v)) && Number(v) >= 0);
      const doc = await CogsService.saveWithRetry(userId, country, region, (d) => {
        clean.forEach(([asin, v]) => CogsService.setEntry(d, asin, Number(v), skus?.[asin]));
      });
      return CogsService.shape(doc, "COGS bulk updated successfully");
    } catch (error) {
      logger.error(`Error bulk updating COGS for user ${userId}:`, JSON.stringify({ message: error.message || String(error), name: error.name, code: error.code }));
      throw error;
    }
  }

  /** Remove one ASIN's cost in a marketplace. */
  static async deleteCogs(userId, { country, region }, asin) {
    try {
      const doc = await CogsService.findForMarketplace(userId, country, region);
      if (!doc) return { success: true, message: "No COGS data found" };
      doc.cogsEntries = doc.cogsEntries.filter((entry) => entry.asin !== asin);
      await doc.save();
      return CogsService.shape(doc, "COGS deleted successfully");
    } catch (error) {
      logger.error(`Error deleting COGS for user ${userId}, ASIN ${asin}:`, JSON.stringify({ message: error.message || String(error), name: error.name, code: error.code }));
      throw error;
    }
  }

  /** Remove every cost of one marketplace. */
  static async deleteAllCogs(userId, { country, region }) {
    try {
      const doc = await CogsService.findForMarketplace(userId, country, region);
      if (doc) await Cogs.deleteOne({ _id: doc._id });
      return { success: true, message: "All COGS data deleted successfully" };
    } catch (error) {
      logger.error(`Error deleting all COGS for user ${userId}:`, JSON.stringify({ message: error.message || String(error), name: error.name, code: error.code }));
      throw error;
    }
  }
}

module.exports = CogsService;
