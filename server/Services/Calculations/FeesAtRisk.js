/**
 * tasks-logics.xlsx "Fees at Risk" dashboard tile, partly: the two fees the newest FBA
 * inventory planning report carries. Aged inventory surcharge: Amazon's own estimate
 * (estimated-ais-* columns, summed per product). Low-inventory-level fee: products
 * Amazon charges this week that are not exempt; the report gives no per-unit amount,
 * so it is a count. Storage utilization surcharge: last month's ratio and Amazon's
 * surcharge estimate from the monthly storage fee report (weekly signals), shown only
 * when that report was read. Returns processing has no threshold data yet.
 */
// A product's aged surcharge becomes a TASK only above this (Inventory_.js, tasks-logics.xlsx).
const { AGED_SURCHARGE_MIN_USD } = require('./Inventory_.js');
const NOT_INCLUDED = ['returns processing fee'];
const FRESH_DAYS = 3;
const yes = (v) => ['yes', 'y', 'true', '1'].includes(String(v ?? '').trim().toLowerCase());

/**
 * @param {Object|null} doc - newest planning report ({ createdAt, data: [...] })
 * @param {Date} [now]
 */
/** Last month's storage utilization, or null when the storage fee report was not read. */
function storageUtilizationFee(su) {
    if (!su || su.ratio === null || su.ratio === undefined) return null;
    return { ratio: Math.round(Number(su.ratio) * 10) / 10, month: su.month || '', amount: Math.round((Number(su.estimatedSurcharge) || 0) * 100) / 100 };
}

function feesAtRiskFromPlanning(doc, now = new Date(), storage = null) {
    const storageUtilization = storageUtilizationFee(storage);
    const notIncluded = storageUtilization ? NOT_INCLUDED : ['storage utilization surcharge', ...NOT_INCLUDED];
    if (!doc) return { available: false, reason: 'no_report', storageUtilization, notIncluded };
    if (now.getTime() - new Date(doc.createdAt).getTime() > FRESH_DAYS * 24 * 60 * 60 * 1000) {
        return { available: false, reason: 'stale', storageUtilization, notIncluded };
    }
    let agedAmount = 0;
    let agedKnown = false;
    const agedAsins = new Set();
    const agedByAsin = new Map();
    const lowFeeAsins = new Set();
    let lowFeeKnown = false;
    for (const row of doc.data || []) {
        if (row?.estimated_ais_total !== null && row?.estimated_ais_total !== undefined) {
            agedKnown = true;
            const amount = Number(row.estimated_ais_total) || 0;
            if (amount > 0) { agedAmount += amount; agedAsins.add(row.asin); agedByAsin.set(row.asin, (agedByAsin.get(row.asin) || 0) + amount); }
        }
        if (row?.low_inventory_level_fee_applied !== null && row?.low_inventory_level_fee_applied !== undefined) {
            lowFeeKnown = true;
            if (yes(row.low_inventory_level_fee_applied) && !yes(row.low_inventory_level_fee_exempt)) lowFeeAsins.add(row.asin);
        }
    }
    const available = agedKnown || lowFeeKnown;
    return {
        available,
        reason: available ? null : 'columns_missing',
        reportDate: doc.createdAt,
        // overThreshold: products whose own estimate is over the task threshold (these appear as tasks);
        // belowThreshold: the smaller amounts, still real fees but too small per product to be a task.
        agedSurcharge: agedKnown ? (() => {
            const total = Math.round(agedAmount * 100) / 100;
            let over = 0;
            for (const v of agedByAsin.values()) if (v > AGED_SURCHARGE_MIN_USD) over += v;
            over = Math.round(over * 100) / 100;
            // Which products make up the figure (the Tasks page highlights the tasks behind it).
            const items = [...agedByAsin.entries()].map(([asin, amt]) => ({ asin, amount: Math.round(amt * 100) / 100 })).sort((a, b) => b.amount - a.amount);
            return { amount: total, items, products: agedAsins.size, overThreshold: over, belowThreshold: Math.round((total - over) * 100) / 100, taskThreshold: AGED_SURCHARGE_MIN_USD };
        })() : null,
        lowInventoryFee: lowFeeKnown ? { products: lowFeeAsins.size, asins: [...lowFeeAsins] } : null,
        storageUtilization,
        notIncluded
    };
}

module.exports = { feesAtRiskFromPlanning };
