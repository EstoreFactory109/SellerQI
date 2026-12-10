/**
 * yourProductsFormat.js
 *
 * The cell text and row order of the Your Products export, ported from the page
 * (client/src/Pages/Products/YourProducts.jsx and client/src/utils/currencyUtils.js) so the file a
 * worker builds reads exactly like the one the browser builds. Keep the two in step.
 *
 * Unlike the browser file, which holds the two columns the seller picked, the server file carries every
 * optional column (the "Videos" column is dropped: the data has no such field, so it was always "No").
 */

const NOT_AVAILABLE = '—'; // "—", shown where there is no data

const isMissingNumber = (value) => value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value));

/** formatCurrencyWithLocale: symbol + en-US grouping with fixed decimals; "—" for no data. */
const formatMoney = (value, currency = '$', decimals = 2) => {
    if (isMissingNumber(value)) return NOT_AVAILABLE;
    return `${currency}${value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
};

/** The page's money(): a missing or non-numeric value is shown as 0.00. */
const makeMoney = (currency) => (value) => formatMoney(Number(value) || 0, currency, 2);

/** Issue text can carry HTML links; the export wants plain text. */
const stripHtml = (text) => (text || '').toString().replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

const issueDetails = (product) => (Array.isArray(product.issues) ? product.issues.map(stripHtml).filter(Boolean).join(' | ') : '');

/** The Issues badge text: the count, "—" when unknown. */
const issuesBadgeText = (count) => (count === null || count === undefined ? NOT_AVAILABLE : String(count));

const priceCell = (product, money) => (product.price ? money(parseFloat(product.price)) : NOT_AVAILABLE);

/** FBA "Available", else the listing quantity. */
const fbaStockCell = (product) => {
    if (product.fbaInventory) return (Number(product.fbaInventory.available) || 0).toLocaleString();
    if (product.quantity === undefined || product.quantity === null) return NOT_AVAILABLE;
    return (Number(product.quantity) || 0).toLocaleString();
};

const ratingCell = (product) => (
    product.starRatings != null && product.starRatings !== ''
        ? `${typeof product.starRatings === 'number' ? product.starRatings.toFixed(1) : String(product.starRatings)} ⭐`
        : NOT_AVAILABLE
);
const reviewsCell = (product) => (product.numRatings ? parseInt(product.numRatings, 10).toLocaleString() : '0');
const b2bCell = (product) => (product.has_b2b_pricing ? 'Yes' : 'No');

/** Price, FBA inventory, ratings, B2B pricing, reviews (the page's selectable product columns). */
const PRODUCT_EXTRA_HEADERS = ['Price', 'FBA Inventory', 'Ratings ⭐', 'B2B Pricing', 'Reviews'];
const productExtraCells = (product, money) => [priceCell(product, money), fbaStockCell(product), ratingCell(product), b2bCell(product), reviewsCell(product)];

/** Sessions, page views, conversion, PPC spend, ACOS (the page's selectable optimization columns). */
const OPTIMIZATION_EXTRA_HEADERS = ['Sessions', 'Page Views', 'Conv %', 'PPC Spend', 'ACOS %'];
const optimizationExtraCells = (perf, money) => [
    (perf.sessions ?? 0).toLocaleString(),
    (perf.pageViews ?? 0).toLocaleString(),
    `${(perf.conversionRate ?? 0).toFixed(1)}%`,
    perf.ppcSpend != null ? money(perf.ppcSpend) : NOT_AVAILABLE,
    perf.acos != null ? `${Number(perf.acos).toFixed(1)}%` : NOT_AVAILABLE,
];

const NUMERIC_PRODUCT_SORT_KEYS = new Set(['price', 'numRatings', 'starRatings', 'quantity', 'sales']);

/** Same order as the page's product tables. */
const sortProductList = (products, sortConfig) => {
    const list = [...products];
    if (sortConfig && sortConfig.key) {
        list.sort((a, b) => {
            let aValue = a[sortConfig.key];
            let bValue = b[sortConfig.key];
            if (NUMERIC_PRODUCT_SORT_KEYS.has(sortConfig.key)) {
                aValue = parseFloat(aValue) || 0;
                bValue = parseFloat(bValue) || 0;
            } else {
                aValue = (aValue || '').toString().toLowerCase();
                bValue = (bValue || '').toString().toLowerCase();
            }
            if (sortConfig.direction === 'asc') return aValue > bValue ? 1 : -1;
            return aValue < bValue ? 1 : -1;
        });
    }
    return list;
};

/** Same order as the page's Optimization table. */
const sortOptimizationList = (products, sortConfig) => {
    const list = [...products];
    if (sortConfig && sortConfig.key) {
        list.sort((a, b) => {
            const perfA = a.performance || {};
            const perfB = b.performance || {};
            let aVal;
            let bVal;
            switch (sortConfig.key) {
                case 'sessions': aVal = perfA.sessions ?? 0; bVal = perfB.sessions ?? 0; break;
                case 'pageViews': aVal = perfA.pageViews ?? 0; bVal = perfB.pageViews ?? 0; break;
                case 'conversionRate': aVal = perfA.conversionRate ?? 0; bVal = perfB.conversionRate ?? 0; break;
                case 'sales': aVal = perfA.sales ?? 0; bVal = perfB.sales ?? 0; break;
                case 'ppcSpend': aVal = perfA.ppcSpend ?? 0; bVal = perfB.ppcSpend ?? 0; break;
                case 'acos': aVal = perfA.acos ?? 0; bVal = perfB.acos ?? 0; break;
                case 'asin': aVal = (a.asin || '').toLowerCase(); bVal = (b.asin || '').toLowerCase(); break;
                case 'title': aVal = (a.name || a.title || '').toLowerCase(); bVal = (b.name || b.title || '').toLowerCase(); break;
                default: aVal = (a[sortConfig.key] ?? '').toString(); bVal = (b[sortConfig.key] ?? '').toString();
            }
            if (typeof aVal === 'number' && typeof bVal === 'number') {
                return sortConfig.direction === 'asc' ? aVal - bVal : bVal - aVal;
            }
            const cmp = String(aVal).localeCompare(String(bVal));
            return sortConfig.direction === 'asc' ? cmp : -cmp;
        });
    }
    return list;
};

module.exports = {
    NOT_AVAILABLE,
    formatMoney,
    makeMoney,
    stripHtml,
    issueDetails,
    issuesBadgeText,
    priceCell,
    fbaStockCell,
    PRODUCT_EXTRA_HEADERS,
    productExtraCells,
    OPTIMIZATION_EXTRA_HEADERS,
    optimizationExtraCells,
    sortProductList,
    sortOptimizationList,
};
