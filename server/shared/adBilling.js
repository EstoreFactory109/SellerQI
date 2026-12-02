/**
 * Amazon Ads billing in profit — one definition, mirrored on the client (client/src/utils/adBilling.js).
 *
 * Amazon charges for advertising as INVOICES (Finances `ProductAdsPayment` transactions): a Base (the
 * ad charge, before tax) and a Tax, billed when the unpaid balance reaches a credit limit or monthly.
 * The Ads API reports the same cost as SPEND, per day as it is incurred. They are two views of one
 * cost, so profit must count it once:
 *
 *   - The ad charge ("Base", stored as AD_BASE) is NOT overhead when the ad cost is known from the
 *     Ads API (or the per-product ads figure). Where there is no ad data at all, the invoices are the
 *     only ad cost we have, so they stay an expense.
 *   - The tax on the invoice ("Advertising Tax") is not in the Ads API spend. It counts as a cost
 *     only where it cannot be reclaimed — US state sales tax. VAT/GST in other marketplaces is
 *     normally reclaimed by registered sellers, so it is left out. Tax on Amazon's other fees (the
 *     bare "Tax" rows) follows the same rule.
 */

const AD_BASE = 'Advertising / PPC';
const AD_TAX = 'Advertising Tax';
// Tax Amazon charges on its own fees, filed under the bare word "Tax" (e.g. GST on fees in India).
const FEE_TAX = 'Tax';

/**
 * Marketplaces where tax on Amazon's charges (ads or fees) is a real cost. Elsewhere it is VAT/GST,
 * normally reclaimed by registered sellers, so it is left out — the same rule for ad tax and fee tax.
 */
const AD_TAX_IS_COST_COUNTRIES = new Set(['US']);

/**
 * Is the ad cost already counted from another source?
 * `adSpend` is the spend the profit subtracts (Ads API, else the per-product ads figure);
 * `adsDataPresent` says the Ads API has data for the window even if it spent nothing (an invoice in
 * that window then bills EARLIER spend, which is not this window's cost).
 */
function adCostCountedElsewhere({ adSpend = 0, adsDataPresent = false } = {}) {
  return Math.abs(Number(adSpend) || 0) > 0 || adsDataPresent === true;
}

/**
 * Should this overhead row be left out of the overhead expense because of the ad-billing rules?
 * (Other exclusions — money movements, revenue rows — are the caller's.)
 */
/**
 * Is tax on Amazon's charges (ads and fees) a cost for this seller here? Their own setting when they
 * made one (`reclaimsVat`: true = they get it back), else the country default (a cost in the US only).
 */
function taxIsCost({ country, reclaimsVat } = {}) {
  if (reclaimsVat === true) return false;
  if (reclaimsVat === false) return true;
  return AD_TAX_IS_COST_COUNTRIES.has(String(country || '').toUpperCase());
}

function isAdBillingExcluded(item, ctx = {}) {
  if (!item || item.isRevenue) return false;
  if (item.category === AD_BASE) return adCostCountedElsewhere(ctx);
  if (item.category === AD_TAX || item.category === FEE_TAX) return !taxIsCost(ctx);
  return false;
}

/**
 * Which ad cost a window's profit uses — ONE of them, never two that overlap:
 *   1. the Ads API spend, whenever the Ads API has data for the window (complete: every ad type);
 *   2. otherwise the larger of the per-product ad spend (Sponsored Products + Display only, no
 *      Brands) and Amazon's ad invoices billed in the window (only ads paid from the account
 *      balance). Each covers part of the ads; the larger misses less, and counting both would
 *      count the overlap twice.
 * @returns {{ adSpend: number, adsDataPresent: boolean, source: 'ads_api'|'per_product'|'invoices'|'none' }}
 *   adSpend: what to subtract as ad spend; adsDataPresent: pass on to the overhead rules (true =
 *   the invoices are left out of overhead).
 */
function chooseAdCost({ apiSpend = 0, adsDataPresent = false, perProductSpend = 0, overhead = [] } = {}) {
  const api = Math.abs(Number(apiSpend) || 0);
  if (api > 0 || adsDataPresent === true) return { adSpend: api, adsDataPresent: true, source: 'ads_api' };
  const product = Math.abs(Number(perProductSpend) || 0);
  const invoices = (overhead || [])
    .filter((item) => item && !item.isRevenue && item.category === AD_BASE)
    .reduce((sum, item) => sum + Math.abs(Number(item.amount) || 0), 0);
  if (product > 0 && product >= invoices) return { adSpend: product, adsDataPresent: true, source: 'per_product' };
  if (invoices > 0) return { adSpend: 0, adsDataPresent: false, source: 'invoices' };
  return { adSpend: 0, adsDataPresent: false, source: 'none' };
}

/** The overhead list without the rows the ad-billing rules leave out (everything else kept). */
function withoutAdBilling(overhead, ctx = {}) {
  return (overhead || []).filter((item) => !isAdBillingExcluded(item, ctx));
}

/** A name a seller can read for the ad-billing categories (others: null). */
function adBillingLabel(category) {
  if (category === AD_BASE) return 'Amazon Ads billing';
  if (category === AD_TAX) return 'Tax on advertising';
  if (category === FEE_TAX) return 'Tax on Amazon fees';
  return null;
}

module.exports = {
  AD_BASE,
  AD_TAX,
  FEE_TAX,
  AD_TAX_IS_COST_COUNTRIES,
  adCostCountedElsewhere,
  chooseAdCost,
  taxIsCost,
  isAdBillingExcluded,
  withoutAdBilling,
  adBillingLabel,
};
