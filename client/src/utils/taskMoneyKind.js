/**
 * What a task's `amount` measures. Mirror of server/Services/Calculations/TaskMoneyKind.js;
 * keep the two lists in step.
 *
 *  - profit:   recurring monthly profit the seller can win back. Only this is in
 *              Potential Profit Impact.
 *  - revenue:  sales a product is not making (out of stock, suppressed, lost Buy Box,
 *              budget-capped). Revenue, not profit.
 *  - one_time: an amount Amazon owes back once (claims). Not monthly.
 */

export const MONEY_KIND = Object.freeze({
  PROFIT: 'profit',
  REVENUE: 'revenue',
  ONE_TIME: 'one_time',
});

const REVENUE_TYPES = new Set(['out_of_stock', 'listing_suppressed', 'no_buybox', 'budget_limited_profitable']);
const ONE_TIME_TYPES = new Set(['inbound_shortage', 'lost_damaged_unreimbursed', 'refund_not_returned', 'refunzo_reimbursement']);

export function moneyKindOf(task) {
  const type = String(task?.errorType || '');
  if (REVENUE_TYPES.has(type)) return MONEY_KIND.REVENUE;
  if (ONE_TIME_TYPES.has(type)) return MONEY_KIND.ONE_TIME;
  return MONEY_KIND.PROFIT;
}

/** The short label under a task row's amount. */
export function moneyKindLabel(task) {
  switch (moneyKindOf(task)) {
    case MONEY_KIND.REVENUE: return 'lost sales';
    case MONEY_KIND.ONE_TIME: return 'one-time claim';
    default: return 'task impact';
  }
}
