/**
 * What a task's `amount` measures. Three different quantities sit in that one field,
 * and adding them together produced a "monthly loss" larger than the account's own
 * monthly sales (Buoy Up: $1,634 of "loss" on $1,262.98 of sales).
 *
 *  - PROFIT:   recurring monthly profit the seller can win back (ad waste, fees, a
 *              product's loss). Only this goes into Potential Profit Impact.
 *  - REVENUE:  sales a product is not making (out of stock, suppressed listing, lost
 *              Buy Box, budget-capped campaign). Revenue, not profit: the seller keeps
 *              only the margin, so it is reported as "sales at risk", never as profit.
 *  - ONE_TIME: a single amount Amazon owes back (a shipment it checked in short, units
 *              it lost or damaged, a refund whose item never came back). Claimed once,
 *              so it is not a monthly figure.
 *
 * The client mirrors this list in client/src/utils/taskMoneyKind.js. Keep them in step.
 */

const MONEY_KIND = Object.freeze({
    PROFIT: 'profit',
    REVENUE: 'revenue',
    ONE_TIME: 'one_time'
});

const REVENUE_TYPES = new Set([
    'out_of_stock',
    'listing_suppressed',
    'no_buybox',
    'budget_limited_profitable'
]);

const ONE_TIME_TYPES = new Set([
    'inbound_shortage',
    'lost_damaged_unreimbursed',
    'refund_not_returned',
    'refunzo_reimbursement'
]);

/** @param {{errorType?: string}} task */
function moneyKindOf(task) {
    const type = String(task?.errorType || '');
    if (REVENUE_TYPES.has(type)) return MONEY_KIND.REVENUE;
    if (ONE_TIME_TYPES.has(type)) return MONEY_KIND.ONE_TIME;
    return MONEY_KIND.PROFIT;
}

module.exports = {
    MONEY_KIND,
    REVENUE_TYPES,
    ONE_TIME_TYPES,
    moneyKindOf
};
