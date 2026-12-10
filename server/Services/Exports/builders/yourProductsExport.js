/**
 * yourProductsExport.js
 *
 * Builds the Your Products report in ONE pass for the export worker: every row of the five product
 * tabs, in the same sections and order as the browser file (Pages/Products/YourProducts.jsx
 * prepareYourProductsExport), without calling the paged endpoints hundreds of times.
 *
 * The title block, the summary tiles and "Top Products to Fix" are rows the page already shows, so the
 * browser sends them with the request (`params.preamble`) instead of the server recomputing them from
 * other endpoints; this file adds the big tabs after them.
 */

const {
    makeMoney, issueDetails, issuesBadgeText, priceCell, fbaStockCell,
    PRODUCT_EXTRA_HEADERS, productExtraCells, OPTIMIZATION_EXTRA_HEADERS, optimizationExtraCells,
    sortProductList, sortOptimizationList, NOT_AVAILABLE,
} = require('../yourProductsFormat.js');

const MAX_PREAMBLE_ROWS = 600;
const MAX_PREAMBLE_CELLS = 20;
const MAX_CELL_CHARS = 2000;
const MAX_PARAMS_BYTES = 200 * 1024;
const YIELD_EVERY_ROWS = 2000;

const DEFAULT_SORT = { key: 'title', direction: 'asc' };

/**
 * Checks and tidies what the browser sent. Returns { currency, sort, preamble } or throws a plain-language Error.
 * Only strings, numbers, booleans and null are accepted in the header rows.
 */
const normalizeParams = (params = {}) => {
    if (JSON.stringify(params || {}).length > MAX_PARAMS_BYTES) throw new Error('The export request is too large.');
    const currency = typeof params.currency === 'string' && params.currency.length <= 8 ? params.currency : '$';

    const rawSort = params.sort || {};
    const sort = {
        key: typeof rawSort.key === 'string' && rawSort.key.length <= 40 ? rawSort.key : DEFAULT_SORT.key,
        direction: rawSort.direction === 'desc' ? 'desc' : 'asc',
    };

    const preamble = [];
    if (params.preamble !== undefined) {
        if (!Array.isArray(params.preamble) || params.preamble.length > MAX_PREAMBLE_ROWS) throw new Error('The report header is invalid.');
        for (const row of params.preamble) {
            if (!Array.isArray(row) || row.length > MAX_PREAMBLE_CELLS) throw new Error('The report header is invalid.');
            preamble.push(row.map((cell) => {
                if (cell === null || cell === undefined) return '';
                if (typeof cell === 'number' || typeof cell === 'boolean') return cell;
                if (typeof cell === 'string') return cell.slice(0, MAX_CELL_CHARS);
                throw new Error('The report header is invalid.');
            }));
        }
    }
    return { currency, sort, preamble };
};

const tickEvent = () => new Promise((resolve) => setImmediate(resolve));

/** The five tabs, as the page orders them. `load` returns { products } for the whole account. */
const tabSpecs = (money, sort) => [
    {
        label: 'Sellable listings', stage: 'active',
        header: ['Product', 'SKU', 'ASIN', 'Sales', 'Issues', ...PRODUCT_EXTRA_HEADERS, 'Issue Details'],
        sorted: (rows) => sortProductList(rows, sort),
        cells: (p) => [
            p.title || NOT_AVAILABLE, p.sku || NOT_AVAILABLE, p.asin || NOT_AVAILABLE,
            p.sales != null ? money(p.sales) : NOT_AVAILABLE,
            issuesBadgeText(p.issueCount || 0),
            ...productExtraCells(p, money),
            issueDetails(p),
        ],
    },
    {
        label: 'Optimization', stage: 'optimization',
        header: ['Product', 'SKU', 'ASIN', 'Sales', ...OPTIMIZATION_EXTRA_HEADERS, 'Recommendation', 'Recommendation Details'],
        sorted: (rows) => sortOptimizationList(rows, sort),
        cells: (p) => {
            const perf = p.performance || {};
            return [
                p.name || p.title || NOT_AVAILABLE, p.sku || NOT_AVAILABLE, p.asin || NOT_AVAILABLE,
                perf.sales != null ? money(perf.sales) : NOT_AVAILABLE,
                ...optimizationExtraCells(perf, money),
                p.primaryRecommendation?.shortLabel || NOT_AVAILABLE,
                (p.recommendations || []).map((r) => `${r.shortLabel}: ${r.message}`).join(' | '),
            ];
        },
    },
    flagSpec('Without A+', 'withoutAPlus', 'A+', 'hasAPlus', money, sort),
    flagSpec('Not Targeted to Ads', 'notTargeted', 'Ads', 'isTargetedInAds', money, sort),
    {
        label: 'Non-sellable listings', stage: 'nonSellable',
        header: ['Product', 'SKU', 'ASIN', 'Status', 'Issues', 'Price', 'FBA Stock', 'Issue Details'],
        sorted: (rows) => sortProductList(rows, sort),
        cells: (p) => {
            const issueCount = p.issues?.length || 0;
            return [
                p.title || NOT_AVAILABLE, p.sku || NOT_AVAILABLE, p.asin || NOT_AVAILABLE, p.status || NOT_AVAILABLE,
                issueCount === 0 ? 'None' : issueCount,
                priceCell(p, money), fbaStockCell(p), issueDetails(p),
            ];
        },
    },
];

// "Without A+" and "Not Targeted to Ads" share one layout.
function flagSpec(label, stage, flagHeader, flagField, money, sort) {
    return {
        label, stage,
        header: ['Product', 'SKU', 'ASIN', 'Status', 'Sales', 'Issues', 'Price', 'FBA Stock', flagHeader, 'Issue Details'],
        sorted: (rows) => sortProductList(rows, sort),
        cells: (p) => [
            p.title || NOT_AVAILABLE, p.sku || NOT_AVAILABLE, p.asin || NOT_AVAILABLE, p.status || NOT_AVAILABLE,
            p.sales != null ? money(p.sales) : NOT_AVAILABLE,
            issuesBadgeText(p.issueCount || 0),
            priceCell(p, money), fbaStockCell(p),
            p[flagField] ? 'Yes' : 'No',
            issueDetails(p),
        ],
    };
}

/** The real loaders (required lazily: the controller pulls in a lot, and unit tests inject their own). */
const defaultLoaders = () => {
    // eslint-disable-next-line global-require
    const controller = require('../../../controllers/analytics/PageWiseDataController.js');
    // eslint-disable-next-line global-require
    const { getOptimizationProducts } = require('../../Calculations/OptimizationService.js');
    return {
        active: (a) => controller.buildActiveProductRows({ ...a, all: true }),
        nonSellable: (a) => controller.buildNonSellableProductRows({ ...a, all: true }),
        withoutAPlus: (a) => controller.buildWithoutAPlusProductRows({ ...a, all: true }),
        notTargeted: (a) => controller.buildNotTargetedProductRows({ ...a, all: true }),
        optimization: (a) => getOptimizationProducts(a.userId, a.region, a.country, { all: true }),
    };
};

/**
 * @param {object} args
 * @param {string} args.userId
 * @param {string} args.country
 * @param {string} args.region
 * @param {object} args.params         the validated request params (see normalizeParams)
 * @param {{row:Function, blank:Function}} args.sink
 * @param {(p:{stage:string, rowsDone:number}) => void} [args.onProgress]
 * @param {object} [args.loaders]      test seam: { active, nonSellable, withoutAPlus, notTargeted, optimization }
 * @returns {Promise<{ rows: number, tabs: Record<string, number> }>}  rows = product rows written
 */
const buildYourProductsExport = async ({ userId, country, region, params, sink, onProgress = () => {}, loaders = defaultLoaders(), now = new Date() }) => {
    const { currency, sort, preamble } = normalizeParams(params);
    const money = makeMoney(currency);

    await sink.row(['Your Products Report']);
    await sink.row(['Marketplace', country ? String(country).toUpperCase() : NOT_AVAILABLE]);
    await sink.row(['Generated on', now.toLocaleDateString('en-US')]);
    await sink.blank();
    for (const row of preamble) await sink.row(row);

    let rowsDone = 0;
    const tabs = {};
    for (const spec of tabSpecs(money, sort)) {
        onProgress({ stage: spec.label, rowsDone });
        const result = await loaders[spec.stage]({ userId, region, country });
        const list = spec.sorted(result.products || []);
        tabs[spec.stage] = list.length;

        await sink.row([`${spec.label} - Total: ${list.length}`]);
        if (list.length > 0) {
            await sink.row(spec.header);
            for (let i = 0; i < list.length; i += 1) {
                await sink.row(spec.cells(list[i]));
                if ((i + 1) % YIELD_EVERY_ROWS === 0) {
                    onProgress({ stage: spec.label, rowsDone: rowsDone + i + 1 });
                    await tickEvent(); // let BullMQ renew its lock
                }
            }
        } else {
            await sink.row(['No products in this tab.']);
        }
        await sink.blank();
        rowsDone += list.length;
        onProgress({ stage: spec.label, rowsDone });
    }
    return { rows: rowsDone, tabs };
};

module.exports = { buildYourProductsExport, normalizeParams, tabSpecs, MAX_PREAMBLE_ROWS };
