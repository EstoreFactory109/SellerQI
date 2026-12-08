/**
 * TaskCounts - the ONE count of "issues" shown across the app.
 *
 * The Tasks list is the single source: an issue is an OPEN task (pending or in progress, the same
 * list the Tasks page and its sidebar badge show). The older per-check counters (ranking,
 * conversion, ... in IssueSummary and the dashboard data) were a separate engine that never gained
 * the newer checks, so their total never matched the Tasks page.
 */

const mongoose = require('mongoose');
const { normalizeAsin } = require('../../shared/productCounts.js');

const CATEGORIES = ['ranking', 'conversion', 'inventory', 'profitability', 'sponsoredAds', 'account'];

/**
 * Pure. Rows are `{ _id: errorCategory, open, all }` as the aggregate returns them.
 * @returns {{ total:number, ranking:number, conversion:number, inventory:number, profitability:number,
 *            sponsoredAds:number, account:number, hasTasks:boolean }}
 */
function countsFromRows(rows) {
    const out = { total: 0, ranking: 0, conversion: 0, inventory: 0, profitability: 0, sponsoredAds: 0, account: 0, hasTasks: false };
    for (const row of Array.isArray(rows) ? rows : []) {
        if ((Number(row?.all) || 0) > 0) out.hasTasks = true;
        if (!CATEGORIES.includes(row?._id)) continue;
        const open = Number(row.open) || 0;
        out[row._id] = open;
        out.total += open;
    }
    return out;
}

/**
 * Pure. Distinct PRODUCTS that have an open task: task ASINs that are in the marketplace's product
 * list. Tasks also use the asin field for ad keyword/campaign ids, orders, shipments and ACCOUNT;
 * those are not products and are not counted.
 */
function countProductsWithIssues(taskAsins, catalogueAsins) {
    const catalogue = new Set((catalogueAsins || []).map(normalizeAsin).filter(Boolean));
    const withIssues = new Set();
    for (const a of taskAsins || []) {
        const k = normalizeAsin(a);
        if (k && catalogue.has(k)) withIssues.add(k);
    }
    return withIssues.size;
}

/** Open-task counts for one marketplace; `null` when they cannot be read (no DB connection / error). */
async function getOpenTaskCounts(userId, country, region) {
    if (mongoose.connection.readyState !== 1) return null;
    try {
        const TaskItem = require('../../models/MCP/TaskItemModel.js');
        const id = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;
        // Three independent reads, together: the per-category counts, the ASINs with an open task,
        // and the marketplace's product list (the counts used to finish before the other two
        // started: 0.9 s instead of 0.5 s on a 92k-task account).
        // (async wrappers: a synchronous throw in one read must not leave another's rejection unhandled)
        const [rows, taskAsins, seller] = await Promise.all([
            (async () => TaskItem.aggregate([
                { $match: TaskItem.scopeFilter(id, country, region) },
                { $group: { _id: '$errorCategory', all: { $sum: 1 }, open: { $sum: { $cond: [{ $in: ['$status', TaskItem.OPEN_STATUSES] }, 1, 0] } } } }
            ]))(),
            // Products that have at least one open task (distinct ASINs of the product list).
            (async () => TaskItem.distinct('asin', { ...TaskItem.scopeFilter(id, country, region), status: { $in: TaskItem.OPEN_STATUSES } }))(),
            (async () => require('../../models/user-auth/sellerCentralModel.js').findOne({ User: id })
                .select('sellerAccount.country sellerAccount.region sellerAccount.products.asin').lean())(),
        ]);
        const counts = countsFromRows(rows);
        const account = (seller?.sellerAccount || []).find((a) => a.country === country && a.region === region);
        counts.productsWithIssues = countProductsWithIssues(taskAsins, (account?.products || []).map((p) => p.asin));
        return counts;
    } catch (e) {
        return null;
    }
}

/**
 * The six legacy field names for a set of counts, in each consumer's vocabulary.
 * @returns {{ dashboard: object, summary: object }}
 */
function fieldsFromCounts(c) {
    // Only when it was computed; otherwise the stored value stays.
    const products = Number.isFinite(c.productsWithIssues) ? { numberOfProductsWithIssues: c.productsWithIssues } : {};
    return {
        dashboard: {
            TotalRankingerrors: c.ranking,
            totalErrorInConversion: c.conversion,
            totalInventoryErrors: c.inventory,
            totalProfitabilityErrors: c.profitability,
            totalSponsoredAdsErrors: c.sponsoredAds,
            totalErrorInAccount: c.account,
            ...products
        },
        summary: {
            totalIssues: c.total,
            totalRankingErrors: c.ranking,
            totalConversionErrors: c.conversion,
            totalInventoryErrors: c.inventory,
            totalProfitabilityErrors: c.profitability,
            totalSponsoredAdsErrors: c.sponsoredAds,
            totalAccountErrors: c.account,
            ...products
        }
    };
}

module.exports = { CATEGORIES, countsFromRows, countProductsWithIssues, getOpenTaskCounts, fieldsFromCounts };
