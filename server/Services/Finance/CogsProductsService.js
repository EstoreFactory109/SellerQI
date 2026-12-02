const Seller = require('../../models/user-auth/sellerCentralModel');
const NumberOfProductReviews = require('../../models/seller-performance/NumberOfProductReviewsModel');
const CogsService = require('./CogsService');
const { listOwnedMarketplaces } = require('../../utils/marketplaceAccess');
const { getCurrencyCode } = require('../../utils/marketplaceCurrency');
const logger = require('../../utils/Logger');

/**
 * The products a seller sets costs (COGS) for, per marketplace, and the bulk write behind the
 * template upload.
 *
 * Costs are per product (ASIN): a product with several SKUs is ONE row here, listing its SKUs.
 * "Required" costs are those of ACTIVE products; inactive / incomplete ones are shown as optional.
 */

const CACHE_TTL_MS = 30 * 1000;
const productCache = new Map(); // `${userId}` -> { at, accounts }
const MAX_UPLOAD_ROWS = 1000;
const MAX_PARALLEL = 3;

const invalidateProductsCache = (userId) => { if (userId) productCache.delete(String(userId)); };

const ymKey = (country, region) => `${String(country).toUpperCase()}:${String(region).toUpperCase()}`;
const isActive = (status) => String(status || '').toLowerCase() === 'active';

/** The seller's accounts with only the product fields this feature needs (the document is huge). */
const loadAccounts = async (userId) => {
  const key = String(userId);
  const hit = productCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.accounts;
  const seller = await Seller.findOne({ User: userId })
    .select('sellerAccount.country sellerAccount.region sellerAccount.products.asin sellerAccount.products.sku sellerAccount.products.itemName sellerAccount.products.status sellerAccount.products.mainImage')
    .lean();
  const accounts = new Map();
  for (const acc of seller?.sellerAccount || []) {
    if (!acc?.country || !acc?.region) continue;
    const id = ymKey(acc.country, acc.region);
    if (!accounts.has(id)) accounts.set(id, { country: String(acc.country).toUpperCase(), region: String(acc.region).toUpperCase(), products: acc.products || [] });
  }
  productCache.set(key, { at: Date.now(), accounts });
  return accounts;
};

/** One row per ASIN: SKUs gathered, Active beats the other statuses, first title / image found. */
const groupByAsin = (products) => {
  const byAsin = new Map();
  for (const p of products || []) {
    const asin = String(p?.asin || '').trim();
    if (!asin) continue;
    const key = asin.toUpperCase();
    let row = byAsin.get(key);
    if (!row) {
      row = { asin, skus: [], title: '', image: null, status: p.status || '' };
      byAsin.set(key, row);
    }
    if (p.sku && !row.skus.includes(p.sku)) row.skus.push(p.sku);
    if (!row.title && p.itemName) row.title = p.itemName;
    if (!row.image && p.mainImage) row.image = p.mainImage;
    if (isActive(p.status)) row.status = 'Active';
    else if (!row.status) row.status = p.status || '';
  }
  return byAsin;
};

/** ASIN(upper) -> { title, image } from the product-page scrape, for products without a listing image. */
const loadScrapedPhotos = async (userId, country, region) => {
  const doc = await NumberOfProductReviews.findOne({ User: userId, country, region })
    .sort({ createdAt: -1 })
    .select('Products.asin Products.product_title Products.product_photos')
    .lean();
  const map = new Map();
  for (const p of doc?.Products || []) {
    if (p?.asin) map.set(String(p.asin).toUpperCase(), { title: p.product_title || '', image: p.product_photos?.[0] || null });
  }
  return map;
};

const mapLimited = async (items, limit, fn) => {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};

/**
 * A cost typed in a sheet: 4.5, "4.50", "$4.50", "1,234.50" and the European "4,50" all work.
 * Anything else is NaN (never guessed).
 */
const parseCost = (raw) => {
  if (typeof raw === 'number') return raw;
  let t = String(raw).trim().replace(/[\s$£€₹¥]/g, '').replace(/^[A-Za-z]{3}/, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, ''); // 1,234.50
  else if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.'); // 4,50
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
};

const buildMarketplace = async (userId, account) => {
  const grouped = groupByAsin(account.products);
  if (grouped.size === 0) return { country: account.country, region: account.region, currency: getCurrencyCode(account.country) || null, products: [], requiredCount: 0, costedCount: 0 };
  const [costs, photos] = await Promise.all([
    CogsService.getCogsForMarketplace(userId, account.country, account.region),
    loadScrapedPhotos(userId, account.country, account.region).catch(() => new Map()),
  ]);
  const values = costs?.data?.cogsValues || {};
  const products = [];
  for (const [key, row] of grouped) {
    const scraped = photos.get(key);
    const cost = Number(values[row.asin] ?? values[key] ?? 0);
    products.push({
      asin: row.asin,
      skus: row.skus,
      title: row.title || scraped?.title || row.asin,
      image: row.image || scraped?.image || null,
      status: row.status || 'Unknown',
      active: isActive(row.status),
      cogs: Number.isFinite(cost) && cost > 0 ? cost : null,
    });
  }
  products.sort((a, b) => Number(b.active) - Number(a.active) || a.title.localeCompare(b.title));
  const required = products.filter((p) => p.active);
  return {
    country: account.country,
    region: account.region,
    currency: getCurrencyCode(account.country) || null,
    products,
    requiredCount: required.length,
    costedCount: required.filter((p) => p.cogs != null).length,
  };
};

/**
 * @param {string} userId
 * @param {{ all?: boolean, country?: string, region?: string }} scope
 * @returns {Promise<{ marketplaces: object[] }>}
 */
const listCostProducts = async (userId, { all = false, country, region } = {}) => {
  const accounts = await loadAccounts(userId);
  let wanted;
  if (all) {
    const owned = await listOwnedMarketplaces(userId);
    wanted = owned.map((m) => accounts.get(ymKey(m.country, m.region))).filter(Boolean);
  } else {
    const one = accounts.get(ymKey(country, region));
    wanted = one ? [one] : [];
  }
  const marketplaces = await mapLimited(wanted, MAX_PARALLEL, (acc) => buildMarketplace(userId, acc));
  // A marketplace with no products has nothing to price: no tab for it.
  return { marketplaces: marketplaces.filter((m) => m.products.length > 0) };
};

/**
 * Bulk write from the template. Rows: [{ row?, marketplace: 'US:NA', asin, cost }].
 * A blank cost leaves the product as it is. Everything is checked here, whatever the client did:
 * the marketplace must be the user's own, the ASIN one of that marketplace's products, the cost a
 * number >= 0.
 * @returns {Promise<{ updated: number, unchanged: number, skipped: {row: any, reason: string}[], changedMarketplaces: {country: string, region: string}[] }>}
 */
const applyCostRows = async (userId, rows) => {
  if (!Array.isArray(rows)) throw Object.assign(new Error('rows must be a list'), { status: 400 });
  if (rows.length > MAX_UPLOAD_ROWS) throw Object.assign(new Error(`At most ${MAX_UPLOAD_ROWS} rows per request`), { status: 400 });

  const accounts = await loadAccounts(userId);
  const owned = new Set((await listOwnedMarketplaces(userId)).map((m) => ymKey(m.country, m.region)));
  const skipped = [];
  const perMarketplace = new Map(); // id -> { account, values: {asin: cost}, skus: {asin: sku} , asinIndex }
  let unchanged = 0;

  rows.forEach((r, idx) => {
    const rowRef = r?.row ?? idx + 1;
    const skip = (reason) => skipped.push({ row: rowRef, reason });
    const id = String(r?.marketplace || '').trim().toUpperCase();
    if (!/^[A-Z]{2}:(NA|EU|FE)$/.test(id)) return skip('Marketplace must look like US:NA');
    if (!owned.has(id) || !accounts.has(id)) return skip(`You do not have the ${id} marketplace`);
    const asin = String(r?.asin || '').trim();
    if (!asin) return skip('ASIN is missing');
    const raw = r?.cost;
    if (raw === null || raw === undefined || String(raw).trim() === '') { unchanged += 1; return undefined; } // blank = leave as is
    const cost = parseCost(raw);
    if (!Number.isFinite(cost)) return skip('Cost is not a number');
    if (cost < 0) return skip('Cost cannot be negative');
    let entry = perMarketplace.get(id);
    if (!entry) {
      const account = accounts.get(id);
      entry = { account, index: groupByAsin(account.products), values: {}, skus: {} };
      perMarketplace.set(id, entry);
    }
    const product = entry.index.get(asin.toUpperCase());
    if (!product) return skip(`ASIN ${asin} is not one of your ${id} products`);
    entry.values[product.asin] = Math.round(cost * 10000) / 10000;
    if (product.skus[0]) entry.skus[product.asin] = product.skus[0];
    return undefined;
  });

  let updated = 0;
  const changedMarketplaces = [];
  for (const entry of perMarketplace.values()) {
    const current = (await CogsService.getCogsForMarketplace(userId, entry.account.country, entry.account.region))?.data?.cogsValues || {};
    const changed = {};
    for (const [asin, cost] of Object.entries(entry.values)) {
      if (Number(current[asin]) === cost) unchanged += 1; else changed[asin] = cost;
    }
    if (Object.keys(changed).length === 0) continue;
    await CogsService.bulkUpdateCogs(userId, { country: entry.account.country, region: entry.account.region }, changed, entry.skus);
    updated += Object.keys(changed).length;
    changedMarketplaces.push({ country: entry.account.country, region: entry.account.region });
  }
  if (updated > 0) invalidateProductsCache(userId);
  logger.info(`[CogsUpload] user ${userId}: ${updated} updated, ${unchanged} unchanged, ${skipped.length} skipped`);
  return { updated, unchanged, skipped, changedMarketplaces };
};

module.exports = { listCostProducts, applyCostRows, invalidateProductsCache, groupByAsin, parseCost, MAX_UPLOAD_ROWS };
