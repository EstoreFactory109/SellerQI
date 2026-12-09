/**
 * Amazon's fee-estimate report has one row per SKU PER STORE: a North America account receives
 * its US, CA and MX rows (a UK account also gets DE, FR, AE...), each in that store's currency.
 * Only the account's own store belongs in its figures. Mixed in, a Mexican-peso fee of 199.32
 * was subtracted from a $9.99 US price.
 *
 * The store column is matched first (Amazon writes GB for the UK); the currency column is the
 * fallback. Rows with neither column (older data) are all kept.
 */
const { getCurrencyCode } = require('../../utils/marketplaceCurrency.js');

const STORE_ALIASES = { UK: 'GB' };

/** true = this account's store, false = another store, null = the row does not say. */
function isOwnStoreRow(row, country) {
    const own = String(country || '').toUpperCase();
    const store = String(row?.['amazon-store'] || '').trim().toUpperCase();
    if (store) return store === own || store === (STORE_ALIASES[own] || own);
    const currency = String(row?.currency || '').trim().toUpperCase();
    if (currency) return currency === getCurrencyCode(own);
    return null;
}

/**
 * The rows for the account's own store. Rows that say which store they are for are filtered;
 * rows that do not are kept only when no row in the batch says (a batch with store
 * information never mixes the two).
 */
function ownStoreRows(rows, country) {
    const list = Array.isArray(rows) ? rows : [];
    const flags = list.map((r) => isOwnStoreRow(r, country));
    if (!flags.some((f) => f !== null)) return list;
    return list.filter((_, i) => flags[i] === true);
}

module.exports = { STORE_ALIASES, isOwnStoreRow, ownStoreRows };
