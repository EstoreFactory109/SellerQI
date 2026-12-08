const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * The stored "Top Products to Fix" record is rebuilt on a schedule, so it can be days old and
 * its AI sentences describe a product from its category, not from the issue it really has (a
 * refund claim read "add this product to your active listings"). What the seller sees must be
 * today's: the list, the order, the money, the flags and the wording all come from the LIVE
 * rollup, with plain text written from each product's real issue types.
 *
 * Pure: `buildDeterministic` is TopProductsService.buildDeterministicSelections.
 *
 * @param {Object|null} stored - the stored record (plain object) or null
 * @param {Object} ranked - getTopProductsToFix result
 */
function refreshStoredProducts({ stored, ranked, country, buildDeterministic }) {
    if (!ranked || !ranked.success) {
        // Keep what was stored, but say it may be old.
        return stored ? { ...stored, headlineStale: true } : null;
    }
    const products = buildDeterministic(ranked.products || [], undefined, country);
    return {
        ...(stored || {}),
        products,
        productsConsidered: ranked.productsConsidered || products.length,
        tasksConsidered: ranked.tasksConsidered || 0,
        // The shown subset only, never a headline.
        totalRecoverableAmount: cents(products.reduce((sum, p) => sum + (p.profitImpact || 0), 0)),
        potentialProfitImpact: cents(ranked.potentialProfitImpact),
        lostSalesAtRisk: cents(ranked.lostSalesAtRisk),
        oneTimeRecoverable: cents(ranked.oneTimeRecoverable),
        capitalTiedUp: cents(ranked.capitalTiedUp),
        unattributedAmount: cents(ranked.unattributableAmount),
        shipments: Array.isArray(ranked.shipments) ? ranked.shipments : [],
        headlineStale: false,
        refreshedLive: true,
    };
}

// Largest account (open tasks) still built live on page load. About 1.5 s here; a 28k-task
// account took 8.7 s and a 92k-task one 20 s, so those are served from the saved copy.
const LIVE_MAX_TASKS = Number(process.env.TOP_PRODUCTS_LIVE_MAX_TASKS) || 2000;

const emptyResult = (data, error) => ({
    data: {
        ...(data || {}),
        products: [],
        shipments: [],
        productsConsidered: 0,
        tasksConsidered: 0,
        totalRecoverableAmount: 0,
        unattributedAmount: 0,
        usedFallback: true,
        fallbackReason: error || 'No products with open tasks for this account',
    },
    message: 'No top products available yet',
});

/**
 * Top products for one marketplace.
 *
 * The daily job saves the list (TopProductsService.calculateAndStoreTopProducts), so the page
 * normally just reads that copy: milliseconds, whatever the account's size. Building it live
 * walks every open task, which is fine for a small account and 8-20 s for a large one.
 *
 *  - a current-format saved copy is served as it is;
 *  - an old-format or missing copy is built live when the account is small enough;
 *  - a large account with only an old-format copy keeps showing it (flagged) until the next
 *    daily run replaces it; a large account with no copy at all is built live.
 *
 * @returns {Promise<{ data: Object, message: string }>}
 */
async function getTopProductsForMarketplace(userId, country, region) {
    const TopProductsService = require('../AI/TopProductsService.js');
    const TaskGroups = require('./TaskOpportunityGroupsService.js');
    const { getCurrencyCode } = require('../../utils/marketplaceCurrency.js');

    const storedDoc = await TopProductsService.getTopProducts(userId, country, region);
    const stored = storedDoc ? (typeof storedDoc.toObject === 'function' ? storedDoc.toObject() : storedDoc) : null;

    if (stored && (stored.copyVersion || 1) >= TopProductsService.COPY_VERSION) {
        return {
            data: { currencyCode: getCurrencyCode(country), ...stored, shipments: stored.shipments || [] },
            message: 'Top products fetched successfully',
        };
    }

    let openTasks;
    if (stored && Number.isFinite(stored.tasksConsidered)) {
        openTasks = stored.tasksConsidered;
    } else {
        const TaskItem = require('../../models/MCP/TaskItemModel.js');
        openTasks = await TaskItem.countDocuments(TaskGroups.openTasksFilter(userId, country, region));
    }

    if (stored && openTasks > LIVE_MAX_TASKS) {
        return {
            data: { currencyCode: getCurrencyCode(country), ...stored, shipments: stored.shipments || [], awaitingRefresh: true },
            message: 'Top products fetched successfully',
        };
    }

    const ranked = await TaskGroups.getTopProductsToFix(userId, country, region);
    const data = refreshStoredProducts({
        stored,
        ranked,
        country,
        buildDeterministic: TopProductsService.buildDeterministicSelections,
    });

    if (data && (data.products.length > 0 || (data.shipments || []).length > 0)) {
        return {
            data: { currencyCode: getCurrencyCode(country), ...data },
            message: stored ? 'Top products fetched successfully' : 'Top products computed on the fly (not yet generated)',
        };
    }
    return emptyResult(data, ranked && ranked.error);
}

module.exports = { refreshStoredProducts, getTopProductsForMarketplace, LIVE_MAX_TASKS };
