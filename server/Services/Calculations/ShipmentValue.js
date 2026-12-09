/**
 * What one unit of a short inbound shipment is worth as a claim: the selling price minus Amazon's
 * estimated fees (Amazon repays the item's value net of fees, not the full price).
 *
 * One rule for the Reimbursement page's shipment section and the "Shipments Amazon checked in short"
 * tasks, so both show the same amount for the same shipment. A line worth nothing (no price, or
 * fees at or above the price) is not claimed on either.
 */

const toFee = (value) => parseFloat(String(value).replace(/[^0-9.-]/g, '')) || 0;

/**
 * Estimated fee per unit by FNSKU. The ledger summary's fee column is read first (highest value per
 * FNSKU); the fee-estimate report fills the FNSKUs the ledger has no fee for. Pass the fee report's
 * rows for the account's own store only (inventory/FeeReportStore.js).
 *
 * @param {object[]} ledgerRows - getLedgerSummaryViewData(...).data
 * @param {object[]} feeRows - getProductWiseFBAData(...).fbaData, own store
 * @returns {Map<string, number>}
 */
function feeByFnsku(ledgerRows = [], feeRows = []) {
    const fees = new Map();
    for (const row of Array.isArray(ledgerRows) ? ledgerRows : []) {
        if (!row?.fnsku) continue;
        const fnsku = String(row.fnsku).trim();
        let fee = 0;
        if (row['estimated-fee-total']) fee = toFee(row['estimated-fee-total']);
        else if (row.estimated_fee_total) fee = toFee(row.estimated_fee_total);
        else if (row['estimated-fee']) fee = toFee(row['estimated-fee']);
        if (fee > (fees.get(fnsku) || 0)) fees.set(fnsku, fee);
        else if (!fees.has(fnsku)) fees.set(fnsku, 0);
    }
    for (const row of Array.isArray(feeRows) ? feeRows : []) {
        if (!row?.fnsku || !row['estimated-fee-total']) continue;
        const fnsku = String(row.fnsku).trim();
        if (fees.get(fnsku)) continue; // the ledger already has a fee for it
        const fee = toFee(row['estimated-fee-total']);
        if (fee > 0) fees.set(fnsku, fee);
    }
    return fees;
}

/** Selling price by SKU, from the seller's products. */
function priceBySku(products = []) {
    const prices = new Map();
    for (const p of Array.isArray(products) ? products : []) {
        if (!p?.sku || !p.price) continue;
        prices.set(String(p.sku).trim(), parseFloat(String(p.price).replace(/[^0-9.]/g, '')) || 0);
    }
    return prices;
}

/**
 * @returns {{ price: number, fee: number, perUnit: number }} perUnit = price - fee (may be <= 0)
 */
function unitClaimValue(sku, fnsku, prices, fees) {
    const price = prices.get(String(sku || '').trim()) || 0;
    const fee = fees instanceof Map ? (fees.get(String(fnsku || '').trim()) || 0) : (Number(fees?.[String(fnsku || '').trim()]) || 0);
    return { price, fee, perUnit: price - fee };
}

module.exports = { feeByFnsku, priceBySku, unitClaimValue };
