/**
 * Amazon Ads billing in profit — mirrors server/shared/adBilling.js (keep the two in step).
 *
 * Amazon charges for advertising as INVOICES (a Base, the ad charge before tax, and a Tax), billed
 * when the unpaid balance reaches a credit limit or monthly; the Ads API reports the same cost as
 * SPEND per day. Profit must count it once:
 *   - the ad charge ("Advertising / PPC") is NOT overhead when the ad cost is known from the Ads API
 *     (or the per-product ads figure); with no ad data at all, the invoices are the only ad cost
 *     there is, so they stay an expense;
 *   - the tax on the invoice ("Advertising Tax") is not in the Ads API spend. It counts as a cost
 *     only where it cannot be reclaimed — US state sales tax. VAT/GST elsewhere is normally
 *     reclaimed by registered sellers, so it is left out. Tax on Amazon's other fees (the bare
 *     "Tax" rows) follows the same rule.
 */

/** Money movements, reserves and credits — not costs. */
export const REVENUE_OVERHEAD_CATEGORIES = new Set([
  'Disbursement', 'Reserve Hold', 'Reserve Release',
  'Seller Reward', 'Reimbursement', 'SAFE-T Reimbursement',
  'SERRAC Reimbursement', 'EBT Refund Reimbursement',
  'Fulfillment Fee Refund',
]);

export const AD_BASE = 'Advertising / PPC';
export const AD_TAX = 'Advertising Tax';
// Tax Amazon charges on its own fees, filed under the bare word "Tax" (e.g. GST on fees in India).
export const FEE_TAX = 'Tax';
// Where tax on Amazon's charges (ads or fees) is a real cost; elsewhere it is reclaimable VAT/GST.
export const AD_TAX_IS_COST_COUNTRIES = new Set(['US']);

export function adCostCountedElsewhere({ adSpend = 0, adsDataPresent = false } = {}) {
  return Math.abs(Number(adSpend) || 0) > 0 || adsDataPresent === true;
}

/**
 * Is tax on Amazon's charges (ads and fees) a cost for this seller here? Their own Settings choice
 * when made (`reclaimsVat`: true = they get it back), else the country default (a cost in the US only).
 */
export function taxIsCost({ country, reclaimsVat } = {}) {
  if (reclaimsVat === true) return false;
  if (reclaimsVat === false) return true;
  return AD_TAX_IS_COST_COUNTRIES.has(String(country || '').toUpperCase());
}

/** The default when the seller has not chosen: everyone outside the US reclaims VAT/GST. */
export const defaultReclaimsVat = (country) => String(country || '').toUpperCase() !== 'US';

export function isAdBillingExcluded(item, ctx = {}) {
  if (!item || item.isRevenue) return false;
  if (item.category === AD_BASE) return adCostCountedElsewhere(ctx);
  if (item.category === AD_TAX || item.category === FEE_TAX) return !taxIsCost(ctx);
  return false;
}

/**
 * Which ad cost a window's profit uses — one, never two that overlap (mirror of the server's
 * chooseAdCost): the Ads API spend when it has data for the window; else the larger of the
 * per-product ad spend (no Sponsored Brands) and the ad invoices billed (only balance-paid ads).
 * @returns {{ adSpend: number, adsDataPresent: boolean, source: string }}
 */
export function chooseAdCost({ apiSpend = 0, adsDataPresent = false, perProductSpend = 0, overhead = [] } = {}) {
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

export function withoutAdBilling(overhead, ctx = {}) {
  return (overhead || []).filter((item) => !isAdBillingExcluded(item, ctx));
}

/** The rows that are real account costs for this window: not revenue, not a money movement, and not
 *  left out by the ad-billing rules. */
export function overheadExpenseItems(overhead, ctx = {}) {
  return withoutAdBilling(overhead, ctx)
    .filter((item) => item && !item.isRevenue && !REVENUE_OVERHEAD_CATEGORIES.has(item.category));
}

// Bare breakdown words Amazon uses; shown on their own they tell the seller nothing.
const BARE_TOKENS = new Set(['Base', 'BaseTax', 'Promo']);

/** A name a seller can read for an overhead category. */
export function overheadLabel(category) {
  const c = String(category ?? '').trim();
  if (!c) return 'Other Amazon charge';
  if (c === AD_BASE) return 'Amazon Ads billing';
  if (c === AD_TAX) return 'Tax on advertising';
  if (c === FEE_TAX) return 'Tax on Amazon fees';
  return BARE_TOKENS.has(c) ? `Other Amazon charge (${c})` : c;
}

export const OVERHEAD_EXPLANATION =
  'Overhead = Amazon charges not tied to one product, such as FBA storage, inbound shipping and subscription fees. Ad spend is shown separately as PPC Spend.';
