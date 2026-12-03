/**
 * How many products have a per-unit cost (COGS) entered — one definition for the Dashboard and the
 * Profitability page: the products that SOLD in the selected period (the rows of the finance
 * dashboard's ASIN-wise list that show units or sales; its expense-only rows are products that only had ad
 * spend and did not sell), each product counted once. Costs are stored per ASIN, so one cost
 * covers every listing of that ASIN; listings that did not sell do not affect the period's profit.
 *
 * @param {Array<{asin?: string}>} asinWiseRows  finance dashboard ASIN-wise rows for the period
 * @param {Record<string, number|string>} cogsValues  cost per unit by ASIN
 * @returns {{ total: number, withCogs: number, missing: number }}
 */
/** Sold = units or product sales in the window. Rows that carry neither field at all are counted (older callers). */
export const isSoldRow = (row) => (row?.units == null && row?.productSales == null)
  ? true
  : (Number(row?.units) || 0) > 0 || (Number(row?.productSales) || 0) > 0;

export function computeCostCoverage(asinWiseRows, cogsValues) {
  // ASINs are compared trimmed and upper-cased, like the server (shared/productCounts.js), so a
  // differently-cased ASIN is neither counted twice nor missed.
  const key = (asin) => String(asin ?? '').trim().toUpperCase();
  const asins = new Set();
  (Array.isArray(asinWiseRows) ? asinWiseRows : []).forEach((row) => {
    if (!isSoldRow(row)) return;
    const k = key(row?.asin);
    if (k) asins.add(k);
  });
  const costByAsin = new Map();
  Object.keys(cogsValues || {}).forEach((a) => {
    const v = Number(cogsValues[a] || 0);
    if (v > 0) costByAsin.set(key(a), v);
  });
  let withCogs = 0;
  asins.forEach((asin) => {
    if (costByAsin.has(asin)) withCogs += 1;
  });
  return { total: asins.size, withCogs, missing: asins.size - withCogs };
}
