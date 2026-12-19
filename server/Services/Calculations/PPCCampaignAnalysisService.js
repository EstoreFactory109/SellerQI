/**
 * PPC Campaign Analysis Service
 * 
 * Provides lightweight, paginated data for the Campaign Audit page tabs.
 * Each function queries only the specific MongoDB collections needed,
 * avoiding the full Analyse pipeline.
 */

const mongoose = require('mongoose');
const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel');
const IssueSummary = require('../../models/system/IssueSummaryModel');
const adsKeywordsPerformanceModel = require('../../models/amazon-ads/adsKeywordsPerformanceModel');
const SearchTerms = require('../../models/amazon-ads/SearchTermsModel');
const Campaign = require('../../models/amazon-ads/CampaignModel');
const NegativeKeywords = require('../../models/amazon-ads/NegetiveKeywords');
const AdsGroup = require('../../models/amazon-ads/adsgroupModel');
const Keyword = require('../../models/amazon-ads/keywordModel');
const ProductWiseSponsoredAdsItem = require('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel');
const SalesOnlyMetrics = require('../../models/MCP/SalesOnlyMetricsModel');
const DailySkuFinance = require('../../models/finance/DailySkuFinanceModel');
const logger = require('../../utils/Logger');
const { getAdsReportDateRange } = require('../../utils/reportDateRange');
const { getCurrencyCode } = require('../../utils/marketplaceCurrency');
const { loadLatestSnapshotDoc, loadKeywordSnapshot } = require('../../utils/ppcSnapshotLoader');
// One rule for the wasted-keyword / zero-sale-term / migration tabs and the tasks.
const { settleCutoffDay, buildNegatedIndex } = require('./AdsSignals.js');
const { KEYWORD_MIN_CLICKS, SEARCH_TERM_MIN_CLICKS } = require('./TaskRules.js');

/**
 * Parse YYYY-MM-DD-like input as a local date range.
 * Returns inclusive [startOfDay, endOfDay] Date objects.
 */
const buildInclusiveDateRange = (startDate, endDate) => {
    if (!startDate || !endDate) return null;

    const parseDateInput = (value) => {
        if (value instanceof Date) return new Date(value.getTime());
        if (typeof value !== 'string') return null;

        // Prefer local parsing for date-only strings to avoid UTC drift.
        const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        if (dateOnly) {
            const [, y, m, d] = dateOnly;
            return new Date(Number(y), Number(m) - 1, Number(d));
        }

        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    };

    const start = parseDateInput(startDate);
    const end = parseDateInput(endDate);
    if (!start || !end) return null;

    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    return { start, end };
};

const isInInclusiveRange = (value, range) => {
    if (!range) return true;
    if (!value) return true;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return true;
    return parsed >= range.start && parsed <= range.end;
};

/**
 * ProductWiseSponsoredAdsItem stores `date` as String (YYYY-MM-DD).
 * MongoDB must filter with string bounds — comparing that field to BSON Date matches nothing.
 */
const toYyyyMmDd = (value) => {
    if (value == null || value === '') return null;
    if (typeof value === 'string') {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        const y = value.getFullYear();
        const mo = String(value.getMonth() + 1).padStart(2, '0');
        const d = String(value.getDate()).padStart(2, '0');
        return `${y}-${mo}-${d}`;
    }
    return null;
};

/**
 * Helper to create pagination metadata
 */
const createPaginationMeta = (page, limit, totalItems) => {
    const totalPages = Math.ceil(totalItems / limit);
    return {
        page,
        limit,
        totalItems,
        totalPages,
        hasMore: page < totalPages
    };
};

/**
 * Resolves a Mongo $match stage for collections that store one day per document
 * inside an array field (adsKeywordsPerformance.keywordsData, SearchTerms.searchTermData).
 *
 * Tries the per-day window first ({metricDate: {$gte,$lte}}). If no per-day docs
 * exist for the window, falls back to the latest legacy doc (no metricDate) so
 * users who haven't been migrated still see something.
 *
 * Returns `null` when the user has no data at all.
 */
const resolveDailyOrLegacyMatch = async (Model, baseMatch, startStr, endStr) => {
    const dailyQuery = {
        ...baseMatch,
        metricDate: { $exists: true, $type: 'string', $ne: null },
    };
    if (startStr && endStr) {
        dailyQuery.metricDate = { $gte: startStr, $lte: endStr };
    }

    const hasDaily = await Model.exists(dailyQuery);
    if (hasDaily) return dailyQuery;

    const legacy = await Model.findOne({
        ...baseMatch,
        $or: [{ metricDate: { $exists: false } }, { metricDate: null }],
    })
        .sort({ createdAt: -1 })
        .select('_id')
        .lean();

    if (!legacy) return null;
    return { ...baseMatch, _id: legacy._id };
};

/**
 * Default 30-day string window (the last settled marketplace day −29 … that day) when no range is
 * passed. Same window the ads pipeline fetches and PPCMetrics.rollupLastDays reads — it used to be
 * a 31-day UTC window, so KPI boxes and the dashboard disagreed by a day at either end. It ends on
 * the last SETTLED day (utils/marketplaceTimezone adsSettledYesterdayStr): ads data for the day
 * that just ended is partial for its first hours, so it is not counted until it has settled.
 */
const defaultReportWindowStrings = (country) => {
    const { startDate, endDate } = getAdsReportDateRange(30, country);
    return { startStr: startDate, endStr: endDate };
};

/**
 * Resolve the (startDate, endDate) window for the KPI summary.
 * - If both dates are provided (YYYY-MM-DD), they're used as-is.
 * - Otherwise we fall back to the production default: 30 days ending on the marketplace's yesterday.
 */
const resolveKpiDateRange = (startDate, endDate, country) => {
    const norm = (v) => toYyyyMmDd(v);
    const s = norm(startDate);
    const e = norm(endDate);
    if (s && e) {
        const isCustom = s <= e;
        if (!isCustom) {
            // Caller passed start > end — swap to keep query valid; flag as custom.
            return { startDate: e, endDate: s, isCustom: true };
        }
        return { startDate: s, endDate: e, isCustom: true };
    }
    const { startStr, endStr } = defaultReportWindowStrings(country);
    return { startDate: startStr, endDate: endStr, isCustom: false };
};

/**
 * Aggregate PPC totals (sales / spend / units / impressions / clicks) over the
 * given date range — entirely in MongoDB.
 *
 * One `$match` on `metricDate` + one `$group` per collection. Output is at
 * most a single document. No per-day rows are pulled back into Node.
 */
const { mongoRound: roundHalfEven } = require('../../utils/mongoRound.js');
const ownerAdsOn = () => require('../Platform/OwnerAds.js').enabled();

const aggregatePpcTotals = async (userIdStr, country, region, startDate, endDate) => {
    if (ownerAdsOn()) {
        // Central fetch (ESF_SHARED_ADS=owner): the same sums over the days with Bid Bison's data.
        const docs = await PPCMetrics.findDailyDocs(userIdStr, country, region, startDate, endDate);
        if (!docs.length) {
            return { totalSales: 0, totalSpend: 0, totalImpressions: 0, totalClicks: 0, totalUnitsSoldClicks1d: 0, totalPurchases: 0, daysWithData: 0, minDate: null, maxDate: null };
        }
        const { preciseSum } = require('../../utils/preciseSum.js');
        const sum = (k) => preciseSum(docs.map((d) => d.summary?.[k] ?? 0));
        const dates = docs.map((d) => d.metricDate).sort();
        return {
            _id: null,
            totalSales: sum('totalSales'), totalSpend: sum('totalSpend'), totalImpressions: sum('totalImpressions'), totalClicks: sum('totalClicks'),
            totalUnitsSoldClicks1d: sum('totalUnitsSoldClicks1d'), totalPurchases: sum('totalPurchases'),
            daysWithData: docs.length, minDate: dates[0], maxDate: dates[dates.length - 1],
        };
    }
    const rows = await PPCMetrics.aggregate([
        {
            $match: {
                userId: userIdStr,
                country,
                region,
                metricDate: { $gte: startDate, $lte: endDate },
            },
        },
        {
            $group: {
                _id: null,
                totalSales: { $sum: { $ifNull: ['$summary.totalSales', 0] } },
                totalSpend: { $sum: { $ifNull: ['$summary.totalSpend', 0] } },
                totalImpressions: { $sum: { $ifNull: ['$summary.totalImpressions', 0] } },
                totalClicks: { $sum: { $ifNull: ['$summary.totalClicks', 0] } },
                totalUnitsSoldClicks1d: { $sum: { $ifNull: ['$summary.totalUnitsSoldClicks1d', 0] } },
                totalPurchases: { $sum: { $ifNull: ['$summary.totalPurchases', 0] } },
                daysWithData: { $sum: 1 },
                minDate: { $min: '$metricDate' },
                maxDate: { $max: '$metricDate' },
            },
        },
    ]);
    return rows && rows[0]
        ? rows[0]
        : {
              totalSales: 0,
              totalSpend: 0,
              totalImpressions: 0,
              totalClicks: 0,
              totalUnitsSoldClicks1d: 0,
              totalPurchases: 0,
              daysWithData: 0,
              minDate: null,
              maxDate: null,
          };
};

/**
 * Aggregate per-day PPC metrics for the selected window — drives the
 * "PPC Performance Over Time" chart. One row per calendar day, derived
 * fields (acos/ctr/cpc/roas) computed in-pipeline from the sums.
 *
 * Defensive: $group on metricDate so duplicate per-day docs (if any) sum
 * cleanly instead of getting overwritten.
 */
const aggregatePpcDaily = async (userIdStr, country, region, startDate, endDate) => {
    if (ownerAdsOn()) {
        // Central fetch (ESF_SHARED_ADS=owner): the pipeline below, in Node, over the days with Bid Bison's data.
        const docs = await PPCMetrics.findDailyDocs(userIdStr, country, region, startDate, endDate);
        const { preciseSum } = require('../../utils/preciseSum.js');
        const docsByDay = new Map();
        for (const d of docs) docsByDay.set(d.metricDate, [...(docsByDay.get(d.metricDate) || []), d.summary || {}]);
        const byDay = new Map([...docsByDay.entries()].map(([day, list]) => [day, {
            sales: preciseSum(list.map((x) => x.totalSales ?? 0)),
            spend: preciseSum(list.map((x) => x.totalSpend ?? 0)),
            impressions: preciseSum(list.map((x) => x.totalImpressions ?? 0)),
            clicks: preciseSum(list.map((x) => x.totalClicks ?? 0)),
            unitsSold: preciseSum(list.map((x) => x.totalUnitsSoldClicks1d ?? 0)),
        }]));
        return [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([date, g]) => ({
            date,
            sales: roundHalfEven(g.sales, 2),
            spend: roundHalfEven(g.spend, 2),
            impressions: g.impressions,
            clicks: g.clicks,
            unitsSold: g.unitsSold,
            acos: roundHalfEven(g.sales > 0 ? (g.spend / g.sales) * 100 : 0, 2),
            ctr: roundHalfEven(g.impressions > 0 ? (g.clicks / g.impressions) * 100 : 0, 2),
            cpc: roundHalfEven(g.clicks > 0 ? g.spend / g.clicks : 0, 2),
            roas: roundHalfEven(g.spend > 0 ? g.sales / g.spend : 0, 2),
        }));
    }
    return PPCMetrics.aggregate([
        {
            $match: {
                userId: userIdStr,
                country,
                region,
                metricDate: { $gte: startDate, $lte: endDate },
            },
        },
        {
            $group: {
                _id: '$metricDate',
                sales: { $sum: { $ifNull: ['$summary.totalSales', 0] } },
                spend: { $sum: { $ifNull: ['$summary.totalSpend', 0] } },
                impressions: { $sum: { $ifNull: ['$summary.totalImpressions', 0] } },
                clicks: { $sum: { $ifNull: ['$summary.totalClicks', 0] } },
                unitsSold: { $sum: { $ifNull: ['$summary.totalUnitsSoldClicks1d', 0] } },
            },
        },
        {
            $addFields: {
                acos: {
                    $cond: [{ $gt: ['$sales', 0] },
                        { $multiply: [{ $divide: ['$spend', '$sales'] }, 100] }, 0],
                },
                ctr: {
                    $cond: [{ $gt: ['$impressions', 0] },
                        { $multiply: [{ $divide: ['$clicks', '$impressions'] }, 100] }, 0],
                },
                cpc: {
                    $cond: [{ $gt: ['$clicks', 0] }, { $divide: ['$spend', '$clicks'] }, 0],
                },
                roas: {
                    $cond: [{ $gt: ['$spend', 0] }, { $divide: ['$sales', '$spend'] }, 0],
                },
            },
        },
        { $sort: { _id: 1 } },
        {
            $project: {
                _id: 0,
                date: '$_id',
                sales: { $round: ['$sales', 2] },
                spend: { $round: ['$spend', 2] },
                impressions: 1,
                clicks: 1,
                unitsSold: 1,
                acos: { $round: ['$acos', 2] },
                ctr: { $round: ['$ctr', 2] },
                cpc: { $round: ['$cpc', 2] },
                roas: { $round: ['$roas', 2] },
            },
        },
    ]);
};

/**
 * Aggregate total (organic + PPC) sales over the same window. Used as the TACOS
 * denominator.
 *
 * DailySkuFinance first: it is written daily for every live marketplace and is
 * what the Profitability page and the dashboard's sales figure read, so TACoS
 * divides by the same sales the seller sees. SalesOnlyMetrics exists for only a
 * handful of marketplaces and is used only when DailySkuFinance has no rows for
 * the window. `daysWithData: 0` means neither had any — callers that show "no
 * data" (the dashboard) key off that rather than the 0 total.
 *
 * NOTE: both collections store `User` as an ObjectId, distinct from
 * PPCMetrics' string userId.
 */
const aggregateTotalSales = async (userId, country, region, startDate, endDate) => {
    let userObjectId = null;
    try {
        userObjectId =
            typeof userId === 'string'
                ? new mongoose.Types.ObjectId(userId)
                : userId;
    } catch (_) {
        return { totalSales: 0, unitsSold: 0, currencyCode: 'USD', daysWithData: 0, source: null };
    }

    const match = {
        User: userObjectId,
        region,
        country,
        date: { $gte: startDate, $lte: endDate },
    };

    const financeRows = await DailySkuFinance.aggregate([
        { $match: match },
        {
            $group: {
                _id: '$date',
                sales: { $sum: { $ifNull: ['$productSales', 0] } },
                units: { $sum: { $ifNull: ['$units', 0] } },
            },
        },
        {
            $group: {
                _id: null,
                totalSales: { $sum: '$sales' },
                unitsSold: { $sum: '$units' },
                daysWithData: { $sum: 1 },
            },
        },
    ]);
    if (financeRows && financeRows[0] && financeRows[0].daysWithData > 0) {
        const r = financeRows[0];
        return {
            totalSales: Math.round((Number(r.totalSales) || 0) * 100) / 100,
            unitsSold: Number(r.unitsSold) || 0,
            currencyCode: getCurrencyCode(country),
            daysWithData: r.daysWithData,
            source: 'DailySkuFinance',
        };
    }

    const rows = await SalesOnlyMetrics.aggregate([
        { $match: match },
        {
            $group: {
                _id: null,
                totalSales: { $sum: { $ifNull: ['$sales.amount', 0] } },
                unitsSold: { $sum: { $ifNull: ['$unitsSold', 0] } },
                currencyCode: { $first: '$sales.currencyCode' },
                daysWithData: { $sum: 1 },
            },
        },
    ]);
    return rows && rows[0]
        ? { ...rows[0], source: 'SalesOnlyMetrics' }
        : { totalSales: 0, unitsSold: 0, currencyCode: 'USD', daysWithData: 0, source: null };
};

/**
 * Get PPC KPI Summary for the top boxes of the Campaign Audit page.
 *
 * - Honors `{ startDate, endDate }` from the request (YYYY-MM-DD).
 * - All summation happens inside MongoDB — no per-day rows are pulled into Node.
 *
 * Returns: { spend, sales, acos, tacos, unitsSold, totalSales, totalIssues, dateRange, dataAvailability }
 */
const getPPCKPISummary = async (userId, country, region, startDate = null, endDate = null) => {
    const startTime = Date.now();

    const window = resolveKpiDateRange(startDate, endDate, country);
    logger.info(
        `[PPCCampaignAnalysis] KPI summary user=${userId} country=${country} region=${region} ` +
            `window=${window.startDate}→${window.endDate} custom=${window.isCustom}`
    );

    try {
        const userIdStr = userId?.toString() || userId;

        const [ppcTotals, salesTotals, issueSummary, ppcDaily] = await Promise.all([
            aggregatePpcTotals(userIdStr, country, region, window.startDate, window.endDate),
            aggregateTotalSales(userIdStr, country, region, window.startDate, window.endDate),
            IssueSummary.getIssueSummary(userId, country, region),
            aggregatePpcDaily(userIdStr, country, region, window.startDate, window.endDate),
        ]);

        const ppcSales = Number(ppcTotals.totalSales || 0);
        const ppcSpend = Number(ppcTotals.totalSpend || 0);
        const totalSales = Number(salesTotals.totalSales || 0);
        const unitsSold = Math.round(Number(ppcTotals.totalUnitsSoldClicks1d || 0));
        const orders = Math.round(Number(ppcTotals.totalPurchases || 0));
        const impressions = Math.round(Number(ppcTotals.totalImpressions || 0));
        const clicks = Math.round(Number(ppcTotals.totalClicks || 0));

        const acos = ppcSales > 0 ? Math.round((ppcSpend / ppcSales) * 100 * 100) / 100 : 0;
        const roas = ppcSpend > 0 ? Math.round((ppcSales / ppcSpend) * 100) / 100 : 0;
        const tacos = totalSales > 0 ? Math.round((ppcSpend / totalSales) * 100 * 100) / 100 : 0;
        const ctr = impressions > 0 ? Math.round((clicks / impressions) * 100 * 100) / 100 : 0;
        const cpc = clicks > 0 ? Math.round((ppcSpend / clicks) * 100) / 100 : 0;

        const summary = {
            spend: Math.round(ppcSpend * 100) / 100,
            sales: Math.round(ppcSales * 100) / 100,
            totalSales: Math.round(totalSales * 100) / 100,
            currencyCode: salesTotals.currencyCode || 'USD',
            acos,
            tacos,
            roas,
            impressions,
            clicks,
            ctr,
            cpc,
            // `unitsSold` is units bought after an ad click (the dashboard's "Units
            // from ads" card), NOT all units. Kept under that name for the Campaign
            // Audit page; new readers use the two explicit fields below.
            unitsSold,
            adUnitsSold: unitsSold,
            // All units ordered in the window, from the same rows as `totalSales`.
            // null when only SalesOnlyMetrics had data: its per-day rows carry no units.
            totalUnitsOrdered:
                salesTotals.source === 'DailySkuFinance' ? Number(salesTotals.unitsSold) || 0 : null,
            orders,
            totalIssues: issueSummary?.totalSponsoredAdsErrors || 0,
            timeseries: Array.isArray(ppcDaily) ? ppcDaily : [],
            dateRange: { startDate: window.startDate, endDate: window.endDate },
            dataAvailability: {
                isCustomDateRange: window.isCustom,
                ppcDaysWithData: ppcTotals.daysWithData || 0,
                salesDaysWithData: salesTotals.daysWithData || 0,
                ppcDateRangeCovered:
                    ppcTotals.minDate && ppcTotals.maxDate
                        ? { startDate: ppcTotals.minDate, endDate: ppcTotals.maxDate }
                        : null,
            },
        };

        logger.info(
            `[PPCCampaignAnalysis] KPI summary fetched in ${Date.now() - startTime}ms ` +
                `(ppcDays=${summary.dataAvailability.ppcDaysWithData}, salesDays=${summary.dataAvailability.salesDaysWithData})`
        );
        return summary;
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting KPI summary:', error);
        throw error;
    }
};

/**
 * The ProductWiseSponsoredAds match for one marketplace's campaign window: the
 * requested dates, else the default report window, else (when the window holds
 * nothing) the latest batch. Returns null when there is no data at all.
 *
 * Shared by the PPC page (getHighAcosCampaigns) and the high-ACOS tasks
 * (getCampaignSpendSales → DashboardCalculation) so both judge the same campaigns
 * over the same days. They used to use different collections, attribution and date
 * windows and disagreed in 34 of 44 marketplaces with any high-ACOS campaign.
 */
const resolveCampaignWindowMatch = async (userIdObj, country, region, startDate = null, endDate = null) => {
    const matchStage = { userId: userIdObj, country, region };
    const startStr = startDate && endDate ? toYyyyMmDd(startDate) : null;
    const endStr = startDate && endDate ? toYyyyMmDd(endDate) : null;
    if (startStr && endStr) {
        matchStage.date = { $gte: startStr, $lte: endStr };
    } else {
        const w = defaultReportWindowStrings(country);
        matchStage.date = { $gte: w.startStr, $lte: w.endStr };
    }

    let effectiveMatch = { ...matchStage };
    const countInWindow = await ProductWiseSponsoredAdsItem.countDocuments(effectiveMatch);
    if (countInWindow === 0) {
        const latestItem = await ProductWiseSponsoredAdsItem.findOne({ userId: userIdObj, country, region })
            .sort({ createdAt: -1 })
            .select('batchId')
            .lean();
        if (!latestItem || !latestItem.batchId) return null;
        effectiveMatch = { userId: userIdObj, country, region, batchId: latestItem.batchId };
        if (startStr && endStr) {
            effectiveMatch.date = { $gte: startStr, $lte: endStr };
        }
    }
    return effectiveMatch;
};

// Per-campaign totals over a window match: the one definition of campaign spend/sales.
const CAMPAIGN_TOTALS_GROUP = {
    $group: {
        _id: '$campaignId',
        campaignName: { $first: '$campaignName' },
        totalSpend: { $sum: '$spend' },
        totalSales: { $sum: { $ifNull: ['$sales', { $ifNull: ['$salesIn30Days', 0] }] } },
        totalImpressions: { $sum: '$impressions' },
        totalClicks: { $sum: '$clicks' }
    }
};

/**
 * CAMPAIGN_TOTALS_GROUP over `effectiveMatch` from Bid Bison (ESF_SHARED_ADS=owner): the same days (the window's, or the batch's
 * within it), SellerQI's own rows for the days Bid Bison has not measured. Null when off or unreadable (the query runs).
 */
const ownerCampaignTotals = async (effectiveMatch) => {
    const OwnerAds = require('../Platform/OwnerAds.js');
    if (!OwnerAds.enabled()) return null;
    const range = effectiveMatch.date;
    const inRange = range ? (day) => day >= range.$gte && day <= range.$lte : null;
    const groups = effectiveMatch.batchId
        ? await OwnerAds.productBatchGroups(effectiveMatch.batchId, ['campaignId'], {}, inRange)
        : await OwnerAds.productGroups({ userId: effectiveMatch.userId, country: effectiveMatch.country, region: effectiveMatch.region,
            days: OwnerAds.daysBetween(range.$gte, range.$lte),
            localMatch: { userId: effectiveMatch.userId, country: effectiveMatch.country, region: effectiveMatch.region }, groupBy: ['campaignId'] });
    if (!groups) return null;
    return groups.map((g) => ({ _id: g.campaignId, campaignName: g.campaignName, totalSpend: g.spend, totalSales: g.sales30,
        totalImpressions: g.impressions, totalClicks: g.clicks }));
};

/** The high-ACOS page of campaign totals, as the aggregation in getHighAcosCampaigns builds it. */
const highAcosPage = (rows, skip, limit) => {
    const withRates = rows.map((r) => ({
        ...r,
        acos: r.totalSales > 0 ? (r.totalSpend / r.totalSales) * 100 : 0,
        ctr: r.totalImpressions > 0 ? (r.totalClicks / r.totalImpressions) * 100 : 0,
        cpc: r.totalClicks > 0 ? r.totalSpend / r.totalClicks : 0,
        roas: r.totalSpend > 0 ? r.totalSales / r.totalSpend : 0,
    })).filter((r) => r.acos > 40 && r.totalSales > 0).sort((a, b) => b.acos - a.acos);
    return {
        total: withRates.length,
        data: withRates.slice(skip, skip + limit).map((r) => ({
            campaignName: r.campaignName,
            campaignId: r._id,
            spend: roundHalfEven(r.totalSpend, 2),
            sales: roundHalfEven(r.totalSales, 2),
            acos: roundHalfEven(r.acos, 2),
            impressions: r.totalImpressions,
            clicks: r.totalClicks,
            ctr: roundHalfEven(r.ctr, 2),
            cpc: roundHalfEven(r.cpc, 2),
            roas: roundHalfEven(r.roas, 2),
        })),
    };
};

/**
 * Every campaign's spend and sales over the PPC page's default window, shaped like
 * DashboardCalculation.calculateCampaignWiseTotalSalesAndCost's output so the
 * high-ACOS task check can use it unchanged.
 * @returns {Promise<Array<{campaignId, campaignName, totalSpend, totalSales}>|null>}
 *   null when there is no ads data for the marketplace.
 */
const getCampaignSpendSales = async (userId, country, region) => {
    const userIdObj = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;
    const effectiveMatch = await resolveCampaignWindowMatch(userIdObj, country, region);
    if (!effectiveMatch) return null;
    const rows = await ownerCampaignTotals(effectiveMatch) || await ProductWiseSponsoredAdsItem.aggregate([{ $match: effectiveMatch }, CAMPAIGN_TOTALS_GROUP]);
    return rows.map((r) => ({
        campaignId: r._id,
        campaignName: r.campaignName || 'Unknown Campaign',
        totalSpend: Math.round((r.totalSpend || 0) * 100) / 100,
        totalSales: Math.round((r.totalSales || 0) * 100) / 100,
    }));
};

/**
 * Get High ACOS Campaigns (ACOS > 40% and sales > 0)
 * Tab 0: Aggregates ProductWiseSponsoredAds by campaign
 */
const getHighAcosCampaigns = async (userId, country, region, page = 1, limit = 10, startDate = null, endDate = null) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting high ACOS campaigns for user: ${userId}, page: ${page}`);

    try {
        const userIdObj = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

        const effectiveMatch = await resolveCampaignWindowMatch(userIdObj, country, region, startDate, endDate);
        if (!effectiveMatch) {
            return { data: [], pagination: createPaginationMeta(page, limit, 0) };
        }

        const ownerRows = await ownerCampaignTotals(effectiveMatch);
        if (ownerRows) {
            const pageOut = highAcosPage(ownerRows, (page - 1) * limit, limit);
            return { data: pageOut.data, pagination: createPaginationMeta(page, limit, pageOut.total) };
        }

        // Aggregate by campaign to get total spend and sales
        const aggregationPipeline = [
            { $match: effectiveMatch },
            CAMPAIGN_TOTALS_GROUP,
            {
                $addFields: {
                    acos: {
                        $cond: [
                            { $gt: ['$totalSales', 0] },
                            { $multiply: [{ $divide: ['$totalSpend', '$totalSales'] }, 100] },
                            0
                        ]
                    },
                    ctr: {
                        $cond: [
                            { $gt: ['$totalImpressions', 0] },
                            { $multiply: [{ $divide: ['$totalClicks', '$totalImpressions'] }, 100] },
                            0
                        ]
                    },
                    cpc: {
                        $cond: [
                            { $gt: ['$totalClicks', 0] },
                            { $divide: ['$totalSpend', '$totalClicks'] },
                            0
                        ]
                    },
                    roas: {
                        $cond: [
                            { $gt: ['$totalSpend', 0] },
                            { $divide: ['$totalSales', '$totalSpend'] },
                            0
                        ]
                    }
                }
            },
            {
                $match: {
                    acos: { $gt: 40 },
                    totalSales: { $gt: 0 }
                }
            },
            { $sort: { acos: -1 } }
        ];

        // Get total count first
        const countPipeline = [...aggregationPipeline, { $count: 'total' }];
        const countResult = await ProductWiseSponsoredAdsItem.aggregate(countPipeline);
        const totalItems = countResult[0]?.total || 0;

        // Get paginated results
        const skip = (page - 1) * limit;
        const dataPipeline = [
            ...aggregationPipeline,
            { $skip: skip },
            { $limit: limit },
            {
                $project: {
                    campaignId: '$_id',
                    campaignName: 1,
                    spend: { $round: ['$totalSpend', 2] },
                    sales: { $round: ['$totalSales', 2] },
                    acos: { $round: ['$acos', 2] },
                    impressions: '$totalImpressions',
                    clicks: '$totalClicks',
                    ctr: { $round: ['$ctr', 2] },
                    cpc: { $round: ['$cpc', 2] },
                    roas: { $round: ['$roas', 2] },
                    _id: 0
                }
            }
        ];

        const data = await ProductWiseSponsoredAdsItem.aggregate(dataPipeline);

        logger.info(`[PPCCampaignAnalysis] High ACOS campaigns fetched in ${Date.now() - startTime}ms, count: ${data.length}`);
        return {
            data,
            pagination: createPaginationMeta(page, limit, totalItems)
        };
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting high ACOS campaigns:', error);
        throw error;
    }
};

/**
 * Get Wasted Spend Keywords (cost > 0 and sales < 0.01)
 * Tab 1: Aggregates keywords by keyword+campaign+adGroup
 */
const getWastedSpendKeywords = async (userId, country, region, page = 1, limit = 10, startDate = null, endDate = null) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting wasted spend keywords for user: ${userId}, page: ${page}`);

    try {
        const userIdObj = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

        const startStr = startDate && endDate ? toYyyyMmDd(startDate) : null;
        const endStr = startDate && endDate ? toYyyyMmDd(endDate) : null;
        const window = startStr && endStr ? { startStr, endStr } : defaultReportWindowStrings(country);

        if (ownerAdsOn()) {
            // Central fetch (ESF_SHARED_ADS=owner): the same aggregation over the days with Bid Bison's keyword rows.
            const docs = await adsKeywordsPerformanceModel.findDailyDocs(userIdObj, country, region, window.startStr, window.endStr);
            if (docs.length) {
                const { groupKeywordRows, pageOfGroups, byDateThenKeywordId } = require('../../utils/keywordGroups.js');
                const rows = docs.flatMap((d) => d.keywordsData || []).sort(byDateThenKeywordId);
                const groups = groupKeywordRows(rows, { settleCutoff: settleCutoffDay(country) })
                    .filter((g) => g.status === 'ENABLED' && g.clicks >= KEYWORD_MIN_CLICKS && g.settledSpend > 0 && g.sales < 0.01);
                const pageOut = pageOfGroups(groups, { sortField: 'spend', skip: (page - 1) * limit, limit, withStatus: true });
                return {
                    data: pageOut.data,
                    pagination: createPaginationMeta(page, limit, pageOut.total),
                    totalWastedSpend: Math.round(pageOut.totalSpend * 100) / 100,
                };
            }
        }

        const match = await resolveDailyOrLegacyMatch(
            adsKeywordsPerformanceModel,
            { userId: userIdObj, country, region },
            window.startStr,
            window.endStr
        );
        if (!match) {
            // No ads data for this window: wasted spend is 0, not "unknown" — a client that shows a
            // fallback figure when the total is absent would show another window's number here.
            return { data: [], pagination: createPaginationMeta(page, limit, 0), totalWastedSpend: 0 };
        }

        // Same rule as the wasted-spend task (AdsSignals.isWastedKeyword): the keyword's
        // LATEST status is ENABLED, it has KEYWORD_MIN_CLICKS clicks, some of its spend
        // is older than the attribution window, and it has no sales. Filtering each
        // daily row by status (as before) summed only the pre-pause rows of a keyword
        // paused mid-window, and judged spend whose sales could still be credited.
        // Legacy single docs (no metricDate) carry undated rows: nothing in them can be
        // called settled, exactly as the task treats them.
        const settleCutoff = match.metricDate ? settleCutoffDay(country) : null;

        const skip = (page - 1) * limit;
        const aggregationResult = await adsKeywordsPerformanceModel.aggregate([
            { $match: match },
            { $unwind: '$keywordsData' },
            // Keyword id breaks ties of a day, so a keyword sitting twice in one ad group shows the same id every time.
            { $sort: { 'keywordsData.date': 1, 'keywordsData.keywordId': 1 } },
            {
                $group: {
                    _id: {
                        keyword: '$keywordsData.keyword',
                        campaignId: '$keywordsData.campaignId',
                        adGroupKey: { $ifNull: ['$keywordsData.adGroupId', '$keywordsData.adGroupName'] },
                    },
                    keyword: { $first: '$keywordsData.keyword' },
                    keywordId: { $first: '$keywordsData.keywordId' },
                    campaignName: { $first: '$keywordsData.campaignName' },
                    campaignId: { $first: '$keywordsData.campaignId' },
                    adGroupName: { $first: '$keywordsData.adGroupName' },
                    adGroupId: { $first: '$keywordsData.adGroupId' },
                    matchType: { $first: '$keywordsData.matchType' },
                    status: { $last: '$keywordsData.adKeywordStatus' },
                    spend: { $sum: { $ifNull: ['$keywordsData.cost', 0] } },
                    settledSpend: {
                        $sum: {
                            $cond: [
                                { $and: [{ $ne: [settleCutoff, null] }, { $lt: ['$keywordsData.date', settleCutoff] }] },
                                { $ifNull: ['$keywordsData.cost', 0] },
                                0,
                            ],
                        },
                    },
                    sales: { $sum: { $ifNull: ['$keywordsData.attributedSales30d', 0] } },
                    impressions: { $sum: { $ifNull: ['$keywordsData.impressions', 0] } },
                    clicks: { $sum: { $ifNull: ['$keywordsData.clicks', 0] } },
                },
            },
            {
                $match: {
                    status: 'ENABLED',
                    clicks: { $gte: KEYWORD_MIN_CLICKS },
                    settledSpend: { $gt: 0 },
                    sales: { $lt: 0.01 },
                },
            },
            {
                $addFields: {
                    ctr: {
                        $cond: [{ $gt: ['$impressions', 0] },
                            { $multiply: [{ $divide: ['$clicks', '$impressions'] }, 100] }, 0],
                    },
                    cpc: {
                        $cond: [{ $gt: ['$clicks', 0] }, { $divide: ['$spend', '$clicks'] }, 0],
                    },
                    roas: {
                        $cond: [{ $gt: ['$spend', 0] }, { $divide: ['$sales', '$spend'] }, 0],
                    },
                },
            },
            { $sort: { spend: -1 } },
            {
                $facet: {
                    total: [{ $count: 'count' }],
                    totalSpend: [{ $group: { _id: null, sum: { $sum: '$spend' } } }],
                    data: [
                        { $skip: skip },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                keyword: 1,
                                keywordId: 1,
                                campaignName: { $ifNull: ['$campaignName', 'Unknown Campaign'] },
                                campaignId: 1,
                                adGroupName: 1,
                                adGroupId: 1,
                                matchType: 1,
                                status: 1,
                                spend: { $round: ['$spend', 2] },
                                sales: { $round: ['$sales', 2] },
                                impressions: 1,
                                clicks: 1,
                                ctr: { $round: ['$ctr', 2] },
                                cpc: { $round: ['$cpc', 2] },
                                roas: { $round: ['$roas', 2] },
                            },
                        },
                    ],
                },
            },
        ]);

        const facet = aggregationResult[0] || { total: [], totalSpend: [], data: [] };
        const totalItems = facet.total[0]?.count || 0;
        const totalWastedSpend = Math.round((facet.totalSpend[0]?.sum || 0) * 100) / 100;

        logger.info(`[PPCCampaignAnalysis] Wasted spend keywords fetched in ${Date.now() - startTime}ms, count: ${facet.data.length}`);
        return {
            data: facet.data,
            pagination: createPaginationMeta(page, limit, totalItems),
            totalWastedSpend,
        };
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting wasted spend keywords:', error);
        throw error;
    }
};

/**
 * Get Campaigns Without Negative Keywords
 * Tab 2: Cross-references campaigns with negative keywords
 */
const getCampaignsWithoutNegatives = async (userId, country, region, page = 1, limit = 10) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting campaigns without negatives for user: ${userId}, page: ${page}`);

    try {
        const userIdStr = userId?.toString() || userId;

        const [campaignDoc, negKeywordsDoc, adsGroupDoc] = await Promise.all([
            loadLatestSnapshotDoc(Campaign, userIdStr, country, region),
            loadLatestSnapshotDoc(NegativeKeywords, userIdStr, country, region),
            loadLatestSnapshotDoc(AdsGroup, userIdStr, country, region)
        ]);

        const campaignData = campaignDoc?.campaignData || [];
        const negativeKeywords = negKeywordsDoc?.negativeKeywordsData || [];
        const adsGroupData = adsGroupDoc?.adsGroupData || [];

        if (campaignData.length === 0) {
            return { data: [], pagination: createPaginationMeta(page, limit, 0) };
        }

        // Create a set of campaign IDs that have negative keywords
        const campaignIdsWithNegatives = new Set();
        negativeKeywords.forEach(negKeyword => {
            if (negKeyword.campaignId) {
                campaignIdsWithNegatives.add(negKeyword.campaignId);
            }
        });

        // Find campaigns without negative keywords
        const campaignsWithoutNegatives = campaignData.filter(campaign => 
            !campaignIdsWithNegatives.has(campaign.campaignId)
        );

        // Build result array with ad groups
        const result = [];
        campaignsWithoutNegatives.forEach(campaign => {
            const adGroups = adsGroupData.filter(ag => ag.campaignId === campaign.campaignId);
            
            if (adGroups.length > 0) {
                adGroups.forEach(adGroup => {
                    result.push({
                        campaignId: campaign.campaignId,
                        campaignName: campaign.name,
                        adGroupId: adGroup.adGroupId,
                        adGroupName: adGroup.name,
                        negatives: 'No negative keywords'
                    });
                });
            } else {
                result.push({
                    campaignId: campaign.campaignId,
                    campaignName: campaign.name,
                    adGroupId: 'N/A',
                    adGroupName: 'No ad groups found',
                    negatives: 'No negative keywords'
                });
            }
        });

        const totalItems = result.length;
        const skip = (page - 1) * limit;
        const paginatedData = result.slice(skip, skip + limit);

        logger.info(`[PPCCampaignAnalysis] Campaigns without negatives fetched in ${Date.now() - startTime}ms, count: ${paginatedData.length}`);
        return {
            data: paginatedData,
            pagination: createPaginationMeta(page, limit, totalItems)
        };
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting campaigns without negatives:', error);
        throw error;
    }
};

/**
 * Get Top Performing Keywords (ACOS < 20%, sales > 100, impressions > 1000)
 * Tab 3: Similar to wasted spend but with different filter criteria
 */
const getTopPerformingKeywords = async (userId, country, region, page = 1, limit = 10, startDate = null, endDate = null) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting top performing keywords for user: ${userId}, page: ${page}`);

    try {
        const userIdObj = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

        const startStr = startDate && endDate ? toYyyyMmDd(startDate) : null;
        const endStr = startDate && endDate ? toYyyyMmDd(endDate) : null;
        const window = startStr && endStr ? { startStr, endStr } : defaultReportWindowStrings(country);

        if (ownerAdsOn()) {
            // Central fetch (ESF_SHARED_ADS=owner): the same aggregation over the days with Bid Bison's keyword rows.
            const docs = await adsKeywordsPerformanceModel.findDailyDocs(userIdObj, country, region, window.startStr, window.endStr);
            if (docs.length) {
                const { groupKeywordRows, pageOfGroups } = require('../../utils/keywordGroups.js');
                const groups = groupKeywordRows(docs.flatMap((d) => d.keywordsData || []))
                    .filter((g) => g.acos > 0 && g.acos < 20 && g.sales > 100 && g.impressions > 1000);
                const pageOut = pageOfGroups(groups, { sortField: 'sales', skip: (page - 1) * limit, limit, withAcos: true });
                return { data: pageOut.data, pagination: createPaginationMeta(page, limit, pageOut.total) };
            }
        }

        const match = await resolveDailyOrLegacyMatch(
            adsKeywordsPerformanceModel,
            { userId: userIdObj, country, region },
            window.startStr,
            window.endStr
        );
        if (!match) {
            return { data: [], pagination: createPaginationMeta(page, limit, 0) };
        }

        const skip = (page - 1) * limit;
        const aggregationResult = await adsKeywordsPerformanceModel.aggregate([
            { $match: match },
            { $unwind: '$keywordsData' },
            {
                $group: {
                    _id: {
                        keyword: '$keywordsData.keyword',
                        campaignId: '$keywordsData.campaignId',
                        adGroupKey: { $ifNull: ['$keywordsData.adGroupId', '$keywordsData.adGroupName'] },
                    },
                    keyword: { $first: '$keywordsData.keyword' },
                    keywordId: { $first: '$keywordsData.keywordId' },
                    campaignName: { $first: '$keywordsData.campaignName' },
                    campaignId: { $first: '$keywordsData.campaignId' },
                    adGroupName: { $first: '$keywordsData.adGroupName' },
                    adGroupId: { $first: '$keywordsData.adGroupId' },
                    matchType: { $first: '$keywordsData.matchType' },
                    spend: { $sum: { $ifNull: ['$keywordsData.cost', 0] } },
                    sales: { $sum: { $ifNull: ['$keywordsData.attributedSales30d', 0] } },
                    impressions: { $sum: { $ifNull: ['$keywordsData.impressions', 0] } },
                    clicks: { $sum: { $ifNull: ['$keywordsData.clicks', 0] } },
                },
            },
            {
                $addFields: {
                    acos: {
                        $cond: [{ $gt: ['$sales', 0] },
                            { $multiply: [{ $divide: ['$spend', '$sales'] }, 100] }, 0],
                    },
                    ctr: {
                        $cond: [{ $gt: ['$impressions', 0] },
                            { $multiply: [{ $divide: ['$clicks', '$impressions'] }, 100] }, 0],
                    },
                    cpc: {
                        $cond: [{ $gt: ['$clicks', 0] }, { $divide: ['$spend', '$clicks'] }, 0],
                    },
                    roas: {
                        $cond: [{ $gt: ['$spend', 0] }, { $divide: ['$sales', '$spend'] }, 0],
                    },
                },
            },
            {
                $match: {
                    acos: { $gt: 0, $lt: 20 },
                    sales: { $gt: 100 },
                    impressions: { $gt: 1000 },
                },
            },
            { $sort: { sales: -1 } },
            {
                $facet: {
                    total: [{ $count: 'count' }],
                    data: [
                        { $skip: skip },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                keyword: 1,
                                keywordId: 1,
                                campaignName: { $ifNull: ['$campaignName', 'Unknown Campaign'] },
                                campaignId: 1,
                                adGroupName: 1,
                                adGroupId: 1,
                                matchType: 1,
                                spend: { $round: ['$spend', 2] },
                                sales: { $round: ['$sales', 2] },
                                impressions: 1,
                                clicks: 1,
                                acos: { $round: ['$acos', 2] },
                                ctr: { $round: ['$ctr', 2] },
                                cpc: { $round: ['$cpc', 2] },
                                roas: { $round: ['$roas', 2] },
                            },
                        },
                    ],
                },
            },
        ]);

        const facet = aggregationResult[0] || { total: [], data: [] };
        const totalItems = facet.total[0]?.count || 0;

        logger.info(`[PPCCampaignAnalysis] Top performing keywords fetched in ${Date.now() - startTime}ms, count: ${facet.data.length}`);
        return {
            data: facet.data,
            pagination: createPaginationMeta(page, limit, totalItems),
        };
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting top performing keywords:', error);
        throw error;
    }
};

/**
 * Get Search Terms with Zero Sales (clicks >= SEARCH_TERM_MIN_CLICKS and sales < 0.01)
 * Tab 4: Aggregates search terms
 */
const getSearchTermsZeroSales = async (userId, country, region, page = 1, limit = 10, startDate = null, endDate = null) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting search terms with zero sales for user: ${userId}, page: ${page}`);

    try {
        const userIdStr = userId?.toString() || userId;

        const startStr = startDate && endDate ? toYyyyMmDd(startDate) : null;
        const endStr = startDate && endDate ? toYyyyMmDd(endDate) : null;
        const window = startStr && endStr ? { startStr, endStr } : defaultReportWindowStrings(country);

        if (ownerAdsOn()) {
            // Central fetch (ESF_SHARED_ADS=owner): the same aggregation over the days with Bid Bison's search-term rows.
            const docs = await SearchTerms.findDailyDocs(userIdStr, country, region, window.startStr, window.endStr);
            if (docs.length) {
                const { rowsByDay, groupSearchTermRows, negatedKeysOf, zeroSalesPage } = require('../../utils/searchTermGroups.js');
                const negativesDoc = await loadLatestSnapshotDoc(NegativeKeywords, userIdStr, country, region);
                const negated = new Set(buildNegatedIndex(negativesDoc?.negativeKeywordsData || []));
                const groups = groupSearchTermRows(rowsByDay(docs))
                    .filter((g) => g.clicks >= SEARCH_TERM_MIN_CLICKS && g.sales < 0.01)
                    .filter((g) => !negatedKeysOf(g).some((k) => negated.has(k)));
                const pageOut = zeroSalesPage(groups, { skip: (page - 1) * limit, limit });
                return { data: pageOut.data, pagination: createPaginationMeta(page, limit, pageOut.total) };
            }
        }

        const match = await resolveDailyOrLegacyMatch(
            SearchTerms,
            { userId: userIdStr, country, region },
            window.startStr,
            window.endStr
        );
        if (!match) {
            return { data: [], pagination: createPaginationMeta(page, limit, 0) };
        }

        // Terms the seller already added as a negative are fixed, even though their past
        // clicks stay in the window. Same rule as the zero-sale task (AdsSignals.isNegated):
        // ad-group-level or campaign-level negative, same campaign, case-insensitive.
        const negativesDoc = await loadLatestSnapshotDoc(NegativeKeywords, userIdStr, country, region);
        const negatedKeys = [...buildNegatedIndex(negativesDoc?.negativeKeywordsData || [])];

        const skip = (page - 1) * limit;
        const aggregationResult = await SearchTerms.aggregate([
            { $match: match },
            { $unwind: '$searchTermData' },
            {
                $group: {
                    _id: {
                        searchTerm: '$searchTermData.searchTerm',
                        campaignId: '$searchTermData.campaignId',
                        adGroupKey: { $ifNull: ['$searchTermData.adGroupId', '$searchTermData.adGroupName'] },
                    },
                    searchTerm: { $first: '$searchTermData.searchTerm' },
                    keyword: { $first: '$searchTermData.keyword' },
                    campaignName: { $first: '$searchTermData.campaignName' },
                    campaignId: { $first: '$searchTermData.campaignId' },
                    adGroupName: { $first: '$searchTermData.adGroupName' },
                    adGroupId: { $first: '$searchTermData.adGroupId' },
                    sales: { $sum: { $ifNull: ['$searchTermData.sales', 0] } },
                    spend: { $sum: { $ifNull: ['$searchTermData.spend', 0] } },
                    clicks: { $sum: { $ifNull: ['$searchTermData.clicks', 0] } },
                    impressions: { $sum: { $ifNull: ['$searchTermData.impressions', 0] } },
                },
            },
            { $match: { clicks: { $gte: SEARCH_TERM_MIN_CLICKS }, sales: { $lt: 0.01 } } },
            {
                $addFields: {
                    _negAdGroupKey: {
                        $concat: [
                            { $toString: { $ifNull: ['$campaignId', ''] } }, '|',
                            { $toString: { $ifNull: ['$adGroupId', ''] } }, '|',
                            { $toLower: { $trim: { input: { $ifNull: ['$searchTerm', ''] } } } },
                        ],
                    },
                    _negCampaignKey: {
                        $concat: [
                            { $toString: { $ifNull: ['$campaignId', ''] } }, '||',
                            { $toLower: { $trim: { input: { $ifNull: ['$searchTerm', ''] } } } },
                        ],
                    },
                },
            },
            { $match: { _negAdGroupKey: { $nin: negatedKeys }, _negCampaignKey: { $nin: negatedKeys } } },
            {
                $addFields: {
                    ctr: {
                        $cond: [{ $gt: ['$impressions', 0] },
                            { $multiply: [{ $divide: ['$clicks', '$impressions'] }, 100] }, 0],
                    },
                    cpc: {
                        $cond: [{ $gt: ['$clicks', 0] }, { $divide: ['$spend', '$clicks'] }, 0],
                    },
                },
            },
            { $sort: { spend: -1 } },
            {
                $facet: {
                    total: [{ $count: 'count' }],
                    data: [
                        { $skip: skip },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                searchTerm: 1,
                                keyword: 1,
                                campaignName: { $ifNull: ['$campaignName', 'Unknown Campaign'] },
                                campaignId: 1,
                                adGroupName: 1,
                                adGroupId: 1,
                                clicks: 1,
                                spend: { $round: ['$spend', 2] },
                                sales: { $round: ['$sales', 2] },
                                impressions: 1,
                                ctr: { $round: ['$ctr', 2] },
                                cpc: { $round: ['$cpc', 2] },
                            },
                        },
                    ],
                },
            },
        ]);

        const facet = aggregationResult[0] || { total: [], data: [] };
        const totalItems = facet.total[0]?.count || 0;

        logger.info(`[PPCCampaignAnalysis] Search terms with zero sales fetched in ${Date.now() - startTime}ms, count: ${facet.data.length}`);
        return {
            data: facet.data,
            pagination: createPaginationMeta(page, limit, totalItems),
        };
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting search terms with zero sales:', error);
        throw error;
    }
};

/**
 * Get Auto Campaign Insights (sales > 30, auto campaign, not in manual campaigns)
 * Tab 5: Cross-references search terms with campaign types and manual keywords
 */
const getAutoCampaignInsights = async (userId, country, region, page = 1, limit = 10, startDate = null, endDate = null) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting auto campaign insights for user: ${userId}, page: ${page}`);

    try {
        const userIdStr = userId?.toString() || userId;

        // Pre-fetch the two reference sets (tiny snapshot docs). Avoiding $lookup
        // here keeps the heavy aggregation purely against SearchTerms.
        const [campaignDoc, keywordDoc] = await Promise.all([
            loadLatestSnapshotDoc(Campaign, userIdStr, country, region),
            loadKeywordSnapshot(userIdStr, country, region),
        ]);

        const campaignData = campaignDoc?.campaignData || [];
        const keywords = keywordDoc?.keywordData || [];

        const autoCampaignIds = campaignData
            .filter((c) => (c.targetingTypeLower || c.targetingType || '').toLowerCase() === 'auto')
            .map((c) => c.campaignId)
            .filter((id) => id != null);

        if (autoCampaignIds.length === 0) {
            return { data: [], pagination: createPaginationMeta(page, limit, 0) };
        }

        const manualCampaignIds = new Set(
            campaignData.filter((c) => (c.targetingTypeLower || c.targetingType || '').toLowerCase() === 'manual').map((c) => c.campaignId)
        );
        const manualKeywordsLower = Array.from(new Set(
            keywords
                .filter((k) => manualCampaignIds.has(k.campaignId))
                // EXACT only, matching the task: the advice is to add the term "as an
                // exact match keyword", so broad/phrase does not count as migrated.
                .filter((k) => !k.matchType || String(k.matchType).toUpperCase() === 'EXACT')
                .map((k) => (k.keywordText || '').toLowerCase())
                .filter(Boolean)
        ));

        const startStr = startDate && endDate ? toYyyyMmDd(startDate) : null;
        const endStr = startDate && endDate ? toYyyyMmDd(endDate) : null;
        const window = startStr && endStr ? { startStr, endStr } : defaultReportWindowStrings(country);

        if (ownerAdsOn()) {
            // Central fetch (ESF_SHARED_ADS=owner): the same aggregation over the days with Bid Bison's search-term rows.
            const docs = await SearchTerms.findDailyDocs(userIdStr, country, region, window.startStr, window.endStr);
            if (docs.length) {
                const { rowsByDay, groupSearchTermRows, autoInsightsPage, mongoLower } = require('../../utils/searchTermGroups.js');
                const autoIds = new Set(autoCampaignIds);
                const manualLower = new Set(manualKeywordsLower);
                const rows = rowsByDay(docs)
                    .filter((r) => autoIds.has(r.campaignId))
                    .filter((r) => !manualLower.has(mongoLower(r.searchTerm ?? '')));
                const groups = groupSearchTermRows(rows).filter((g) => g.sales > 30);
                const pageOut = autoInsightsPage(groups, { skip: (page - 1) * limit, limit });
                return { data: pageOut.data, pagination: createPaginationMeta(page, limit, pageOut.total) };
            }
        }

        const match = await resolveDailyOrLegacyMatch(
            SearchTerms,
            { userId: userIdStr, country, region },
            window.startStr,
            window.endStr
        );
        if (!match) {
            return { data: [], pagination: createPaginationMeta(page, limit, 0) };
        }

        const skip = (page - 1) * limit;
        const aggregationResult = await SearchTerms.aggregate([
            { $match: match },
            { $unwind: '$searchTermData' },
            { $match: { 'searchTermData.campaignId': { $in: autoCampaignIds } } },
            ...(manualKeywordsLower.length > 0
                ? [{
                    $match: {
                        $expr: {
                            $not: {
                                $in: [
                                    { $toLower: { $ifNull: ['$searchTermData.searchTerm', ''] } },
                                    manualKeywordsLower,
                                ],
                            },
                        },
                    },
                }]
                : []),
            {
                $group: {
                    _id: {
                        searchTerm: '$searchTermData.searchTerm',
                        campaignId: '$searchTermData.campaignId',
                        adGroupKey: { $ifNull: ['$searchTermData.adGroupId', '$searchTermData.adGroupName'] },
                    },
                    searchTerm: { $first: '$searchTermData.searchTerm' },
                    keyword: { $first: '$searchTermData.keyword' },
                    campaignName: { $first: '$searchTermData.campaignName' },
                    campaignId: { $first: '$searchTermData.campaignId' },
                    adGroupName: { $first: '$searchTermData.adGroupName' },
                    adGroupId: { $first: '$searchTermData.adGroupId' },
                    sales: { $sum: { $ifNull: ['$searchTermData.sales', 0] } },
                    spend: { $sum: { $ifNull: ['$searchTermData.spend', 0] } },
                    clicks: { $sum: { $ifNull: ['$searchTermData.clicks', 0] } },
                    impressions: { $sum: { $ifNull: ['$searchTermData.impressions', 0] } },
                },
            },
            { $match: { sales: { $gt: 30 } } },
            {
                $addFields: {
                    acos: {
                        $cond: [{ $gt: ['$sales', 0] },
                            { $multiply: [{ $divide: ['$spend', '$sales'] }, 100] }, 0],
                    },
                    ctr: {
                        $cond: [{ $gt: ['$impressions', 0] },
                            { $multiply: [{ $divide: ['$clicks', '$impressions'] }, 100] }, 0],
                    },
                    cpc: {
                        $cond: [{ $gt: ['$clicks', 0] }, { $divide: ['$spend', '$clicks'] }, 0],
                    },
                    roas: {
                        $cond: [{ $gt: ['$spend', 0] }, { $divide: ['$sales', '$spend'] }, 0],
                    },
                },
            },
            { $sort: { sales: -1 } },
            {
                $facet: {
                    total: [{ $count: 'count' }],
                    data: [
                        { $skip: skip },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                searchTerm: 1,
                                keyword: { $ifNull: ['$keyword', ''] },
                                campaignName: { $ifNull: ['$campaignName', 'Unknown Campaign'] },
                                campaignId: 1,
                                adGroupName: 1,
                                adGroupId: 1,
                                sales: { $round: ['$sales', 2] },
                                spend: { $round: ['$spend', 2] },
                                clicks: 1,
                                impressions: 1,
                                acos: { $round: ['$acos', 2] },
                                ctr: { $round: ['$ctr', 2] },
                                cpc: { $round: ['$cpc', 2] },
                                roas: { $round: ['$roas', 2] },
                                action: { $literal: 'Migrate to Manual Campaign' },
                            },
                        },
                    ],
                },
            },
        ]);

        const facet = aggregationResult[0] || { total: [], data: [] };
        const totalItems = facet.total[0]?.count || 0;

        logger.info(`[PPCCampaignAnalysis] Auto campaign insights fetched in ${Date.now() - startTime}ms, count: ${facet.data.length}`);
        return {
            data: facet.data,
            pagination: createPaginationMeta(page, limit, totalItems),
        };
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting auto campaign insights:', error);
        throw error;
    }
};

/**
 * Get tab counts for all campaign analysis tabs
 * Used to show counts in tab labels without loading full data
 */
const getTabCounts = async (userId, country, region, startDate = null, endDate = null) => {
    const startTime = Date.now();
    logger.info(`[PPCCampaignAnalysis] Getting tab counts for user: ${userId} window=${startDate || 'default'}→${endDate || 'default'}`);

    try {
        // Fetch all tab data with limit 0 to get just counts. The five tabs
        // with a time dimension honor the Calendar window; "Campaigns Without
        // Negatives" is snapshot-based and ignores the dates.
        const [highAcos, wastedSpend, noNegatives, topKeywords, zeroSales, autoInsights] = await Promise.all([
            getHighAcosCampaigns(userId, country, region, 1, 1, startDate, endDate),
            getWastedSpendKeywords(userId, country, region, 1, 1, startDate, endDate),
            getCampaignsWithoutNegatives(userId, country, region, 1, 1),
            getTopPerformingKeywords(userId, country, region, 1, 1, startDate, endDate),
            getSearchTermsZeroSales(userId, country, region, 1, 1, startDate, endDate),
            getAutoCampaignInsights(userId, country, region, 1, 1, startDate, endDate)
        ]);

        const counts = {
            highAcos: highAcos.pagination.totalItems,
            wastedSpend: wastedSpend.pagination.totalItems,
            noNegatives: noNegatives.pagination.totalItems,
            topKeywords: topKeywords.pagination.totalItems,
            zeroSales: zeroSales.pagination.totalItems,
            autoInsights: autoInsights.pagination.totalItems
        };

        logger.info(`[PPCCampaignAnalysis] Tab counts fetched in ${Date.now() - startTime}ms`);
        return counts;
    } catch (error) {
        logger.error('[PPCCampaignAnalysis] Error getting tab counts:', error);
        throw error;
    }
};

/**
 * Total wasted spend for dashboard / KPI boxes — same rules as Campaign Audit Tab 1.
 * Aggregates per-day keyword docs, groups by keyword+campaign+adGroup, ENABLED only,
 * spend > 0 && sales < 0.01.
 */
const getTotalWastedSpend = async (userId, country, region, startDate = null, endDate = null) => {
    const result = await getWastedSpendKeywords(userId, country, region, 1, 1, startDate, endDate);
    return {
        totalItems: result.pagination?.totalItems || 0,
        totalWastedSpend: result.totalWastedSpend ?? 0,
    };
};

const CAMPAIGN_TYPE_LABELS = {
    sponsoredProducts: 'SP',
    sponsoredBrands: 'SB',
    sponsoredDisplay: 'SD',
    sponsoredTelevision: 'ST',
};

/**
 * Campaigns that spent and got no purchase over the given days, from the daily PPCMetrics
 * docs (one per day, each with campaignSummaries per ad type). Pure.
 *
 * A campaign counts when, summed over ALL the days, it spent and has no purchase and no sales:
 * a purchase on any day clears it. This is the Amazon Ads console's view ("campaigns with 0
 * purchases" for the dates picked), across Sponsored Products, Brands, Display and TV.
 *
 * `recentSpend` is the part of a wasted campaign's spend on days on/after `settleCutoff`
 * (the last 7 days): Amazon can still credit purchases to those clicks, so the page says so.
 *
 * @param {Array<{metricDate: string, campaignSummaries: Object}>} docs
 * @param {string|null} settleCutoff - YYYY-MM-DD
 */
function summariseWastedCampaigns(docs, settleCutoff = null, topN = 10) {
    const days = new Set();
    const byCampaign = new Map();
    let adSpend = 0;

    for (const doc of docs || []) {
        if (doc?.metricDate) days.add(doc.metricDate);
        const recent = !!(settleCutoff && doc?.metricDate && doc.metricDate >= settleCutoff);
        for (const [typeKey, rows] of Object.entries(doc?.campaignSummaries || {})) {
            if (!Array.isArray(rows)) continue;
            for (const row of rows) {
                const spend = Number(row?.spend) || 0;
                adSpend += spend;
                const id = row?.campaignId != null ? String(row.campaignId) : `name:${row?.campaignName || ''}`;
                const key = `${typeKey}:${id}`;
                let c = byCampaign.get(key);
                if (!c) {
                    c = { campaignId: row?.campaignId ?? null, campaignName: row?.campaignName || 'Unknown campaign', type: CAMPAIGN_TYPE_LABELS[typeKey] || typeKey, spend: 0, recentSpend: 0, purchases: 0, sales: 0, clicks: 0 };
                    byCampaign.set(key, c);
                }
                c.spend += spend;
                if (recent) c.recentSpend += spend;
                c.purchases += Number(row?.purchases) || 0;
                c.sales += Number(row?.sales) || 0;
                c.clicks += Number(row?.clicks) || 0;
            }
        }
    }

    const cents = (n) => Math.round(n * 100) / 100;
    const wasted = [...byCampaign.values()]
        .filter((c) => c.spend > 0 && c.purchases === 0 && c.sales < 0.01)
        .sort((a, b) => b.spend - a.spend);

    return {
        basis: 'campaigns',
        totalWastedSpend: cents(wasted.reduce((t, c) => t + c.spend, 0)),
        recentWastedSpend: cents(wasted.reduce((t, c) => t + c.recentSpend, 0)),
        adSpend: cents(adSpend),
        wastedCampaignCount: wasted.length,
        campaigns: wasted.slice(0, topN).map((c) => ({
            campaignId: c.campaignId,
            campaignName: c.campaignName,
            type: c.type,
            spend: cents(c.spend),
            clicks: c.clicks,
        })),
        daysWithData: days.size,
        noData: days.size === 0,
    };
}

/**
 * The Dashboard's "Wasted Ad Spend": spend in campaigns with no purchases in the window.
 * Same window as the card's Ad Spend (the range picked, else the default report window).
 *
 * It used to sum only Sponsored Products KEYWORD rows older than 7 days with 10+ clicks: a
 * recent range always read $0 ("100% working"), and auto / product-target / Brands / Display
 * campaigns were never counted (Buoy Up 1-6 Dec: $0 shown, $57.01 in the Ads console). The
 * keyword list stays on Campaign Audit as the drill-down (getWastedSpendKeywords).
 */
const getWastedCampaignSpend = async (userId, country, region, startDate = null, endDate = null) => {
    const startStr = startDate && endDate ? toYyyyMmDd(startDate) : null;
    const endStr = startDate && endDate ? toYyyyMmDd(endDate) : null;
    const window = startStr && endStr ? { startStr, endStr } : defaultReportWindowStrings(country);

    const docs = ownerAdsOn()
        ? await PPCMetrics.findDailyDocs(String(userId), country, region, window.startStr, window.endStr)
        : await PPCMetrics.find({
            userId: String(userId), // PPCMetrics stores userId as a string
            country,
            region,
            metricDate: { $gte: window.startStr, $lte: window.endStr },
        })
            .select('metricDate campaignSummaries')
            .lean();

    return {
        ...summariseWastedCampaigns(docs, settleCutoffDay(country)),
        window: { startDate: window.startStr, endDate: window.endStr },
    };
};

module.exports = {
    highAcosPage,
    summariseWastedCampaigns,
    getWastedCampaignSpend,
    // For tests: the PPC sums the dashboard and tasks read.
    _aggregatePpcTotals: aggregatePpcTotals,
    _aggregatePpcDaily: aggregatePpcDaily,
    _roundHalfEven: roundHalfEven,
    getPPCKPISummary,
    // TACoS denominator over an exact window — DashboardSummaryService reuses it so its TACoS
    // covers the same days as the PPC spend it divides.
    aggregateTotalSales,
    getHighAcosCampaigns,
    getCampaignSpendSales,
    resolveCampaignWindowMatch,
    getWastedSpendKeywords,
    getTotalWastedSpend,
    getCampaignsWithoutNegatives,
    getTopPerformingKeywords,
    getSearchTermsZeroSales,
    getAutoCampaignInsights,
    getTabCounts
};
