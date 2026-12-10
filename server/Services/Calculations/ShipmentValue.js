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

/** ASIN by SKU, from the seller's products. */
function asinBySku(products = []) {
    const asins = new Map();
    for (const p of Array.isArray(products) ? products : []) {
        const sku = String(p?.sku || '').trim();
        const asin = String(p?.asin || '').trim();
        if (sku && asin) asins.set(sku, asin);
    }
    return asins;
}

const ASIN_SHAPE = /^B0[A-Z0-9]{8}$/;

/**
 * The product (ASIN) a shipment line is for: the SKU's ASIN from the seller's products, else the
 * FNSKU when it is itself an ASIN (a stickerless line, which Amazon files under the ASIN). '' if unknown.
 */
function lineAsin(sku, fnsku, asins) {
    const bySku = asins instanceof Map ? asins.get(String(sku || '').trim()) : '';
    if (bySku) return bySku;
    const f = String(fnsku || '').trim();
    return ASIN_SHAPE.test(f) ? f : '';
}

// Countries whose Seller Central shows dates month/day/year. Every other marketplace shows day/month/year.
const MONTH_FIRST_COUNTRIES = new Set(['US', 'CA', 'MX', 'BR']);

/**
 * The day a shipment was created (YYYY-MM-DD), from the date in its name: "FBA ASDN (10/19/2026 19:34)-TCY1".
 * The name's order follows the marketplace (US: month/day; a UK name is day/month); a first or second number
 * above 12 settles it either way. Falls back to the stored shipment date, else null. Never today's date: a
 * shipment with no known date must not look like it was created today.
 * @param {string} name
 * @param {string} country
 * @param {string|Date|null} [stored]
 * @returns {string|null}
 */
function shipmentDay(name, country, stored = null) {
    const m = String(name || '').match(/\((\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
    if (m) {
        const a = parseInt(m[1], 10);
        const b = parseInt(m[2], 10);
        let year = parseInt(m[3], 10);
        if (year < 100) year += 2000;
        let month;
        let day;
        if (a > 12) { day = a; month = b; }
        else if (b > 12) { month = a; day = b; }
        else if (MONTH_FIRST_COUNTRIES.has(String(country || '').toUpperCase())) { month = a; day = b; }
        else { day = a; month = b; }
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1990) {
            return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
    }
    const d = stored ? new Date(stored) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

/**
 * @returns {{ price: number, fee: number, perUnit: number }} perUnit = price - fee (may be <= 0)
 */
function unitClaimValue(sku, fnsku, prices, fees) {
    const price = prices.get(String(sku || '').trim()) || 0;
    const fee = fees instanceof Map ? (fees.get(String(fnsku || '').trim()) || 0) : (Number(fees?.[String(fnsku || '').trim()]) || 0);
    return { price, fee, perUnit: price - fee };
}

module.exports = { feeByFnsku, priceBySku, asinBySku, lineAsin, shipmentDay, unitClaimValue };
