/**
 * One definition of "products" for the whole app — mirrored on the client (client/src/utils/productCounts.js).
 *
 *   listings  = every row of a marketplace's product list (one per SKU)
 *   products  = distinct ASINs (trimmed, upper-cased). A product can have several listings. A row with
 *               no ASIN is a listing but cannot be a product.
 *
 * Status is matched case-insensitively. "Sellable" = Active with stock (quantity > 0); an Active
 * listing with no stock is "zero stock". The listing breakdown always adds up to `listings`
 * (statuses nobody expected are counted as `other`).
 *
 * A product is "active" when ANY of its listings is Active — so active/sellable PRODUCT counts and the
 * "products with issues" count (also per ASIN) share one unit.
 */

const norm = (v) => String(v ?? '').trim();
const asinKey = (asin) => norm(asin).toUpperCase();
const statusKey = (status) => norm(status).toLowerCase();

/** Upper-cased, trimmed ASIN used to compare products everywhere ('' when there is none). */
const normalizeAsin = asinKey;

function summarizeProducts(products) {
  const rows = Array.isArray(products) ? products : [];
  const all = new Set();
  const active = new Set();
  const sellable = new Set();
  const byStatus = { active: 0, inactive: 0, incomplete: 0, other: 0 };
  let sellableListings = 0;
  let zeroStockListings = 0;

  for (const p of rows) {
    const asin = asinKey(p?.asin);
    const status = statusKey(p?.status);
    if (asin) all.add(asin);
    if (status === 'active') {
      byStatus.active += 1;
      const hasStock = Number(p?.quantity ?? 0) > 0;
      if (hasStock) { sellableListings += 1; if (asin) sellable.add(asin); } else { zeroStockListings += 1; }
      if (asin) active.add(asin);
    } else if (status === 'inactive') byStatus.inactive += 1;
    else if (status === 'incomplete') byStatus.incomplete += 1;
    else byStatus.other += 1;
  }

  return {
    listings: rows.length,
    products: all.size,
    activeProducts: active.size,
    sellableProducts: sellable.size,
    byStatus,
    sellableListings,
    zeroStockListings,
  };
}

/** Distinct, normalised ASINs of the ACTIVE listings (the product list behind "active products"). */
function activeAsinSet(products) {
  const out = new Set();
  for (const p of Array.isArray(products) ? products : []) {
    if (statusKey(p?.status) === 'active' && asinKey(p?.asin)) out.add(asinKey(p.asin));
  }
  return out;
}

module.exports = { summarizeProducts, activeAsinSet, normalizeAsin };
