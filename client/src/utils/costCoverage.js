/**
 * How many products have a per-unit cost (COGS) entered — one definition for the Dashboard and the
 * Profitability page: the products that SOLD in the selected period (the rows of the finance
 * dashboard's ASIN-wise list), each product counted once. Costs are stored per ASIN, so one cost
 * covers every listing of that ASIN; listings that did not sell do not affect the period's profit.
 *
 * @param {Array<{asin?: string}>} asinWiseRows  finance dashboard ASIN-wise rows for the period
 * @param {Record<string, number|string>} cogsValues  cost per unit by ASIN
 * @returns {{ total: number, withCogs: number, missing: number }}
 */
export function computeCostCoverage(asinWiseRows, cogsValues) {
  const asins = new Set();
  (Array.isArray(asinWiseRows) ? asinWiseRows : []).forEach((row) => {
    if (row?.asin) asins.add(row.asin);
  });
  let withCogs = 0;
  asins.forEach((asin) => {
    if (Number(cogsValues?.[asin] || 0) > 0) withCogs += 1;
  });
  return { total: asins.size, withCogs, missing: asins.size - withCogs };
}
