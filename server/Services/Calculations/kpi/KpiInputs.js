/**
 * KpiInputs — the compact inputs the tasks-logics.xlsx detectors need, built in
 * Analyse and carried on its message as `KpiInputs`.
 *
 * Built only for accounts with a wave enabled (kpiGate), so every other account's
 * Analyse message and its cached copy are unchanged. Kept small on purpose: the
 * message is cached, and the raw documents (one FBA row per SKU, a removal line
 * per order) are reduced to what the rules read.
 *
 * Every date leaves here as an ISO string, because the message passes through the
 * page cache as JSON and the detectors must read it the same either way.
 */

const SuppressedListings = require('../../../models/products/SuppressedListingsModel.js');
const RemovalOrders = require('../../../models/inventory/RemovalOrdersModel.js');
const RemovalReceipt = require('../../../models/inventory/RemovalReceiptModel.js');
const { getAsinFinanceForWindow } = require('../../Finance/AsinFinanceWindowService.js');
const { getFBAReimbursementsData } = require('../../Finance/FBAReimbursementsService.js');
const logger = require('../../../utils/Logger.js');
const { shipmentDay } = require('../ShipmentValue.js');
const { SUPPRESSED_SALES_LOOKBACK_DAYS, FBA_FEE_MIN_SNAPSHOT_GAP_DAYS } = require('./KpiRules.js');
// The fee report has one row per SKU per store: only the account's own store counts.
const { isOwnStoreRow } = require('../../inventory/FeeReportStore.js');
const { freshInventoryReportOrNull } = require('../InventoryReportFreshness.js');

const iso = (value) => {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/**
 * FBA stock per ASIN, summed over its SKUs.
 * @param {Array} rows - FbaInventoryApiDetail documents (lean)
 * @returns {{fetchedAt: string|null, byAsin: Object}|null}
 */
function buildStock(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const byAsin = {};
    let newest = null;
    for (const row of rows) {
        if (!row || !row.asin) continue;
        const entry = byAsin[row.asin] || (byAsin[row.asin] = { fulfillable: 0, inbound: 0, total: 0, skus: [] });
        entry.fulfillable += Number(row.fulfillableQuantity) || 0;
        entry.inbound += (Number(row.inboundWorkingQuantity) || 0)
            + (Number(row.inboundShippedQuantity) || 0)
            + (Number(row.inboundReceivingQuantity) || 0);
        entry.total += Number(row.totalQuantity) || 0;
        if (row.sellerSku) entry.skus.push(row.sellerSku);
        const at = iso(row.fetchedAt || row.updatedAt);
        if (at && (!newest || at > newest)) newest = at;
    }
    return { fetchedAt: newest, byAsin };
}

/**
 * ASINs with a usable unit cost. A zero or blank entry is not a cost.
 * @param {Object} cogsData - CogsService.getCogs result
 * @returns {string[]|null} null when COGS could not be read at all
 */
function buildCogsAsins(cogsData) {
    if (!cogsData || cogsData.success !== true) return null;
    const values = cogsData.data?.cogsValues || {};
    return Object.keys(values).filter(asin => Number(values[asin]) > 0);
}

/**
 * Account Health Rating per report, oldest first. A report with no score is
 * kept as null so the detector can refuse to judge it.
 * @param {Array} history - loadV2History result
 */
function buildAhrHistory(history) {
    if (!Array.isArray(history)) return [];
    return history
        .map(doc => ({
            at: iso(doc?.createdAt),
            score: doc?.ahrScore === null || doc?.ahrScore === undefined || doc?.ahrScore === ''
                ? null
                : Number(doc.ahrScore)
        }))
        .filter(row => row.at)
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/**
 * Listings Amazon is hiding, newest report. "At risk" rows are still visible to
 * shoppers, so they are left out. An unreadable report is no report.
 * @param {Object|null} doc - SuppressedListings document (lean)
 */
function buildSuppressed(doc) {
    if (!doc || doc.unreadable) return null;
    return {
        createdAt: iso(doc.createdAt),
        items: (doc.items || [])
            .filter(item => item && item.asin && !item.isAtRisk)
            .map(item => ({
                sku: item.sku || '',
                asin: item.asin,
                status: item.status || '',
                reason: item.reason || '',
                issueDescription: item.issueDescription || ''
            }))
    };
}

/**
 * Removal order lines, newest report. An unreadable report is no report.
 * @param {Object|null} doc - RemovalOrders document (lean)
 */
function buildRemovals(doc) {
    if (!doc || doc.unreadable) return null;
    return {
        createdAt: iso(doc.createdAt),
        lines: (doc.lines || [])
            .filter(line => line && line.orderId)
            .map(line => ({
                orderId: line.orderId,
                orderType: line.orderType || '',
                orderStatus: line.orderStatus || '',
                requestDate: line.requestDate || '',
                lastUpdatedDate: line.lastUpdatedDate || '',
                sku: line.sku || '',
                requestedQuantity: Number(line.requestedQuantity) || 0,
                shippedQuantity: Number(line.shippedQuantity) || 0,
                disposedQuantity: Number(line.disposedQuantity) || 0,
                cancelledQuantity: Number(line.cancelledQuantity) || 0,
                inProcessQuantity: Number(line.inProcessQuantity) || 0
            }))
    };
}

/**
 * Per-ASIN sales over the longer suppressed-listing lookback, only ASINs that
 * sold. null when there is nothing to read (the detector then falls back to the
 * dashboard window).
 * @param {Object} financeMap - getAsinFinanceForWindow result
 */
function buildSalesLookback(financeMap) {
    if (!financeMap || typeof financeMap !== 'object') return null;
    const out = {};
    for (const [asin, v] of Object.entries(financeMap)) {
        const sales = Number(v?.sales) || 0;
        const unitsSold = Number(v?.unitsSold) || 0;
        if (asin && (sales > 0 || unitsSold > 0)) out[asin] = { sales, unitsSold };
    }
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * Units Amazon already reimbursed against removal orders, keyed by order id then
 * SKU ('' when the row has no SKU). A removal reimbursement carries the removal
 * order id in `amazon_order_id`, so rows are matched on the ids in the removal
 * report rather than on Amazon's reason wording; customer order ids never collide
 * with removal order ids. Reversals are negative quantities and net off by summing.
 * @param {Object|null} reimbursementsDoc - getFBAReimbursementsData result
 * @param {Set<string>} removalOrderIds - order ids in the removal report
 * @returns {Object|null} null when the report could not be read
 */
function buildRemovalReimbursements(reimbursementsDoc, removalOrderIds = new Set()) {
    if (!reimbursementsDoc || !Array.isArray(reimbursementsDoc.data)) return null;
    const out = {};
    for (const row of reimbursementsDoc.data) {
        const orderId = String(row?.amazon_order_id || '').trim();
        if (!orderId || !removalOrderIds.has(orderId)) continue;
        const qty = Number(row?.quantity_reimbursed_total) || 0;
        if (qty === 0) continue;
        const sku = String(row?.sku || '').trim();
        const bySku = out[orderId] || (out[orderId] = {});
        bySku[sku] = (bySku[sku] || 0) + qty;
    }
    return out;
}

/**
 * The seller's answers to "what arrived from this removal order". null when they
 * could not be read, so the removal rule is held rather than re-asking.
 * @param {Array|null} docs - RemovalReceipt documents (lean)
 */
function buildRemovalReceipts(docs) {
    if (!Array.isArray(docs)) return null;
    return docs
        .filter(d => d && d.orderId)
        .map(d => ({
            orderId: d.orderId,
            sku: d.sku || '',
            shippedQuantity: Number(d.shippedQuantity) || 0,
            receivedQuantity: Number(d.receivedQuantity) || 0
        }));
}

// ════════════════════════════ Wave 2 / 3 inputs ════════════════════════════

const DAY_MS = 24 * 60 * 60 * 1000;
const shiftDayKey = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : null;
};

/**
 * Per-ASIN sessions and units over the windows the trend rules compare, summed in
 * Mongo so a 1,500-ASIN account's 74 daily documents never come into Node.
 * A day can have more than one document; the newest per day is used.
 *
 *   recent 14 days / the baseline before it (up to 60 days)  -> conversion, traffic
 *   recent 7 days / the 28 days before it                    -> sales drop
 *
 * @returns {Promise<Object|null>} null when there is no daily traffic data
 */
async function loadTrafficTrend(userId, country, region) {
    const BuyBoxData = require('../../../models/MCP/BuyBoxDataModel.js');
    const R = require('./KpiRules.js');
    const User = toObjectId(userId);
    const newestDoc = await BuyBoxData.findOne({ User, country, region, date: { $type: 'string' } })
        .sort({ date: -1 }).select('date').lean();
    const newestDate = newestDoc?.date ? String(newestDoc.date).slice(0, 10) : null;
    if (!newestDate) return null;

    const r14 = shiftDayKey(newestDate, -(R.TRAFFIC_RECENT_DAYS - 1));
    const b0 = shiftDayKey(r14, -R.TRAFFIC_BASELINE_DAYS);
    const r7 = shiftDayKey(newestDate, -(R.SALES_RECENT_DAYS - 1));
    const p28 = shiftDayKey(r7, -R.SALES_BASELINE_DAYS);
    const r30 = shiftDayKey(newestDate, -(R.TRAFFIC_MIX_DAYS - 1));
    const from = [b0, p28, r30].sort()[0];

    const perDay = [
        { $match: { User, country, region, date: { $gte: from, $lte: newestDate } } },
        { $sort: { date: 1, createdAt: -1 } },
        { $group: { _id: '$date', rows: { $first: '$asinBuyBoxData' } } }
    ];
    const r14End = shiftDayKey(newestDate, 1);

    // Event days (Prime Day, deal days): an account selling over EVENT_DAY_MULTIPLE x
    // its median day. Left out of every window, or a baseline holding one makes the
    // ordinary weeks after it read as drops (seen: 1,415 units on a ~150-unit-a-day
    // account turned 7 products into false "sales drops").
    const dayTotals = await BuyBoxData.aggregate([
        ...perDay,
        { $project: { units: { $sum: { $ifNull: ['$rows.unitsOrdered', []] } } } }
    ]).allowDiskUse(true);
    const sortedUnits = dayTotals.map(d => d.units || 0).sort((a, b) => a - b);
    const median = sortedUnits.length ? sortedUnits[Math.floor(sortedUnits.length / 2)] : 0;
    const eventDays = median > 0
        ? dayTotals.filter(d => (d.units || 0) > median * R.EVENT_DAY_MULTIPLE).map(d => String(d._id))
        : [];
    const usableDays = dayTotals.map(d => String(d._id)).filter(d => !eventDays.includes(d));
    const countIn = (lo, hiExclusive) => usableDays.filter(d => d >= lo && d < hiExclusive).length;
    const days = {
        recent14: countIn(r14, r14End),
        baseline: countIn(b0, r14),
        recent7: countIn(r7, r14End),
        prior28: countIn(p28, r7),
        recent30: countIn(r30, r14End)
    };

    const sumIf = (lo, hi, field) => ({ $sum: { $cond: [{ $and: [{ $gte: ['$day', lo] }, { $lt: ['$day', hi] }] }, { $ifNull: [field, 0] }, 0] } });
    const rows = await BuyBoxData.aggregate([
        ...perDay,
        { $match: { _id: { $nin: eventDays } } },
        { $unwind: '$rows' },
        { $project: { day: '$_id', asin: '$rows.childAsin', sessions: '$rows.sessions', units: '$rows.unitsOrdered', orders: '$rows.totalOrderItems' } },
        { $match: { asin: { $nin: [null, ''] } } },
        {
            $group: {
                _id: '$asin',
                rs: sumIf(r14, r14End, '$sessions'),
                ru: sumIf(r14, r14End, '$units'),
                bs: sumIf(b0, r14, '$sessions'),
                bu: sumIf(b0, r14, '$units'),
                u7: sumIf(r7, r14End, '$units'),
                u28: sumIf(p28, r7, '$units'),
                s30: sumIf(r30, r14End, '$sessions'),
                u30: sumIf(r30, r14End, '$units'),
                o30: sumIf(r30, r14End, '$orders')
            }
        }
    ]).allowDiskUse(true);

    const byAsin = {};
    for (const r of rows) byAsin[r._id] = { rs: r.rs, ru: r.ru, bs: r.bs, bu: r.bu, u7: r.u7, u28: r.u28, s30: r.s30, u30: r.u30, o30: r.o30 };

    // Data fault guard: the newest day matching another of the seller's marketplaces
    // exactly (same products, sessions and units) is a copy, not two real markets.
    let sameAsMarketplace = null;
    try {
        const signatures = await BuyBoxData.aggregate([
            { $match: { User, date: newestDate } },
            { $sort: { createdAt: -1 } },
            { $group: { _id: { country: '$country', region: '$region' }, rows: { $first: '$asinBuyBoxData' } } },
            { $project: {
                n: { $size: { $ifNull: ['$rows', []] } },
                sessions: { $sum: { $ifNull: ['$rows.sessions', []] } },
                units: { $sum: { $ifNull: ['$rows.unitsOrdered', []] } }
            } }
        ]);
        const own = signatures.find(x => x._id.country === country && x._id.region === region);
        const twin = own && own.sessions > 0 && signatures.find(x => !(x._id.country === country && x._id.region === region)
            && x.n === own.n && x.sessions === own.sessions && x.units === own.units);
        if (twin) sameAsMarketplace = `${twin._id.country}-${twin._id.region}`;
    } catch (_) { /* a failed comparison is no finding */ }

    return {
        newestDate,
        sameAsMarketplace,
        recent14Days: days.recent14,
        baselineDays: days.baseline,
        recent7Days: days.recent7,
        prior28Days: days.prior28,
        recent30Days: days.recent30,
        eventDays,
        byAsin
    };
}

/**
 * Lost and damaged ledger events Amazon has not reconciled yet (neither found nor
 * reimbursed: Amazon's own unreconciled quantity), from the newest ledger-detail
 * fetch, inside the 60-day claim window. Read in Mongo, Adjustments only.
 * @returns {Promise<{fetchedAt: Date, events: Array}|null>} null when no ledger fetch exists
 */
async function loadLostDamagedEvents(userId, country, region, now = new Date()) {
    const LedgerDetailViewItem = require('../../../models/finance/LedgerDetailViewItemModel.js');
    const R = require('./KpiRules.js');
    const User = toObjectId(userId);
    const reasons = [...R.LOST_REASON_CODES, ...R.DAMAGED_REASON_CODES];
    let newest;
    let rows;
    // Central fetch (ESF_SHARED_REFUNDS=owner): the same query on Refunzo's report when it has one.
    const owner = await require('../../Platform/OwnerRefunds.js').latestItems(User, country, region, 'ledger_detail');
    if (owner) {
        newest = { batchId: owner.batchId, createdAt: owner.createdAt };
        const wanted = new Set(reasons);
        rows = owner.items.filter((it) => it.event_type === 'Adjustments' && wanted.has(it.reason)
            && it.unreconciled_quantity !== undefined && !['0', '', null, '-0'].includes(it.unreconciled_quantity));
    } else {
        newest = await LedgerDetailViewItem.findOne({ User, country, region })
            .sort({ createdAt: -1 }).select('batchId createdAt').lean();
        if (!newest) return null;
        rows = await LedgerDetailViewItem.find({
            User, country, region, batchId: newest.batchId,
            event_type: 'Adjustments',
            reason: { $in: reasons },
            unreconciled_quantity: { $nin: ['0', '', null, '-0'] }
        }).select('date_and_time reference_id fnsku asin msku reason unreconciled_quantity').lean();
    }
    const oldest = now.getTime() - R.LOST_DAMAGED_CLAIM_DAYS * R.DAY_MS;
    const events = [];
    for (const row of rows) {
        const at = Date.parse(row.date_and_time || '');
        const units = Math.abs(Number(row.unreconciled_quantity) || 0);
        if (!Number.isFinite(at) || at < oldest || units <= 0) continue;
        events.push({
            at: new Date(at).toISOString(),
            referenceId: row.reference_id || '',
            asin: row.asin || '',
            fnsku: row.fnsku || '',
            sku: row.msku || '',
            kind: R.LOST_REASON_CODES.includes(row.reason) ? 'lost' : 'damaged',
            units
        });
    }
    return { fetchedAt: newest.createdAt, events };
}

/**
 * What "refund given, item not returned" needs: refunds in the claim window, the
 * orders a return was seen for, and the orders Amazon already reimbursed.
 */
function buildRefundCheck(refunds, returnsDoc, reimbursementsDoc) {
    if (!Array.isArray(refunds)) return null;
    const returnedOrders = new Set();
    for (const l of returnsDoc?.lines || []) if (l?.orderId) returnedOrders.add(String(l.orderId).trim());
    const reimbursedOrders = new Set();
    for (const r of reimbursementsDoc?.data || []) if (r?.amazon_order_id) reimbursedOrders.add(String(r.amazon_order_id).trim());
    return {
        refunds,
        returnedOrders,
        reimbursedOrders,
        returnsFetchedAt: returnsDoc && !returnsDoc.unreadable ? returnsDoc.createdAt : null,
        returnsWindowStart: returnsDoc?.windowStart || null,
        reimbursementsRead: !!reimbursementsDoc
    };
}

/**
 * Closed inbound shipments (the fetch keeps only CLOSED, updated in the last 30
 * days) with lines received short, plus the inbound reimbursements by FNSKU.
 */
function buildInboundShortage(shipmentDoc, reimbursementsDoc) {
    if (!shipmentDoc) return null;
    const shipments = [];
    for (const s of shipmentDoc.shipmentData || []) {
        const lines = [];
        // Lines Amazon received MORE of than the shipment listed (often the same product filed under a second
        // SKU, e.g. the stickerless one). They offset a short line of the same product in openInboundShortages.
        const surplus = [];
        for (const item of s.itemDetails || []) {
            const received = parseInt(item.QuantityReceived, 10) || 0;
            const shipped = parseInt(item.QuantityShipped, 10) || 0;
            const short = shipped - received;
            const sku = String(item.SellerSKU || '').trim();
            const fnsku = String(item.FulfillmentNetworkSKU || '').trim();
            if (short > 0) lines.push({ sku, fnsku, short, received });
            else if (short < 0) surplus.push({ sku, fnsku, units: -short });
        }
        if (lines.length > 0) {
            shipments.push({
                shipmentId: s.shipmentId || '',
                shipmentName: s.shipmentName || '',
                shipmentDate: s.shipmentDate ? new Date(s.shipmentDate).toISOString() : null,
                // The day it was created, read from the name the way the marketplace writes it
                shipmentDay: shipmentDay(s.shipmentName, shipmentDoc.country, s.shipmentDate),
                lines,
                surplus
            });
        }
    }
    const reimbursedByFnsku = {};
    // The same units with the day Amazon paid them: a payment can only be for a shipment that already existed.
    const reimbursedEvents = {};
    for (const row of reimbursementsDoc?.data || []) {
        const reason = String(row?.reason || '').toLowerCase();
        if (reason !== 'lost_inbound' && reason !== 'damaged_inbound') continue;
        const fnsku = String(row.fnsku || '').trim();
        const units = Number(String(row.quantity_reimbursed_total ?? '0').replace(/[^0-9.-]/g, '')) || 0;
        if (fnsku && units > 0) {
            reimbursedByFnsku[fnsku] = (reimbursedByFnsku[fnsku] || 0) + units;
            const at = Date.parse(row.approval_date || '');
            (reimbursedEvents[fnsku] = reimbursedEvents[fnsku] || []).push({
                units,
                day: Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null
            });
        }
    }
    return { fetchedAt: shipmentDoc.createdAt, shipments, reimbursedByFnsku, reimbursedEvents, reimbursementsRead: !!reimbursementsDoc };
}

/**
 * Amazon's estimated fee per unit by FNSKU, read the way the Reimbursement page reads it (ledger
 * summary first, then the account's own store in the fee-estimate report). Plain object.
 */
async function loadShipmentFees(userId, country, region) {
    const { getLedgerSummaryViewData } = require('../../Finance/LedgerSummaryViewService.js');
    const { getProductWiseFBAData } = require('../../inventory/ProductWiseFBADataService.js');
    const { ownStoreRows } = require('../../inventory/FeeReportStore.js');
    const { feeByFnsku } = require('../ShipmentValue.js');
    const [ledger, feeReport] = await Promise.all([
        getLedgerSummaryViewData(userId, country, region),
        getProductWiseFBAData(userId, country, region)
    ]);
    return Object.fromEntries(feeByFnsku(ledger?.data, ownStoreRows(feeReport?.fbaData, country)));
}

/**
 * Daily ad spend and daily total sales for the last 60 days ending on the newest
 * day both have, for the TACoS trend. Spend from the per-day ads documents, sales
 * from DailySkuFinance.
 */
async function loadTacosSeries(userId, country, region, now = new Date()) {
    const GetDateWisePPCspendModel = require('../../../models/amazon-ads/GetDateWisePPCspendModel.js');
    const DailySkuFinance = require('../../../models/finance/DailySkuFinanceModel.js');
    const since = new Date(now.getTime() - 70 * DAY_MS).toISOString().slice(0, 10);
    const [spendRows, salesRows] = await Promise.all([
        GetDateWisePPCspendModel.costByDaySince(userId, country, region, since),
        DailySkuFinance.aggregate([
            { $match: { User: toObjectId(userId), country, region, date: { $gte: since } } },
            { $group: { _id: '$date', sales: { $sum: { $ifNull: ['$productSales', 0] } } } }
        ])
    ]);
    if (spendRows.length === 0 || salesRows.length === 0) return null;
    const spendByDay = Object.fromEntries(spendRows.map(r => [String(r._id).slice(0, 10), r.cost]));
    const salesByDay = Object.fromEntries(salesRows.map(r => [String(r._id).slice(0, 10), r.sales]));
    const newestSpend = Object.keys(spendByDay).sort().pop();
    const newestSales = Object.keys(salesByDay).sort().pop();
    return { newestDate: newestSpend < newestSales ? newestSpend : newestSales, spendByDay, salesByDay };
}

/**
 * Newest weekly listing scrape and the one closest to 30 days before it, reduced to
 * rating and rating count per ASIN.
 */
async function loadReviewSnapshots(userId, country, region, now = new Date()) {
    const NumberOfProductReviews = require('../../../models/seller-performance/NumberOfProductReviewsModel.js');
    const R = require('./KpiRules.js');
    const docs = await NumberOfProductReviews.find({
        User: toObjectId(userId), country, region,
        createdAt: { $gte: new Date(now.getTime() - (R.RATING_COMPARE_MAX_DAYS + R.REVIEW_SCRAPE_MAX_AGE_DAYS) * DAY_MS) }
    })
        .select({ createdAt: 1, 'Products.asin': 1, 'Products.product_star_ratings': 1, 'Products.product_num_ratings': 1 })
        .sort({ createdAt: -1 })
        .lean();
    if (docs.length === 0) return null;
    const reduce = (doc) => {
        const byAsin = {};
        for (const p of doc.Products || []) {
            if (!p?.asin) continue;
            const rating = toNum(p.product_star_ratings);
            const count = toNum(p.product_num_ratings);
            byAsin[p.asin] = { rating: rating === null ? null : Math.round(rating * 10) / 10, count: count === null ? null : Math.round(count) };
        }
        return { at: iso(doc.createdAt), byAsin };
    };
    const newest = docs[0];
    const target = new Date(newest.createdAt).getTime() - 30 * DAY_MS;
    const older = docs
        .filter(d => {
            const gap = (new Date(newest.createdAt).getTime() - new Date(d.createdAt).getTime()) / DAY_MS;
            return gap >= R.RATING_COMPARE_MIN_DAYS && gap <= R.RATING_COMPARE_MAX_DAYS;
        })
        .sort((a, b) => Math.abs(new Date(a.createdAt) - target) - Math.abs(new Date(b.createdAt) - target))[0];
    return { newest: reduce(newest), older: older ? reduce(older) : null };
}

/** Restock report rows, numbers parsed (the report stores them as strings). */
function buildRestock(doc) {
    if (!doc) return null;
    return {
        createdAt: iso(doc.createdAt),
        rows: (doc.Products || [])
            .filter(p => p && p.asin)
            .map(p => ({
                asin: p.asin,
                sku: p.merchantSku || '',
                available: toNum(p.available) || 0,
                inbound: toNum(p.inbound) || 0,
                unitsSold30: toNum(p.unitsSoldLast30Days) || 0,
                price: toNum(p.price) || 0
            }))
    };
}

/** Low-inventory-fee columns of the planning report (null where Amazon sent none). */
function buildPlanning(doc) {
    if (!doc) return null;
    return {
        createdAt: iso(doc.createdAt),
        headers: Array.isArray(doc.headers) ? doc.headers : [],
        rows: (doc.data || [])
            .filter(r => r && r.asin)
            .map(r => ({
                asin: r.asin,
                short: toNum(r.historical_days_of_supply_short),
                long: toNum(r.historical_days_of_supply_long),
                feeApplied: r.low_inventory_level_fee_applied ?? null,
                exempt: r.low_inventory_level_fee_exempt ?? null
            }))
    };
}

/** One batch of report rows -> { asin, sizeTier, fee, productGroup } per SKU, own store only. */
function buildFeeSnapshot(items, country) {
    const FEE_COLUMNS = ['expected-fulfillment-fee-per-unit', 'expected-domestic-fulfilment-fee-per-unit', 'estimated-pick-pack-fee-per-unit'];
    const rows = Array.isArray(items) ? items : [];
    const flags = rows.map((r) => isOwnStoreRow(r, country));
    // Rows that say which store they are for are filtered; rows that do not are kept only when
    // no row in the batch says (a batch with store information never mixes the two).
    const batchHasStoreInfo = flags.some((f) => f !== null);
    const bySku = {};
    rows.forEach((item, i) => {
        if (!item.sku) return;
        if (batchHasStoreInfo ? flags[i] !== true : false) return;
        const feeKey = FEE_COLUMNS.find((k) => toNum(item[k]) !== null);
        bySku[item.sku] = {
            asin: item.asin || '',
            sizeTier: String(item['product-size-tier'] || '').trim(),
            fee: feeKey ? toNum(item[feeKey]) : null,
            productGroup: String(item['product-group'] || '').trim()
        };
    });
    return bySku;
}

/**
 * The newest batch and the newest batch at least `minGapDays` older than it. Two batches saved
 * on the same day are one report fetched twice, not a week apart.
 * @param {Array<{_id, at: Date}>} batches newest first
 */
function pickFeeBatches(batches, minGapDays = FBA_FEE_MIN_SNAPSHOT_GAP_DAYS) {
    if (!Array.isArray(batches) || batches.length === 0) return { newest: null, previous: null };
    const newest = batches[0];
    const limit = new Date(newest.at).getTime() - minGapDays * DAY_MS;
    const previous = batches.slice(1).find((b) => new Date(b.at).getTime() <= limit) || null;
    return { newest, previous };
}

/**
 * The newest weekly fee-estimate snapshot and the one before it (own store only).
 */
async function loadFbaFeeSnapshots(userId, country, region) {
    const ProductWiseFBADataItem = require('../../../models/inventory/ProductWiseFBADataItemModel.js');
    const filter = { userId: toObjectId(userId), country, region };
    const batches = await ProductWiseFBADataItem.aggregate([
        { $match: filter },
        { $group: { _id: '$batchId', at: { $max: '$createdAt' } } },
        { $sort: { at: -1 } },
        { $limit: 6 }
    ]);
    if (batches.length === 0) return null;
    const { newest, previous } = pickFeeBatches(batches);
    const snapshot = async (batch) => {
        const items = await ProductWiseFBADataItem.find({ batchId: batch._id }).lean();
        return { at: iso(batch.at), bySku: buildFeeSnapshot(items, country) };
    };
    return {
        newest: await snapshot(newest),
        previous: previous ? await snapshot(previous) : null
    };
}

/**
 * The two newest weekly brand-offer checks, plus the sellers the brand owner has
 * marked as authorised. Compact: seller IDs per ASIN.
 */
async function loadBrandOffers(userId, country, region) {
    const BrandOfferSnapshot = require('../../../models/products/BrandOfferSnapshotModel.js');
    const AuthorizedReseller = require('../../../models/products/AuthorizedResellerModel.js');
    const User = toObjectId(userId);
    const [docs, authorized] = await Promise.all([
        BrandOfferSnapshot.find({ User, country, region }).sort({ createdAt: -1 }).limit(2).lean(),
        AuthorizedReseller.find({ User, country, region }).select('sellerId').lean()
    ]);
    if (docs.length === 0) return null;
    const reduce = (doc) => ({
        at: iso(doc.createdAt),
        sellerIdsReturned: !!doc.sellerIdsReturned,
        byAsin: Object.fromEntries((doc.items || []).map(i => [i.asin, { sellerIds: i.sellerIds || [], error: i.error || '' }]))
    });
    return {
        newest: reduce(docs[0]),
        previous: docs[1] ? reduce(docs[1]) : null,
        authorized: authorized.map(a => a.sellerId)
    };
}

/** The V2 report's invoice defect fields, keeping "never read" apart from "blank". */
function buildInvoice(v2Data) {
    if (!v2Data) return null;
    if (!Object.prototype.hasOwnProperty.call(v2Data, 'invoiceDefectRateStatus')) return {};
    return { invoiceDefectRateStatus: v2Data.invoiceDefectRateStatus, invoiceDefectRatePct: v2Data.invoiceDefectRatePct ?? null };
}

const toObjectId = (id) => {
    const mongoose = require('mongoose');
    return typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id;
};

/**
 * Pure: raw documents -> KpiInputs.
 */
function buildKpiInputs({ waves = [], fbaInventoryDetailData, cogsData, v2History, suppressedDoc, removalDoc, salesLookback, reimbursementsDoc, receiptDocs }) {
    const removals = buildRemovals(removalDoc);
    const removalOrderIds = new Set((removals?.lines || []).map(line => String(line.orderId).trim()));
    return {
        waves,
        stock: buildStock(fbaInventoryDetailData),
        cogsAsins: buildCogsAsins(cogsData),
        ahrHistory: buildAhrHistory(v2History),
        suppressed: buildSuppressed(suppressedDoc),
        removals,
        salesLookback: buildSalesLookback(salesLookback),
        removalReimbursements: buildRemovalReimbursements(reimbursementsDoc, removalOrderIds),
        removalReceipts: buildRemovalReceipts(receiptDocs)
    };
}

/**
 * Analyse's entry point. Reuses what fetchAllDataModels already read and adds the
 * two reports nothing else loads. A failed read leaves that input null (= not
 * arrived), never empty (= nothing wrong).
 *
 * @param {Object} params
 * @param {number[]} params.waves - enabled waves (kpiGate)
 * @param {Object} params.allData - fetchAllDataModels result
 */
async function loadKpiInputs({ userId, country, region, waves, allData, now = new Date() }) {
    const unavailable = (name) => (error) => {
        logger.warn(`[KpiInputs] ${name} unavailable`, { userId, country, region, error: error.message });
        return null;
    };
    const latest = (Model, name) => Model.findOne({ User: userId, country, region })
        .sort({ createdAt: -1 })
        .lean()
        .catch(unavailable(name));

    // The suppressed-listing rule looks back further than the dashboard window:
    // the N days ending yesterday (UTC).
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const start = new Date(end.getTime() - (SUPPRESSED_SALES_LOOKBACK_DAYS - 1) * 24 * 60 * 60 * 1000);

    const [suppressedDoc, removalDoc, salesLookback, reimbursementsDoc, receiptDocs] = await Promise.all([
        latest(SuppressedListings, 'Suppressed listings'),
        latest(RemovalOrders, 'Removal orders'),
        Promise.resolve()
            .then(() => getAsinFinanceForWindow(userId, country, region, start, end))
            .catch(unavailable('Sales lookback')),
        Promise.resolve()
            .then(() => getFBAReimbursementsData(userId, country, region))
            .catch(unavailable('FBA reimbursements')),
        Promise.resolve()
            .then(() => RemovalReceipt.find({ User: userId, country, region }).lean())
            .catch(unavailable('Removal receipts'))
    ]);
    const R = require('./KpiRules.js');
    const DAY = 24 * 60 * 60 * 1000;
    const [refunds, returnsForRefunds] = await Promise.all([
        require('../../../models/finance/RefundOrderModel.js')
            .find({ User: toObjectId(userId), country, region, refundDate: { $gte: new Date(now.getTime() - R.REFUND_CLAIM_TO_DAYS * DAY), $lte: new Date(now.getTime() - R.REFUND_CLAIM_FROM_DAYS * DAY) } })
            .select('orderId sku asin refundDate amount units').lean()
            .catch(unavailable('Refund orders')),
        require('../../../models/inventory/CustomerReturnsModel.js')
            .findOne({ User: toObjectId(userId), country, region }).sort({ createdAt: -1 })
            .select('createdAt windowStart unreadable lines.orderId lines.sku').lean()
            .catch(unavailable('Customer returns'))
    ]);
    const [lostDamaged, shipmentDoc, shipmentFees] = await Promise.all([
        Promise.resolve().then(() => loadLostDamagedEvents(userId, country, region, now)).catch(unavailable('Ledger detail')),
        Promise.resolve()
            .then(() => require('../../../models/inventory/ShipmentModel.js').findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean())
            .catch(unavailable('Inbound shipments')),
        Promise.resolve().then(() => loadShipmentFees(userId, country, region)).catch(unavailable('Shipment fees'))
    ]);

    const inputs = buildKpiInputs({
        waves,
        fbaInventoryDetailData: allData?.fbaInventoryDetailData,
        cogsData: allData?.cogsData,
        v2History: allData?.v2History,
        suppressedDoc,
        removalDoc,
        salesLookback,
        reimbursementsDoc,
        receiptDocs
    });
    inputs.lostDamaged = lostDamaged;
    inputs.refundCheck = buildRefundCheck(refunds, returnsForRefunds, reimbursementsDoc);
    inputs.inboundShortage = buildInboundShortage(shipmentDoc, reimbursementsDoc);
    // Fee per unit by FNSKU, so a short unit is valued like the Reimbursement page values it.
    if (inputs.inboundShortage) inputs.inboundShortage.feeByFnsku = shipmentFees || {};

    // Reimbursement tasks from Refunzo's findings (ESF_REFUNZO_TASKS). null = Refunzo could not be asked.
    const Refunzo = require('../../Platform/RefunzoReimbursements.js');
    if (Refunzo.tasksEnabled()) {
        const [found, uses] = await Promise.all([
            Promise.resolve().then(() => Refunzo.forTasks(userId, country)).catch(unavailable('Refunzo reimbursements')),
            Promise.resolve().then(() => Refunzo.usesRefunzo(userId)).catch(() => false)
        ]);
        inputs.refunzo = found ? { ...found, usesRefunzo: Boolean(uses) } : null;
    }

    // Wave 2: trends and coverage. Each load fails to null on its own.
    if (waves.includes(2)) {
        const [traffic, tacos, reviews] = await Promise.all([
            Promise.resolve().then(() => loadTrafficTrend(userId, country, region)).catch(unavailable('Traffic trend')),
            Promise.resolve().then(() => loadTacosSeries(userId, country, region, now)).catch(unavailable('TACoS series')),
            Promise.resolve().then(() => loadReviewSnapshots(userId, country, region, now)).catch(unavailable('Review snapshots'))
        ]);
        Object.assign(inputs, {
            traffic,
            tacos,
            reviews,
            restock: buildRestock(freshInventoryReportOrNull(allData?.restockInventoryRecommendationsData, 'Restock recommendations (KPI)', { userId, country, region }, now))
        });
    }

    // Wave 3: inputs that needed pipeline work first.
    if (waves.includes(3)) {
        const [fbaFees, brandOffers] = await Promise.all([
            Promise.resolve().then(() => loadFbaFeeSnapshots(userId, country, region)).catch(unavailable('FBA fee snapshots')),
            Promise.resolve().then(() => loadBrandOffers(userId, country, region)).catch(unavailable('Brand offers'))
        ]);
        const changeSince = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
        const [changeEvents, ourFixes] = await Promise.all([
            require('../../../models/products/ListingChangeEventModel.js')
                .find({ User: toObjectId(userId), country, region, createdAt: { $gte: changeSince } }).lean()
                .catch(unavailable('Listing changes')),
            require('../../../models/system/ListingFixStatusModel.js')
                .find({ userId: toObjectId(userId), country, region, fixedAt: { $gte: new Date(changeSince.getTime() - 3 * 24 * 60 * 60 * 1000) } })
                .select('asin sku attribute fixedAt').lean()
                .catch(() => [])
        ]);
        const weeklySignals = await require('../../../models/products/WeeklySignalsModel.js')
            .findOne({ User: toObjectId(userId), country, region, createdAt: { $gte: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000) } })
            .sort({ createdAt: -1 }).lean()
            .catch(unavailable('Weekly signals'));
        const returnsDoc = await require('../../../models/inventory/CustomerReturnsModel.js')
            .findOne({ User: toObjectId(userId), country, region })
            .sort({ createdAt: -1 }).lean()
            .catch(unavailable('Customer returns'));
        Object.assign(inputs, {
            fbaFees,
            brandOffers,
            weeklySignals: weeklySignals || null,
            listingChanges: Array.isArray(changeEvents) ? { events: changeEvents, ourFixes: ourFixes || [] } : null,
            // Units shipped over the last 90 days, only where the fee thresholds apply.
            shipped90: require('./ReturnThresholds.js').hasThresholds(country)
                ? await Promise.resolve()
                    .then(() => getAsinFinanceForWindow(userId, country, region, new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000), new Date(now.getTime() - 24 * 60 * 60 * 1000)))
                    .catch(unavailable('Units shipped (90 days)'))
                : null,
            returns: returnsDoc ? { fetchedAt: returnsDoc.createdAt, unreadable: !!returnsDoc.unreadable, lines: returnsDoc.lines || [] } : null,
            planning: buildPlanning(freshInventoryReportOrNull(allData?.inventoryPlanningData, 'Inventory planning (KPI)', { userId, country, region }, now)),
            invoice: buildInvoice(allData?.v2Data)
        });
    }

    return inputs;
}

module.exports = {
    buildRefundCheck,
    buildInboundShortage,
    buildKpiInputs,
    loadKpiInputs,
    loadTrafficTrend,
    loadTacosSeries,
    loadReviewSnapshots,
    loadFbaFeeSnapshots,
    buildFeeSnapshot,
    pickFeeBatches,
    loadBrandOffers,
    buildRestock,
    buildPlanning,
    buildInvoice,
    buildStock,
    buildCogsAsins,
    buildAhrHistory,
    buildSuppressed,
    buildRemovals,
    buildSalesLookback,
    buildRemovalReimbursements,
    buildRemovalReceipts
};
