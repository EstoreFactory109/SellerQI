/**
 * One definition of "products" — mirror of server/shared/productCounts.js (keep the two in step).
 *
 *   listings = every row of a marketplace's product list (one per SKU)
 *   products = distinct ASINs (trimmed, upper-cased); a product can have several listings
 */
const norm = (v) => String(v ?? '').trim();
export const normalizeAsin = (asin) => norm(asin).toUpperCase();
const statusKey = (status) => norm(status).toLowerCase();

export function summarizeProducts(products) {
  const rows = Array.isArray(products) ? products : [];
  const all = new Set();
  const active = new Set();
  const sellable = new Set();
  const byStatus = { active: 0, inactive: 0, incomplete: 0, other: 0 };
  let sellableListings = 0;
  let zeroStockListings = 0;
  for (const p of rows) {
    const asin = normalizeAsin(p?.asin);
    const status = statusKey(p?.status);
    if (asin) all.add(asin);
    if (status === 'active') {
      byStatus.active += 1;
      if (Number(p?.quantity ?? 0) > 0) { sellableListings += 1; if (asin) sellable.add(asin); } else zeroStockListings += 1;
      if (asin) active.add(asin);
    } else if (status === 'inactive') byStatus.inactive += 1;
    else if (status === 'incomplete') byStatus.incomplete += 1;
    else byStatus.other += 1;
  }
  return { listings: rows.length, products: all.size, activeProducts: active.size, sellableProducts: sellable.size, byStatus, sellableListings, zeroStockListings };
}

/** "9 products · 10 listings" — the listing count only when it is a different number. */
export function formatProductsAndListings(products, listings) {
  const p = Number(products) || 0;
  const l = Number(listings) || 0;
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  return l > p ? `${plural(p, 'product', 'products')} · ${plural(l, 'listing', 'listings')}` : plural(p, 'product', 'products');
}

export const PRODUCTS_VS_LISTINGS_EXPLANATION =
  'A product is one item (one ASIN). The same product can be listed more than once under different SKUs, so you can have more listings than products. Costs, sales and issues are tracked per product.';
