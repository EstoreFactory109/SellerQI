/**
 * ESF Reports Service
 *
 * Powers Estore Factory > Reports. Each card on that page is one recurring
 * report type, and this service builds every card from the collection that
 * already backs it — there is still no recurring-report model, no generated
 * files, and no publishing schedule, so what this returns is "the latest
 * edition of this report, computed live from the data we hold".
 *
 * THE RULE THIS FILE FOLLOWS
 * A report with no data behind it returns `available: false` and no numbers.
 * It is never given invented figures to look complete — the same rule the ESF
 * Overview page already follows (see the header of Pages/ESF/ClientDashboard.jsx).
 * Partial coverage is declared through `caveats`, which the UI shows verbatim,
 * so a half-backed report says which half is missing instead of implying it is
 * whole. The two standing caveats today:
 *   - Buy Box has no competing-seller price. The SP-API Product Pricing feed is
 *     not integrated; an ANY_OFFER_CHANGED subscription exists only in
 *     server/dispriciated/ and is wired to nothing.
 *   - FBA aged inventory has no 0-90 or 91-180 day bands. Amazon sends them,
 *     but GET_FBA_INVENTORY_PLANNING_DATA.js only parses the fee-bearing
 *     `quantity_to_be_charged_ais_*` columns, so they are never stored.
 *
 * Every builder is run through `settle` so one empty or broken collection
 * degrades a single card rather than failing the page.
 */
const { aplusStateOf, marketplaceShowsBrandStory } = require('./Conversion.js');
const mongoose = require('mongoose');
const { summarizeProducts } = require('../../shared/productCounts.js');

const RestockInventoryRecommendations = require('../../models/inventory/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT_Model.js');
const FbaInventoryPlanningData = require('../../models/inventory/GET_FBA_INVENTORY_PLANNING_DATA_Model.js');
const BuyBoxData = require('../../models/MCP/BuyBoxDataModel.js');
const AccountHistory = require('../../models/user-auth/AccountHistory.js');
const V2SellerPerformance = require('../../models/seller-performance/V2_Seller_Performance_ReportModel.js');
const V1SellerPerformance = require('../../models/seller-performance/V1_Seller_Performance_Report_Model.js');
const { getStrandedInventoryUIData } = require('../inventory/StrandedInventoryUIDataService.js');
const { freshInventoryReportOrNull } = require('./InventoryReportFreshness.js');
const TopOpportunities = require('../../models/system/TopOpportunitiesModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const FbaInventoryApiDetail = require('../../models/inventory/FbaInventoryApiDetailModel.js');
const ProductWiseFBADataItem = require('../../models/inventory/ProductWiseFBADataItemModel.js');
const NumberOfProductReviews = require('../../models/seller-performance/NumberOfProductReviewsModel.js');
const APlusContent = require('../../models/seller-performance/APlusContentModel.js');
// Separate collection, filled by Amazon's own A+ Content API. APlusContent
// above still comes from the scraper and is untouched.
const APlusPremium = require('../../models/seller-performance/APlusPremiumModel.js');
// Offer-level pricing for the ASINs we are losing. BuyBoxData is an aggregate
// with no offers in it, so this is the only source for "to whom, at what price".
const CompetitiveOffers = require('../../models/products/CompetitiveOffersModel.js');
// Amazon's Suppressed Listings Report and FBA removal orders, one snapshot per fetch.
const SuppressedListings = require('../../models/products/SuppressedListingsModel.js');
const RemovalOrders = require('../../models/inventory/RemovalOrdersModel.js');
const ReviewOrder = require('../../models/review/ReviewOrderModel.js');
const User = require('../../models/user-auth/userModel.js');
const { ORDER_CONFIG, SENT_EXTERNALLY_NOTE } = require('../review/orders.js');
const { lastRunFor } = require('../BackgroundJobs/esfReportsSchedule.js');
const SalesOnlyMetrics = require('../../models/MCP/SalesOnlyMetricsModel.js');
const DailySkuFinance = require('../../models/finance/DailySkuFinanceModel.js');
const { getTotals: getFinanceTotals } = require('../Finance/FinanceDashboardReadService.js');
const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel.js');
const logger = require('../../utils/Logger.js');
const { latestCapturePerBuyBoxDay } = require('./RecoverableAmountUtils.js');
const { BRAND, printableCurrency, barChartSvg, lineChartSvg } = require('../Reports/reportBrand.js');

/* ------------------------------------------------------------------ helpers */

/** Many SP-API report fields land as strings ("0", "", "--"). Coerce safely. */
const num = (value) => {
    if (value === null || value === undefined) return 0;
    const parsed = parseFloat(String(value).replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : 0;
};

const round = (value, places = 2) => {
    const factor = 10 ** places;
    return Math.round(value * factor) / factor;
};

/** YYYY-MM-DD in UTC — the form every metric date is stored in. */
const toYmd = (date) => date.toISOString().slice(0, 10);
const addDays = (date, days) => new Date(date.getTime() + days * 86400000);

/** Midnight-UTC today, the anchor all windows are measured from. */
const utcToday = () => new Date(`${toYmd(new Date())}T00:00:00.000Z`);

const toObjectId = (userId) => {
    try {
        return typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;
    } catch {
        return null;
    }
};

/** "12 Mar 2026" — the label under each card's cadence chip. */
const formatDate = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** "February 2026" — for the reports whose edition is a whole month. */
const formatMonth = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

/** "Tue 24 Nov" — one day inside a reporting week. */
const formatDay = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};

/* ------------------------------------------------------- reporting periods */

const WEEK_DAYS = 7;

/**
 * The reporting week of every weekly report: [start, end) in whole UTC days.
 *
 * It is the 7 days before the day of the latest scheduled weekly send. With the default
 * Tuesday send that is Tuesday 00:00 to the following Monday 24:00 — the week that ended
 * the day before the report went out. Anchored to the schedule, not to "now minus 7 days",
 * so consecutive editions meet exactly (nothing counted twice, no gap) however late a run
 * starts, and a copy rebuilt or downloaded later in the week still shows the same week.
 */
const reportWeek = (now = new Date()) => {
    const lastSend = lastRunFor('weekly', { now }) || now;
    const end = new Date(`${toYmd(lastSend)}T00:00:00.000Z`);
    const start = addDays(end, -WEEK_DAYS);
    return { start, end, lastDay: addDays(end, -1) };
};

/** "24 Nov 2026 – 30 Nov 2026" — the week a weekly report covers. */
const formatWeek = ({ start, lastDay }) => `${formatDate(start)} – ${formatDate(lastDay)}`;

/**
 * The whole calendar month before the one `now` falls in (UTC), as inclusive
 * 'YYYY-MM-DD' bounds — the form every metric date is stored in.
 */
const previousMonth = (now = new Date()) => {
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const start = new Date(Date.UTC(y, m - 1, 1));
    const end = new Date(Date.UTC(y, m, 0));
    return { start, end, startYmd: toYmd(start), endYmd: toYmd(end), days: end.getUTCDate() };
};

/** Every 'YYYY-MM-DD' from start to end inclusive. */
const ymdRange = (start, end) => {
    const out = [];
    for (let d = new Date(start); d <= end; d = addDays(d, 1)) out.push(toYmd(d));
    return out;
};

/** "Sun 29 Nov and Mon 30 Nov" / "Sat 28 Nov, Sun 29 Nov and Mon 30 Nov". */
const listDays = (ymds) => {
    const names = ymds.map((ymd) => formatDay(`${ymd}T00:00:00.000Z`));
    return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

/**
 * A caveat naming the days of a period with no Amazon data yet (Amazon delivers 1-3 days
 * late), or null when every day is in. Reports never hide a missing day: the reader is told.
 */
const missingDaysCaveat = (presentYmds, start, end, what) => {
    const present = new Set(presentYmds);
    const missing = ymdRange(start, end).filter((ymd) => !present.has(ymd));
    if (!missing.length) return null;
    if (missing.length > 3) {
        // Longer than Amazon's normal lag: the account's data has stopped arriving.
        const first = formatDay(`${missing[0]}T00:00:00.000Z`);
        const last = formatDay(`${missing[missing.length - 1]}T00:00:00.000Z`);
        return `SellerQI has no ${what} data from ${first} to ${last}, so those ${missing.length} days are not included.`;
    }
    return `No ${what} data yet for ${listDays(missing)} (Amazon sends it 1-3 days late), so ${missing.length === 1 ? 'that day is' : 'those days are'} not included.`;
};

/**
 * Country code -> Amazon storefront domain, for the detail-page links. Matches
 * the codes used at connect time (UK, not GB); an unlisted code simply gets no
 * link rather than a guessed one that 404s.
 */
const MARKETPLACE_DOMAIN = {
    US: 'amazon.com', CA: 'amazon.ca', MX: 'amazon.com.mx', BR: 'amazon.com.br',
    UK: 'amazon.co.uk', DE: 'amazon.de', FR: 'amazon.fr', IT: 'amazon.it',
    ES: 'amazon.es', NL: 'amazon.nl', SE: 'amazon.se', PL: 'amazon.pl',
    BE: 'amazon.com.be', IE: 'amazon.ie', TR: 'amazon.com.tr',
    IN: 'amazon.in', JP: 'amazon.co.jp', AU: 'amazon.com.au',
    SG: 'amazon.sg', AE: 'amazon.ae', SA: 'amazon.sa', EG: 'amazon.eg',
};

/** The listing's own page, so a flagged ASIN can be opened straight from the report. */
const detailPageUrl = (asin, country) => {
    const domain = MARKETPLACE_DOMAIN[String(country || '').toUpperCase()];
    return asin && domain ? `https://www.${domain}/dp/${asin}` : null;
};

/** "$2,967" / "INR 2,967" in a sentence, in the marketplace's own currency. */
const cash = (country, value, places = 0) => {
    const symbol = printableCurrency(country);
    const sign = value < 0 ? '-' : '';
    return `${sign}${symbol}${Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
};

/** "1 unit is" / "2 units are" — the verb that agrees with a count. */
const verb = (count, singular, pluralForm) => (count === 1 ? singular : pluralForm);

/** "1 SKU" / "2 SKUs" — every insight line is a sentence a client reads. */
const plural = (count, singular, pluralForm = `${singular}s`) =>
    `${count.toLocaleString('en-GB')} ${count === 1 ? singular : pluralForm}`;

/**
 * Amazon's Account Health statuses, as stored.
 *
 * WHAT THIS IS AND IS NOT
 * The V2 Seller Performance report gives each policy metric a STATUS — "GOOD",
 * "AT RISK", "POOR" — and, on its rate node, the figure behind it. Only the
 * statuses were stored at first, so older snapshots can say whether the Order
 * Defect Rate is within Amazon's threshold but not that it is 0.24%. The status
 * is always what decides the verdict; the figure travels beside it where the
 * snapshot has one, and a caveat says so where it does not.
 */
const HEALTH_TONE = { GOOD: 'good', EXCELLENT: 'good', FAIR: 'watch', 'AT RISK': 'watch', POOR: 'watch', BAD: 'watch' };

const healthTone = (status) => HEALTH_TONE[String(status || '').toUpperCase()] || 'neutral';

/**
 * V1 performance counts arrive as { startDate, endDate, count } — the window is
 * part of the fact, because "0 claims" over a week and over a quarter are not
 * the same statement. Returns null when the metric is absent so the caller can
 * leave the row out entirely rather than print a zero it cannot stand behind.
 */
const v1Count = (node) => {
    if (node === null || node === undefined) return null;
    if (typeof node === 'string' || typeof node === 'number') {
        return { count: num(node), window: null };
    }
    if (node.count === undefined || node.count === null || node.count === '') return null;
    const window = node.startDate && node.endDate
        ? `${formatDate(node.startDate)} to ${formatDate(node.endDate)}`
        : null;
    return { count: num(node.count), window };
};

/** Reads as a sentence: "Good", "At risk". */
const healthLabel = (status) => {
    const text = String(status || '').trim();
    if (!text) return 'Not reported';
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
};

const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * One Account Health row for a rate metric: "Good (0.24%)".
 *
 * Amazon's status decides whether it wants attention. The threshold is used
 * only when a snapshot carries a figure without a status, so the row is never
 * left without a verdict it could have had.
 */
const rateRow = (metric, status, pct, fallback, detail = null, noun = 'orders') => {
    const hasStatus = status !== undefined && status !== null && status !== '';
    const hasPct = isNum(pct);
    if (!hasStatus && !hasPct) return null;

    // Amazon's own target where the snapshot has it: it varies by marketplace
    // (Late Shipment is 4% in the US, 2% in India).
    let threshold = fallback;
    if (isNum(detail?.targetPct) && /LESS/i.test(detail.condition || '')) threshold = { under: round(detail.targetPct, 2) };
    else if (isNum(detail?.targetPct) && /GREATER/i.test(detail.condition || '')) threshold = { over: round(detail.targetPct, 2) };

    // Amazon sends rate 0 over a basis of 0; that is "nothing measured".
    const figure = hasPct ? `${round(pct, 2)}%` : (detail?.basis === 0 ? `no ${noun} in the window` : '');
    let concerning;
    if (hasStatus) concerning = healthTone(status) === 'watch';
    else concerning = threshold.under !== undefined ? pct >= threshold.under : pct < threshold.over;

    return {
        metric,
        status: hasStatus ? `${healthLabel(status)}${figure ? ` (${figure})` : ''}` : figure,
        target: threshold.under !== undefined ? `Under ${threshold.under}%` : `Over ${threshold.over}%`,
        action: concerning ? 'Review in Seller Central' : 'None',
    };
};

/** One Account Health row for a counted policy metric: "Good (0)". */
const countRow = (metric, status, count) => {
    const hasCount = isNum(count);
    const label = status ? healthLabel(status) : '';
    return {
        metric,
        status: label && hasCount ? `${label} (${count})` : (hasCount ? String(count) : label || 'Not reported'),
        target: 'None',
        action: healthTone(status) === 'watch' || (hasCount && count > 0) ? 'Review in Seller Central' : 'None',
    };
};

/**
 * Amazon's V2 policy metrics, by the key the report uses. The first five are
 * the spec's IP violations and customer complaints and always get a row; the
 * rest appear only when they carry something.
 */
const POLICY_METRIC_LABELS = {
    receivedIntellectualPropertyComplaints: 'IP complaints received',
    suspectedIntellectualPropertyViolations: 'Suspected IP violations',
    productAuthenticityCustomerComplaints: 'Product authenticity complaints',
    productConditionCustomerComplaints: 'Product condition complaints',
    productSafetyCustomerComplaints: 'Product safety complaints',
    restrictedProductPolicyViolations: 'Restricted product violations',
    foodAndProductSafetyIssues: 'Food and product safety issues',
    customerProductReviewsPolicyViolations: 'Product review policy violations',
    otherPolicyViolations: 'Other policy violations',
    documentRequests: 'Document requests',
};
const ALWAYS_SHOWN_POLICY = new Set(Object.keys(POLICY_METRIC_LABELS).slice(0, 5));

/** "someNewViolations" -> "Some new violations", for a key we have no label for. */
const humanise = (key) => {
    const words = String(key).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * EU marketplaces, where the General Product Safety Regulation applies. The UK
 * left before it took effect and is not included.
 */
const GPSR_MARKETPLACES = new Set(['DE', 'FR', 'IT', 'ES', 'NL', 'SE', 'PL', 'BE', 'IE']);

/**
 * Does a stored listing issue concern GPSR product-safety compliance?
 *
 * There is no compliance API. What Amazon does expose is the listing issue it
 * raises when a GPSR attribute — manufacturer, responsible person, safety
 * information — is missing or invalid, so this matches on the attribute names
 * and categories it names. That is partial coverage by nature: it sees a
 * compliance gap Amazon has attached to a listing, not the Seller Central
 * compliance dashboard.
 */
const GPSR_PATTERN = /gpsr|responsible[_ ]?(party|person)|dsa_responsible|product[_ ]?safety|safety[_ ]?(attestation|information|warning)|manufacturer[_ ]?(reference|contact)/i;

const isComplianceIssue = (issue) => [
    ...(issue?.attributeNames || []),
    ...(issue?.categories || []),
    issue?.code || '',
].some((value) => GPSR_PATTERN.test(String(value)));

/**
 * Every listing Amazon is hiding from shoppers, from both sources we hold.
 *
 *   listing issues   per-SKU enforcement actions from the catalogue sync, with
 *                    the exemption status — the richer row where both exist
 *   Suppressed       Amazon's Suppressed Listings Report, the whole catalogue in
 *   Listings Report  one file, and the only source for a listing suppressed
 *                    since its last catalogue sync
 *
 * One helper for both reports that show a suppressed count, so the Account
 * Overview and the Buy Box report cannot disagree about the number.
 *
 * "At risk" rows are not counted: Amazon is still showing those listings.
 * `captured` is false only when neither source has ever reported, which is the
 * one case where "0 suppressed" would be a claim we cannot back.
 */
const collectSuppressed = (products, fyp, country) => {
    const bySku = new Map();
    let issuesCaptured = false;
    for (const product of products) {
        if (Array.isArray(product.listingIssues)) issuesCaptured = true;
        const hits = (product.listingIssues || []).filter((issue) => issue.isSuppression);
        if (!hits.length) continue;
        bySku.set(product.sku || product.asin, {
            sku: product.sku || '',
            asin: product.asin || '',
            productName: product.itemName || '',
            // One listing can carry several enforcements; show them all.
            enforcement: [...new Set(hits.flatMap((issue) => issue.enforcementActions))].join(', '),
            reason: hits[0].message || '',
            // An exemption means Amazon is still showing it despite the issue.
            exempt: hits.some((issue) => String(issue.exemptionStatus).toUpperCase() === 'EXEMPT') ? 'Yes' : 'No',
            detailPage: detailPageUrl(product.asin, country),
        });
    }

    const reportUsable = Boolean(fyp) && !fyp.unreadable;
    const titleBySku = new Map(products.map((product) => [product.sku, product.itemName || '']));
    const listed = reportUsable ? (fyp.items || []).filter((item) => !item.isAtRisk) : [];
    for (const item of listed) {
        if (bySku.has(item.sku)) continue;
        bySku.set(item.sku, {
            sku: item.sku,
            asin: item.asin || '',
            productName: item.productName || titleBySku.get(item.sku) || '',
            enforcement: item.status || 'Suppressed',
            reason: item.reason || item.issueDescription || '',
            // The report carries no exemption status; unknown, not "No".
            exempt: '-',
            detailPage: detailPageUrl(item.asin, country),
        });
    }

    // Rows past the snapshot's storage cap are counted, not shown.
    const beyondCap = reportUsable ? Math.max((fyp.suppressedCount || 0) - listed.length, 0) : 0;
    return {
        rows: [...bySku.values()],
        total: bySku.size + beyondCap,
        atRisk: reportUsable ? fyp.atRiskCount || 0 : 0,
        captured: issuesCaptured || reportUsable,
        reportUsable,
        reportUnreadable: Boolean(fyp?.unreadable),
        reportFetchedAt: fyp?.createdAt || null,
    };
};

/**
 * Does this marketplace hold any FBA stock at all?
 *
 * Both FBA reports below are absent for two very different reasons, and the
 * client deserves to be told which. Amazon answers DONE_NO_DATA when there is
 * nothing to report, and the fetcher then saves an empty snapshot
 * (GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT.js, the DONE_NO_DATA case) — so
 * "no products" means either "no FBA inventory" or "Amazon did not supply it",
 * never "our sync is behind". Saying "not fetched yet" for either one reads as
 * a platform fault we would be wrong to imply.
 */
const hasFbaStock = async (userId, country, region) => {
    // Two independent sources, because a single empty collection cannot tell
    // "this seller is FBM" apart from "that one sync has not run". Only when
    // BOTH are empty do we state the seller has no FBA inventory.
    const [withStock, feeRows] = await Promise.all([
        FbaInventoryApiDetail.countDocuments({ User: userId, country, region, totalQuantity: { $gt: 0 } }),
        ProductWiseFBADataItem.countDocuments({ userId, country, region }),
    ]);
    return withStock > 0 || feeRows > 0;
};

/** Percent change guarding a zero baseline. null = "no baseline to compare". */
const pctChange = (current, previous) => {
    // Unknown on either side is no change we can state — never "-100%" or
    // "no change" against a figure we do not hold.
    if (current === null || current === undefined || previous === null || previous === undefined) return null;
    if (!previous) return current ? null : 0;
    // A change against a negative baseline has no meaning — organic sales of
    // -17 (ad sales above total) turned 1,297 into "-7733%".
    if (previous < 0) return null;
    return round(((current - previous) / previous) * 100);
};

/**
 * One bullet in a report's Performance Highlights block.
 *
 * `tone` maps onto the shared report stylesheet the whole family uses:
 *   good/neutral -> plain bullet, watch -> red "flag" text.
 *
 * There was a third, `fill`: blue italic, for the account manager's own copy.
 * Seven reports ended on one - "[Account manager commentary for this cycle]",
 * "[Purchase orders raised this cycle]" and so on - and nothing anywhere let
 * anyone write that copy, so the brackets went to clients verbatim in an
 * emailed PDF carrying a legend that explained how to fill them in.
 *
 * Every render site now filters `fill` out, which stopped the bleeding. These
 * no longer emit it either, so the suppression is a backstop rather than the
 * only thing standing between a template and a client. Reintroduce the tone
 * when there is somewhere to write the copy, not before.
 */
const highlight = (text, tone = 'neutral') => ({ text, tone });

/**
 * A report that exists but has nothing behind it yet.
 * `reason` is shown to the client, so it says what is missing in their terms.
 */
const unavailable = (meta, reason) => ({ ...meta, available: false, reason, insight: '', tone: 'neutral' });

/**
 * Run a builder without letting it take the page down. A report that throws is
 * logged and returned as unavailable, exactly like one with no data.
 */
const settle = async (meta, builder) => {
    try {
        return await builder();
    } catch (error) {
        logger.error(`[EsfReports] ${meta.key} failed to build: ${error.message}`, { stack: error.stack });
        return unavailable(meta, 'This report could not be built from the current data.');
    }
};

/* ----------------------------------------------------- 1. inventory restock */

const REPORT_RESTOCK = { key: 'inventory-restock', name: 'Inventory Restock', cadence: 'BI-WEEKLY', format: 'xlsx', tableTitle: 'Restock plan' };

/**
 * Straight off GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT, which carries every
 * column this report needs. Two values are derived rather than stored: weeks of
 * cover (Amazon gives days) and reorder value (qty x price).
 */
const buildRestock = async (userId, country, region, { now = new Date() } = {}) => {
    // Never a document captured after the report's moment, so a later rebuild or
    // download shows what was sent.
    const latest = await RestockInventoryRecommendations.findOne({ User: userId, country, region, createdAt: { $lte: now } })
        .sort({ createdAt: -1 })
        .lean();

    const products = latest?.Products || [];
    if (!products.length) {
        // Distinguished because they mean opposite things to the client: one is
        // "nothing to do", the other "Amazon does not offer this report here".
        // Confirmed live: four India accounts hold FBA stock and ageing data yet
        // have never received a single restock report.
        const stocked = await hasFbaStock(userId, country, region);
        return unavailable(
            REPORT_RESTOCK,
            stocked
                ? 'Amazon has not supplied restock recommendations for this marketplace. It does not publish this report for every marketplace.'
                : 'No FBA inventory in this marketplace, so Amazon has no restock recommendations to give.'
        );
    }

    let urgent = 0;
    let needsRestock = 0;
    let reorderValue = 0;
    let outOfStock = 0;
    let inboundTotal = 0;
    let unfulfillableTotal = 0;

    const rows = [];
    for (const product of products) {
        const replenishQty = num(product.recommendedReplenishmentQty);
        const available = num(product.available);
        const alert = String(product.alert || '').trim();

        // Amazon's own `alert` column is the priority flag — "Urgent - Out of
        // Stock" and friends. Trusted as-is rather than re-derived from stock
        // levels, so the report agrees with Seller Central.
        const isUrgent = /urgent|out of stock/i.test(alert);
        if (isUrgent) urgent += 1;
        if (available <= 0) outOfStock += 1;

        if (replenishQty > 0) {
            needsRestock += 1;
            reorderValue += replenishQty * num(product.price);
        }

        // Every one of these already arrives in Amazon's report and has been
        // stored since day one. Without them a reader cannot tell stock that is
        // merely in transit from stock that genuinely needs reordering, which is
        // how the same SKU gets ordered twice.
        const fcTransfer = num(product.fcTransfer);
        const fcProcessing = num(product.fcProcessing);
        const reserved = num(product.customerOrder);
        const unfulfillable = num(product.unfulfillable);
        const working = num(product.working);
        const shipped = num(product.shipped);
        const receiving = num(product.receiving);
        // Amazon's own inbound total when it sends one, else the three stages.
        const inbound = num(product.inbound) || working + shipped + receiving;

        rows.push({
            asin: product.asin || '',
            sku: product.merchantSku || '',
            productName: product.productName || '',
            price: num(product.price),
            unitsSoldLast30Days: num(product.unitsSoldLast30Days),
            available,
            fcTransfer,
            fcProcessing,
            reserved,
            unfulfillable,
            inbound,
            // Kept alongside the total so "50 shipped" and "50 still working"
            // are not read as the same thing.
            inboundWorking: working,
            inboundShipped: shipped,
            inboundReceiving: receiving,
            // Amazon reports cover in days; the report is read in weeks.
            weeksOfCover: product.totalDaysOfSupply ? round(num(product.totalDaysOfSupply) / 7, 1) : null,
            recommendedQty: replenishQty,
            reorderValue: round(replenishQty * num(product.price)),
            alert,
            isUrgent,
        });

        inboundTotal += inbound;
        unfulfillableTotal += unfulfillable;
    }

    // Most urgent first, then by the size of the reorder — the order someone
    // actually works the list in.
    rows.sort((a, b) => Number(b.isUrgent) - Number(a.isUrgent) || b.reorderValue - a.reorderValue);

    return {
        ...REPORT_RESTOCK,
        available: true,
        date: `Fetched ${formatDate(latest.createdAt)}`,
        generatedAt: latest.createdAt,
        tone: urgent > 0 ? 'watch' : 'good',
        insight: urgent > 0
            ? `${plural(urgent, 'SKU')} urgent, ${needsRestock} need restock`
            : `${plural(needsRestock, 'SKU')} need restock, none urgent`,
        summary: {
            headline: `${products.length} SKUs tracked across this marketplace`,
            stats: [
                { label: 'SKUs tracked', value: products.length },
                { label: 'Urgent', value: urgent, tone: urgent > 0 ? 'watch' : 'good' },
                { label: 'Need restock', value: needsRestock },
                { label: 'Out of stock', value: outOfStock, tone: outOfStock > 0 ? 'watch' : 'good' },
                { label: 'Est. reorder value', value: round(reorderValue), format: 'currency' },
                { label: 'Inbound units', value: inboundTotal },
                { label: 'Unfulfillable', value: unfulfillableTotal, tone: unfulfillableTotal > 0 ? 'watch' : 'good' },
            ],
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'productName', label: 'Product' },
                { key: 'price', label: 'Price', format: 'currency' },
                { key: 'unitsSoldLast30Days', label: '30D sales', format: 'number' },
                { key: 'available', label: 'Available', format: 'number' },
                { key: 'fcTransfer', label: 'FC transfer', format: 'number' },
                { key: 'fcProcessing', label: 'FC processing', format: 'number' },
                { key: 'reserved', label: 'Reserved', format: 'number' },
                { key: 'unfulfillable', label: 'Unfulfillable', format: 'number' },
                { key: 'inbound', label: 'Inbound', format: 'number' },
                { key: 'weeksOfCover', label: 'Weeks left', format: 'number' },
                { key: 'recommendedQty', label: 'Reorder qty', format: 'number' },
                { key: 'reorderValue', label: 'Reorder value', format: 'currency' },
                { key: 'alert', label: 'Priority' },
            ],
            rows,
        },
        highlights: [
            urgent
                ? highlight(`${plural(urgent, 'SKU')} flagged urgent by Amazon and ${outOfStock} already out of stock.`, 'watch')
                : highlight(`No SKU is flagged urgent; ${needsRestock} are due a routine replenishment.`, 'good'),
            highlight(`Replenishing everything Amazon recommends is about ${cash(country, reorderValue)} at current prices.`),
            ...(inboundTotal
                ? [highlight(`${plural(inboundTotal, 'unit')} ${verb(inboundTotal, 'is', 'are')} already inbound to Amazon - check these before raising new orders.`)]
                : []),
            ...(unfulfillableTotal
                ? [highlight(`${plural(unfulfillableTotal, 'unit')} ${verb(unfulfillableTotal, 'is', 'are')} unfulfillable and should be removed or disposed of.`, 'watch')]
                : []),
            ...(rows[0]?.isUrgent
                ? [highlight(`${rows[0].sku || rows[0].asin} carries the largest urgent reorder at ${cash(country, rows[0].reorderValue)}.`, 'watch')]
                : []),
        ],
        // Same 7-day rule as the app (InventoryReportFreshness.js): past it, the app stops
        // showing this report as today's position, so the reader is told how old it is.
        caveats: freshInventoryReportOrNull(latest, 'Restock recommendations', { userId, country, region }, now)
            ? []
            : [`Amazon's restock report was last received on ${formatDate(latest.createdAt)}, ${Math.floor((now - new Date(latest.createdAt)) / 86400000)} days before this report, so these recommendations may be out of date. SellerQI's own pages stop showing a restock report once it is over 7 days old.`],
    };
};

/* ------------------------------------------------- 2. weekly account overview */

const REPORT_ACCOUNT = { key: 'account-overview', name: 'Weekly Account Overview', cadence: 'WEEKLY', format: 'xlsx', tableTitle: 'Weekly history' };

/**
 * Listing counts come from the Seller catalogue (status + quantity), and the
 * week-over-week spine from AccountHistory — which stores only health score,
 * product counts and issue counts, hence the caveat.
 */
const buildAccountOverview = async (userId, country, region, { now = new Date() } = {}) => {
    const [seller, history, performance, v1Performance, strandedDoc, opportunities, suppressedReport] = await Promise.all([
        Seller.findOne({ User: userId }).select('sellerAccount').lean(),
        AccountHistory.findOne({ User: userId, country, region }).lean(),
        // 17k of these have been collected and never shown to anyone.
        V2SellerPerformance.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
        // Counts Amazon reports separately from the policy statuses above.
        V1SellerPerformance.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
        // The latest stranded batch only, read the way the app reads it. Counting every
        // stored row counted up to three batches at once (the service keeps three).
        getStrandedInventoryUIData(userId, country, region).catch(() => null),
        // Written by the existing opportunity engine; keyed by userId as a string.
        TopOpportunities.findOne({ userId, country, region }).sort({ createdAt: -1 }).lean(),
        SuppressedListings.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
    ]);

    const account = (seller?.sellerAccount || []).find((acc) => acc.region === region && acc.country === country);
    const products = account?.products || [];

    if (!products.length) {
        return unavailable(REPORT_ACCOUNT, 'No listings have been synced for this marketplace yet.');
    }

    let active = 0;
    let activeWithStock = 0;
    let outOfStock = 0;
    let inactive = 0;
    let incomplete = 0;
    // Listing issues are captured per listing from the catalogue sync on; a
    // listing with none yet is not the same as one checked and found clean.
    let issuesCaptured = 0;
    let complianceListings = 0;
    for (const product of products) {
        if (Array.isArray(product.listingIssues)) {
            issuesCaptured += 1;
            if (product.listingIssues.some(isComplianceIssue)) complianceListings += 1;
        }
        const status = String(product.status || '').toLowerCase();
        if (status === 'inactive') inactive += 1;
        // "Incomplete" is Amazon's own status and is reported under its own
        // name. Suppression is not a stored status at all — it is counted
        // below from the sources that actually carry it.
        if (status === 'incomplete') incomplete += 1;
        if (status !== 'active') continue;
        active += 1;
        if (num(product.quantity) > 0) activeWithStock += 1;
        else outOfStock += 1;
    }

    // Stranded listings, counted exactly as the dashboard does (Analyse.js +
    // DashboardCalculation.js): the newest batch, ignored when older than a week, unique
    // ASINs among the Active listings.
    const activeAsins = new Set(products.filter((p) => p?.asin && p.status === 'Active').map((p) => p.asin));
    const freshStranded = freshInventoryReportOrNull(strandedDoc, 'Stranded inventory', { userId, country, region }, now);
    const strandedCount = new Set(
        (freshStranded?.strandedUIData || []).flat().filter((item) => item?.asin && activeAsins.has(item.asin)).map((item) => item.asin)
    ).size;

    // AccountHistory is an append-only array; the last two entries are this
    // period and the one it is compared against.
    const entries = [...(history?.accountHistory || [])]
        .filter((entry) => entry?.Date)
        .sort((a, b) => new Date(a.Date) - new Date(b.Date));
    const current = entries[entries.length - 1] || null;
    const previous = entries[entries.length - 2] || null;

    const stats = [
        { label: 'Products', value: summarizeProducts(products).products },
        { label: 'Total listings', value: products.length },
        { label: 'Active', value: active },
        { label: 'Active with stock', value: activeWithStock },
        { label: 'Out of stock', value: outOfStock, tone: outOfStock > 0 ? 'watch' : 'good' },
        { label: 'Inactive', value: inactive, tone: inactive > 0 ? 'watch' : 'good' },
        { label: 'Incomplete', value: incomplete, tone: incomplete > 0 ? 'watch' : 'good' },
    ];

    // Spec 2A. The same count the Buy Box report shows, from the same helper;
    // no tile until a source has reported, since 0 would then be a guess.
    const suppression = collectSuppressed(products, suppressedReport, country);
    if (suppression.captured) {
        stats.push({ label: 'Suppressed', value: suppression.total, tone: suppression.total > 0 ? 'watch' : 'good' });
    }

    // Amazon's own Account Health, which the report has never carried.
    const healthRows = [];
    if (performance) {
        if (performance.ahrScore !== undefined && performance.ahrScore !== null) {
            stats.push({
                label: 'Amazon AHR',
                value: num(performance.ahrScore),
                tone: num(performance.ahrScore) >= 200 ? 'good' : 'watch',
            });
        }
        // The figure travels beside the status where the snapshot carries one.
        // Unit-based On-Time Delivery is Amazon's current metric but US-only;
        // the shipment-based one covers the rest.
        const detail = performance.rateDetails || {};
        // Unit-based OTDR is preferred, unless it measured nothing and the
        // shipment-based one did.
        const unitOtdr = Boolean(performance.unitOnTimeDeliveryRateStatus || isNum(performance.unitOnTimeDeliveryRatePct))
            && !(detail.unitOnTimeDeliveryRate?.basis === 0 && isNum(performance.onTimeDeliveryRatePct));
        const rates = [
            // The channel that carried the orders, where the snapshot says which.
            ['Order Defect Rate', performance.orderDefectRateStatus || performance.orderWithDefectsStatus, performance.orderDefectRatePct, { under: 1 }, detail.orderDefectRate, 'orders'],
            ['Pre-fulfilment cancellations', performance.CancellationRate, performance.cancellationRatePct, { under: 2.5 }, detail.cancellationRate, 'orders'],
            ['Valid Tracking Rate', performance.validTrackingRateStatus, performance.validTrackingRatePct, { over: 95 }, detail.validTrackingRate, 'shipments'],
            ['Late Shipment Rate', performance.lateShipmentRateStatus, performance.lateShipmentRatePct, { under: 4 }, detail.lateShipmentRate, 'orders'],
            unitOtdr
                ? ['On-Time Delivery Rate (units)', performance.unitOnTimeDeliveryRateStatus, performance.unitOnTimeDeliveryRatePct, { over: 90 }, detail.unitOnTimeDeliveryRate, 'units']
                : ['On-Time Delivery Rate', performance.onTimeDeliveryRateStatus, performance.onTimeDeliveryRatePct, { over: 97 }, detail.onTimeDeliveryRate, 'shipments'],
        ];
        for (const [metric, status, pct, threshold, rateInfo, noun] of rates) {
            const row = rateRow(metric, status, pct, threshold, rateInfo, noun);
            if (row) healthRows.push(row);
        }

        const policy = new Map((performance.policyMetrics || []).map((entry) => [entry.key, entry]));
        const listingPolicy = policy.get('listingPolicyViolations');
        if (performance.listingPolicyViolations || listingPolicy) {
            healthRows.push(countRow('Listing policy violations', listingPolicy?.status || performance.listingPolicyViolations, listingPolicy?.count ?? null));
        }

        // Chargebacks are an Order Defect Rate component, measured over the
        // ODR window — which is part of the fact.
        if (isNum(performance.chargebackCount)) {
            const window = performance.odrWindowFrom && performance.odrWindowTo
                ? ` (${formatDate(performance.odrWindowFrom)} to ${formatDate(performance.odrWindowTo)})`
                : '';
            healthRows.push({
                metric: `Chargebacks${window}`,
                status: String(performance.chargebackCount),
                target: '0',
                action: performance.chargebackCount > 0 ? 'Review in Seller Central' : 'None',
            });
        }

        // Spec 2D: Valid Tracking Rate's own shipment counts, so the rate comes
        // with the number of shipments behind it.
        // "0 of 0" says nothing, and is what every FBA-only account reports.
        if (performance.trackedShipmentCount > 0 && isNum(performance.validTrackingCount)) {
            const missing = Math.max(performance.trackedShipmentCount - performance.validTrackingCount, 0);
            healthRows.push({
                metric: 'Shipments without valid tracking',
                status: `${missing.toLocaleString('en-GB')} of ${performance.trackedShipmentCount.toLocaleString('en-GB')}`,
                target: '0',
                // Only flagged when Amazon flags the rate: a handful of untracked
                // shipments inside a healthy rate is not a policy breach.
                action: missing > 0 && healthTone(performance.validTrackingRateStatus) === 'watch' ? 'Add tracking in Seller Central' : 'None',
            });
        }

        // IP and customer complaints always get a row — they are what the spec
        // asks for, and a zero is worth stating. The rest only when non-zero or
        // flagged, and a metric Amazon adds later still appears under its key.
        for (const [key, entry] of policy) {
            if (key === 'listingPolicyViolations') continue;
            const named = POLICY_METRIC_LABELS[key];
            const flagged = (entry.count || 0) > 0 || healthTone(entry.status) === 'watch';
            if (!ALWAYS_SHOWN_POLICY.has(key) && !flagged) continue;
            healthRows.push(countRow(named || humanise(key), entry.status, entry.count));
        }
    }

    // Counted metrics from the V1 report. A count is its own verdict: zero is
    // good, anything above zero wants looking at, so no status mapping applies.
    if (v1Performance) {
        const counted = [
            ['A-to-z Guarantee claims', v1Count(v1Performance.a_z_claims), '0'],
            ['Negative seller feedback', v1Count(v1Performance.negativeFeedbacks), '0'],
            ['Refunds', v1Count(v1Performance.refundsCount), 'Minimise'],
            ['Buyer messages answered in 24h', v1Count(v1Performance.responseUnder24HoursCount), '100%'],
        ];
        for (const [metric, value, target] of counted) {
            if (!value) continue;
            // More replies within 24h is good; for everything else more is bad.
            const isGoodWhenHigher = metric.startsWith('Buyer messages');
            const concerning = isGoodWhenHigher ? false : value.count > 0;
            healthRows.push({
                metric: value.window ? `${metric} (${value.window})` : metric,
                status: String(value.count),
                target,
                action: concerning ? 'Review in Seller Central' : 'None',
            });
        }
    }

    if (strandedCount > 0) {
        healthRows.push({
            metric: 'Stranded inventory',
            status: String(strandedCount),
            target: '0',
            action: 'Fix the listings so this stock can sell',
        });
    }

    // Spec 2B, product compliance: EU GPSR only, and only once listing issues
    // have been captured — a zero before then would be a false all-clear.
    const gpsrApplies = GPSR_MARKETPLACES.has(String(country || '').toUpperCase());
    if (gpsrApplies && issuesCaptured) {
        healthRows.push({
            metric: 'Product compliance issues (EU GPSR)',
            status: `${complianceListings} of ${plural(issuesCaptured, 'listing')}`,
            target: '0',
            action: complianceListings > 0 ? 'Supply the missing product safety details' : 'None',
        });
    }

    if (current) {
        stats.push({
            label: 'SellerQI health',
            value: num(current.HealthScore),
            delta: previous ? round(num(current.HealthScore) - num(previous.HealthScore), 1) : null,
        });
        stats.push({
            label: 'Open issues',
            value: num(current.TotalNumberOfIssues),
            delta: previous ? num(current.TotalNumberOfIssues) - num(previous.TotalNumberOfIssues) : null,
            deltaGoodWhen: 'down',
        });
    }

    const caveats = [];
    if (entries.length < 2) {
        caveats.push('Week-over-week comparison needs at least two weeks of history; only one has been recorded so far.');
    }
    caveats.push('History covers health score, listing counts and issue counts. Other account parameters are measured live and have no weekly history yet.');
    caveats.push('The "Checks" and "Observation / Remarks" columns are written by your account manager and are not part of this live view.');
    // A snapshot taken before the rest of the performance report was parsed
    // has statuses only; policyMetrics is the marker, being absent until then.
    const extendedCaptured = Array.isArray(performance?.policyMetrics);
    const anyRate = [
        performance?.orderDefectRatePct, performance?.lateShipmentRatePct,
        performance?.cancellationRatePct, performance?.validTrackingRatePct,
    ].some(isNum);
    if (performance && !extendedCaptured) {
        caveats.push('Order Defect Rate and the other policy metrics show as a status only in this edition. Their percentages, chargebacks, IP and customer complaints, on-time delivery and missing tracking are read from Amazon\'s performance report from the next sync onwards.');
    } else if (healthRows.length && !anyRate && !performance?.rateDetails) {
        caveats.push('Amazon reported each policy metric as a status without the figure behind it, so Order Defect Rate and the rest show as Good or At risk. The underlying percentages are in Seller Central.');
    }
    if (extendedCaptured && !healthRows.some((row) => row.metric.startsWith('On-Time Delivery'))) {
        caveats.push('Amazon did not report an On-Time Delivery Rate for this marketplace. Its unit-based measure is published for the US only.');
    }
    if (gpsrApplies) {
        caveats.push(issuesCaptured
            ? 'Product compliance counts the GPSR issues Amazon attaches to a listing. Seller Central\'s compliance dashboard and its notifications have no API, so anything raised only there is not counted.'
            : 'EU product compliance (GPSR) is read from the listing issues Amazon returns with each SKU, from the next catalogue sync onwards.');
    }
    // Spec 2B/2C: confirmed to have no Amazon API at all. Named, so their
    // absence reads as a known limit rather than as nothing to report.
    caveats.push('Fair Pricing violations, Voice of Customer, open cases, pending buyer messages and Seller Central case IDs have no Amazon API, so they are not in this live view. Your account manager adds them from Seller Central.');

    return {
        ...REPORT_ACCOUNT,
        available: true,
        // The Tue-Mon week this edition belongs to. Health, listings and issues are the
        // account's state when the report was built; the history rows are the app's own
        // Account History entries.
        date: formatWeek(reportWeek(now)),
        generatedAt: current?.Date || new Date(),
        tone: outOfStock > 0 ? 'watch' : 'good',
        insight: `${outOfStock} of ${products.length} listings out of stock`,
        summary: {
            headline: `${active} active listings, ${activeWithStock} with stock on hand`,
            // The health and issue tiles move week on week.
            comparisonLabel: 'vs last week',
            stats,
            // Amazon's policy metrics, where the performance report supplied them.
            secondaryTable: healthRows.length
                ? {
                    title: 'Account Health',
                    columns: [
                        { key: 'metric', label: 'Metric' },
                        { key: 'status', label: 'Status' },
                        { key: 'target', label: 'Amazon target' },
                        { key: 'action', label: 'Action' },
                    ],
                    rows: healthRows,
                    totalRows: healthRows.length,
                }
                : null,
            // History is the point of this report, so it is the table.
            columns: [
                { key: 'date', label: 'Week' },
                { key: 'healthScore', label: 'Health score', format: 'number' },
                { key: 'totalProducts', label: 'Listings', format: 'number' },
                { key: 'productsWithIssues', label: 'With issues', format: 'number' },
                { key: 'totalIssues', label: 'Total issues', format: 'number' },
            ],
            rows: [...entries].reverse().map((entry) => ({
                date: formatDate(entry.Date),
                healthScore: num(entry.HealthScore),
                // Listings column: new snapshots store TotalListings (TotalProducts is now distinct products); older ones held listings in TotalProducts
                totalProducts: num(entry.TotalListings ?? entry.TotalProducts),
                productsWithIssues: num(entry.ProductsWithIssues),
                totalIssues: num(entry.TotalNumberOfIssues),
            })),
            emptyMessage: 'No weekly history has been recorded for this account yet.',
        },
        highlights: [
            outOfStock
                ? highlight(`${outOfStock} of ${products.length} listings are active but out of stock.`, 'watch')
                : highlight(`All ${active} active listings are carrying stock.`, 'good'),
            ...(current && previous
                ? [(() => {
                    const delta = num(current.TotalNumberOfIssues) - num(previous.TotalNumberOfIssues);
                    if (delta === 0) return highlight('Open issues are unchanged week on week.');
                    return highlight(
                        `Open issues ${delta < 0 ? 'fell' : 'rose'} by ${Math.abs(delta)} week on week.`,
                        delta < 0 ? 'good' : 'watch'
                    );
                })()]
                : []),
            ...(healthRows.some((r) => r.action !== 'None')
                ? [highlight(
                    `Amazon flags ${healthRows.filter((r) => r.action !== 'None').map((r) => r.metric).join(', ')} as needing attention.`,
                    'watch'
                )]
                : healthRows.length
                    ? [highlight('Every Amazon policy metric is within target.', 'good')]
                    : []),
            ...(incomplete ? [highlight(`${plural(incomplete, 'listing')} ${verb(incomplete, 'is', 'are')} incomplete and will not sell until finished.`, 'watch')] : []),
            ...(suppression.total
                ? [highlight(`${plural(suppression.total, 'listing')} suppressed by Amazon and hidden from shoppers - see the Buy Box report for each reason.`, 'watch')]
                : []),
            ...(gpsrApplies && complianceListings
                ? [highlight(`${plural(complianceListings, 'listing')} ${verb(complianceListings, 'carries', 'carry')} an EU product safety (GPSR) issue and risk removal until the details are supplied.`, 'watch')]
                : []),
            // Spec 2F. The opportunity engine already ranks these and puts a
            // figure against each; the report just carries its top few rather
            // than inventing a second, competing ranking.
            ...(opportunities?.opportunities?.length
                ? opportunities.opportunities.slice(0, 3).map((item) => highlight(
                    `${item.title}${item.amount ? ` - about ${cash(country, item.amount)} at stake` : ''}${item.count ? ` across ${plural(item.count, 'product')}` : ''}.`,
                    'watch'
                ))
                : []),
            ...(opportunities?.totalEstimatedRecovery
                ? [highlight(`${cash(country, opportunities.totalEstimatedRecovery)} is recoverable in total across every opportunity we have ranked.`)]
                : []),
        ],
        caveats,
    };
};

/* -------------------------------------------------------- 3. weekly buy box */

const REPORT_BUYBOX = { key: 'buybox', name: 'Weekly Buybox Report', cadence: 'WEEKLY', format: 'xlsx', tableTitle: 'ASINs losing the Buy Box' };

/**
 * BuyBoxData holds a daily Data Kiosk snapshot per marketplace: win/lose status
 * and the trend against last week come straight out of it. It is an aggregate
 * though — ownership percentages, sessions, units — with no offers in it, so
 * the competing seller and their price come from CompetitiveOffers, which is
 * fetched from Amazon's Product Pricing API for the contested ASINs only.
 *
 * THE GAP IS COMPUTED FROM LANDED PRICES, NOT LIST PRICES
 * The catalogue's `price` is a list price with no delivery in it. Comparing it
 * against a Buy Box landed price would report a gap wrong by the whole shipping
 * charge, and would call us "cheaper" while the shopper pays more. So the gap
 * uses our own landed price as Amazon reports it, and an ASIN whose offer we
 * cannot see gets no gap at all rather than a misleading one.
 */
const buildBuyBox = async (userId, country, region, { now = new Date() } = {}) => {
    // The newest Data Kiosk day INSIDE the reporting week (Tue-Mon), never a day from the
    // next week: a copy rebuilt or downloaded later must show what was sent.
    const week = reportWeek(now);
    const weekLastYmd = toYmd(week.lastDay);
    // Empty days (totalProducts 0) are "no data", not "everything lost", and a
    // day captured twice must not count as two snapshots in the losing streak.
    const base = { User: userId, country, region, totalProducts: { $gt: 0 } };
    const [dayList, seller, pricing, suppressedReport] = await Promise.all([
        BuyBoxData.distinct('date', { ...base, date: { $lte: weekLastYmd } }),
        Seller.findOne({ User: userId }).select('sellerAccount').lean(),
        CompetitiveOffers.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
        SuppressedListings.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
    ]);

    // One capture (the newest) for each of the 8 newest days, fetched per day: some
    // accounts store 20+ captures a day, so "the newest N documents" can cover a
    // single day and silently drop the rest of the week.
    const newestDays = [...new Set((dayList || []).map((d) => String(d).slice(0, 10)))].sort().reverse().slice(0, 8);
    const perDay = await Promise.all(newestDays.map(async (ymd) => {
        const docs = await BuyBoxData.find({ ...base, date: ymd }).sort({ createdAt: -1 }).limit(1).lean();
        return (docs || []).find((doc) => String(doc.date || '').slice(0, 10) === ymd) || null;
    }));
    const snapshots = latestCapturePerBuyBoxDay(perDay.filter(Boolean), 8);
    const latest = snapshots[0];
    if (!latest) {
        return unavailable(REPORT_BUYBOX, 'No Buy Box data has been fetched for this marketplace yet.');
    }

    // The week's days Amazon has delivered (one capture each). Ownership is averaged over
    // all of them; winning/losing counts and the action list stay on the newest day, the
    // current state a manager acts on.
    const shownYmd = String(latest.date || '').slice(0, 10);
    const startYmd = toYmd(week.start);
    const weekSnapshots = snapshots.filter((s) => {
        const ymd = String(s.date || '').slice(0, 10);
        return ymd >= startYmd && ymd <= weekLastYmd;
    });
    const weekYmds = weekSnapshots.map((s) => String(s.date).slice(0, 10)).sort();
    const shownDay = formatDay(`${shownYmd}T00:00:00.000Z`);
    let dayCaveat = null;
    if (!weekSnapshots.length) {
        dayCaveat = `Amazon has not sent any Buy Box data for the week ${formatWeek(week)} yet, so this shows the newest day available, ${shownDay}.`;
    } else {
        const present = new Set(weekYmds);
        const notIn = ymdRange(week.start, week.lastDay).filter((ymd) => !present.has(ymd));
        const span = weekYmds.length === 1
            ? formatDay(`${weekYmds[0]}T00:00:00.000Z`)
            : `${formatDay(`${weekYmds[0]}T00:00:00.000Z`)} – ${formatDay(`${weekYmds[weekYmds.length - 1]}T00:00:00.000Z`)}`;
        dayCaveat = notIn.length
            ? `Buy Box ownership is the average of ${span} (${weekYmds.length} of the week's 7 days); ${listDays(notIn)} ${notIn.length === 1 ? 'is' : 'are'} not in yet (Amazon sends Buy Box data 2-3 days late). Winning and losing counts are for ${shownDay}, the newest day.`
            : `Buy Box ownership is the average of all 7 days of the week. Winning and losing counts are for ${shownDay}, the newest day.`;
    }

    // ASIN -> {sku, price} so the report reads per SKU, the way the buy box
    // alert service already joins these two collections.
    const account = (seller?.sellerAccount || []).find((acc) => acc.region === region && acc.country === country);
    const byAsin = new Map();
    for (const product of account?.products || []) {
        if (product.asin && !byAsin.has(product.asin)) {
            byAsin.set(product.asin, { sku: product.sku || '', price: num(product.price), title: product.itemName || '' });
        }
    }
    // Listings Amazon is actively suppressing. Reported here because a
    // suppressed listing cannot be bought at all, which outranks losing the
    // Buy Box on the same page.
    const suppression = collectSuppressed(account?.products || [], suppressedReport, country);
    const suppressed = suppression.rows;

    // Absent until the pricing fetch has run at least once. Absent is reported
    // as an em dash, never as "no competitor" — the two look identical in a
    // table and mean opposite things.
    const offersByAsin = new Map((pricing?.items || []).map((item) => [item.asin, item]));
    const pricingCaptured = Boolean(pricing);
    const pricingFetchedAt = pricing?.createdAt || null;

    const losing = latest.asinBuyBoxData?.filter((row) => num(row.buyBoxPercentage) === 0) || [];

    // Session-weighted, not a flat mean: an ASIN nobody visits should not move
    // the account's headline ownership as much as one carrying the traffic.
    // Every ASIN-day of the week counts; with no day in the week, the newest day.
    const ownershipRows = (weekSnapshots.length ? weekSnapshots : [latest]).flatMap((s) => s.asinBuyBoxData || []);
    // Per ASIN, its own ownership averaged over the week's days it appeared in.
    const weekByAsin = new Map();
    for (const row of ownershipRows) {
        const asin = row.childAsin || '';
        const acc = weekByAsin.get(asin) || { sum: 0, days: 0 };
        acc.sum += num(row.buyBoxPercentage);
        acc.days += 1;
        weekByAsin.set(asin, acc);
    }
    const weekOwnershipOf = (asin) => {
        const acc = weekByAsin.get(asin || '');
        return acc && acc.days ? round(acc.sum / acc.days, 1) : null;
    };
    const sessionTotal = ownershipRows.reduce((sum, row) => sum + (row.sessions || 0), 0);
    const weightedOwnership = sessionTotal
        ? round(ownershipRows.reduce((sum, row) => sum + num(row.buyBoxPercentage) * (row.sessions || 0), 0) / sessionTotal, 1)
        : (ownershipRows.length
            ? round(ownershipRows.reduce((sum, row) => sum + num(row.buyBoxPercentage), 0) / ownershipRows.length, 1)
            : 0);
    const total = latest.totalProducts || latest.asinBuyBoxData?.length || 0;

    // ASIN -> buy box % for each snapshot, indexed once. Scanning the snapshot
    // arrays per losing ASIN instead would be O(losing x snapshots x catalogue),
    // which on a large catalogue is millions of comparisons per request.
    const snapshotIndex = snapshots.map((snapshot) => {
        const index = new Map();
        for (const row of snapshot.asinBuyBoxData || []) {
            index.set(row.childAsin || '', num(row.buyBoxPercentage));
        }
        return index;
    });

    // How many consecutive snapshots an ASIN has held 0% — the "weeks losing"
    // column. Extends the last-vs-second-last comparison the alert service does.
    // Stops at the first snapshot where it held the Buy Box, or where it is
    // absent: an unlisted ASIN breaks the run rather than silently extending it.
    const consecutiveLosing = (asin) => {
        let streak = 0;
        for (const index of snapshotIndex) {
            if (index.get(asin) === 0) streak += 1;
            else break;
        }
        return streak;
    };

    /**
     * The four pricing fields for one contested ASIN.
     *
     * Every one of them can legitimately be unknown, and each unknown means
     * something different: not fetched yet, fetched but Amazon withheld the
     * seller id, fetched but nobody holds the Buy Box, fetched but our own
     * offer was not in the returned list. None of those is "no gap", so none
     * of them is reported as a number.
     */
    const pricingFor = (asin, catalogPrice) => {
        if (!pricingCaptured) return { competingSeller: null, competingPrice: null, priceGap: null, pricingFlag: '-' };

        const item = offersByAsin.get(asin);
        if (!item || item.error) return { competingSeller: null, competingPrice: null, priceGap: null, pricingFlag: '-' };

        const competingPrice = item.buyBoxPrice ?? null;
        // Our landed price where Amazon showed us our own offer; the catalogue
        // list price only as a last resort, and then flagged as such, because
        // it has no delivery in it.
        const ourLanded = item.ourLandedPrice ?? null;
        const basis = ourLanded ?? (catalogPrice || null);

        const gap = (competingPrice !== null && basis !== null) ? round(basis - competingPrice, 2) : null;

        let flag = '-';
        if (gap !== null) {
            // A penny either way is not a pricing decision worth a flag.
            if (gap > 0.009) flag = 'Priced above';
            else if (gap < -0.009) flag = 'Priced below';
            else flag = 'Matched';
        } else if (competingPrice === null) {
            // Amazon answered, and nobody holds the Buy Box. Worth its own
            // words: there is no competitor to undercut.
            flag = 'No Buy Box holder';
        }

        return {
            competingSeller: item.buyBoxSellerId || null,
            competingPrice,
            ourLandedPrice: ourLanded,
            priceGap: gap,
            pricingFlag: flag,
            // Set when the gap leans on the catalogue price, so the caveat can
            // name how many rows are affected instead of blanket-hedging.
            gapFromListPrice: gap !== null && ourLanded === null,
            competitorIsFba: Boolean(item.buyBoxIsFba),
            offerCount: item.totalOfferCount || 0,
        };
    };

    const rows = losing
        .map((row) => {
            const match = byAsin.get(row.childAsin) || {};
            const priced = pricingFor(row.childAsin, match.price || null);
            return {
                asin: row.childAsin,
                sku: match.sku || '-',
                productName: match.title || '',
                ourPrice: match.price || null,
                status: 'Losing',
                // Amazon's own ownership figure for the period, which is the
                // difference between "lost it once" and "never holds it".
                ownership: round(num(row.buyBoxPercentage), 1),
                weekOwnership: weekOwnershipOf(row.childAsin),
                periodsLosing: consecutiveLosing(row.childAsin),
                sessions: row.sessions || 0,
                unitsOrdered: row.unitsOrdered || 0,
                detailPage: detailPageUrl(row.childAsin, country),
                ...priced,
                // Amazon returns a merchant token, not a storefront name, and
                // there is no endpoint that turns one into the other. The token
                // is what identifies the competitor, so it is what we show.
                competingSeller: priced.competingSeller || '-',
            };
        })
        .sort((a, b) => b.periodsLosing - a.periodsLosing || b.sessions - a.sessions);

    // Counted from the rows themselves rather than the raw fetch: these are
    // the contested ASINs the report actually shows, which is what the tiles
    // are describing.
    const pricedRows = rows.filter((row) => row.competingPrice !== null && row.competingPrice !== undefined);
    const above = pricedRows.filter((row) => row.pricingFlag === 'Priced above');
    const listPriceRows = rows.filter((row) => row.gapFromListPrice);
    const unknownSeller = pricedRows.filter((row) => row.competingSeller === '-');
    // The biggest amount we are asking over the Buy Box holder — the single
    // number a manager acts on first.
    const widestGap = above.reduce((worst, row) => (worst && worst.priceGap >= row.priceGap ? worst : row), null);
    // Stats carry their currency through `format: 'currency'`, but prose does
    // not, so the highlight names the code Amazon returned with the offers.
    const pricingCurrency = (pricing?.items || []).map((item) => item.currency).find(Boolean) || '';
    const money = (value) => `${pricingCurrency} ${Math.abs(value).toFixed(2)}`.trim();

    return {
        ...REPORT_BUYBOX,
        available: true,
        date: latest.date ? formatDate(latest.date) : formatDate(latest.createdAt),
        generatedAt: latest.createdAt,
        tone: losing.length > 0 ? 'watch' : 'good',
        insight: `${losing.length} of ${total} ASINs losing buy box`,
        summary: {
            headline: `${latest.productsWithBuyBox || 0} of ${total} ASINs currently hold the Buy Box`,
            stats: [
                { label: 'ASINs tracked', value: total },
                { label: 'Winning', value: latest.productsWithBuyBox || 0, tone: 'good' },
                { label: 'Losing', value: losing.length, tone: losing.length > 0 ? 'watch' : 'good' },
                { label: 'Below 50%', value: latest.productsWithLowBuyBox || 0, tone: (latest.productsWithLowBuyBox || 0) > 0 ? 'watch' : 'good' },
                { label: 'Buy Box ownership', value: weightedOwnership, format: 'percent', tone: weightedOwnership >= 90 ? 'good' : 'watch' },
                { label: 'Days of the week in report', value: weekSnapshots.length },
                { label: 'Snapshots on file', value: snapshots.length },
                // Only once a source has reported: before that, 0 is not known.
                ...(suppression.captured
                    ? [{ label: 'Suppressed listings', value: suppression.total, tone: suppression.total > 0 ? 'watch' : 'good' }]
                    : []),
                // Only once pricing has actually run. A "0 priced above" tile
                // on an account that was never fetched is a false all-clear.
                ...(pricingCaptured && rows.length
                    ? [{
                        label: 'Priced above Buy Box',
                        value: above.length,
                        tone: above.length > 0 ? 'watch' : 'good',
                    }]
                    : []),
                ...(widestGap
                    ? [{ label: 'Widest price gap', value: widestGap.priceGap, format: 'money', tone: 'watch' }]
                    : []),
            ],
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'asin', label: 'ASIN' },
                { key: 'ourPrice', label: 'Our price', format: 'money' },
                { key: 'competingPrice', label: 'Buy Box price', format: 'money' },
                { key: 'priceGap', label: 'Gap', format: 'money' },
                { key: 'pricingFlag', label: 'Pricing' },
                { key: 'competingSeller', label: 'Buy Box seller' },
                { key: 'status', label: 'Status' },
                { key: 'ownership', label: 'Buy Box %', format: 'percent' },
                { key: 'weekOwnership', label: 'Week avg Buy Box %', format: 'percent' },
                { key: 'periodsLosing', label: 'Snapshots losing', format: 'number' },
                { key: 'sessions', label: 'Sessions', format: 'number' },
                { key: 'unitsOrdered', label: 'Units', format: 'number' },
            ],
            rows,
            // An empty table here is the GOOD outcome, not missing data. Say so,
            // otherwise the panel renders stats above blank space.
            emptyMessage: 'Every tracked ASIN currently holds the Buy Box. Nothing to action.',
            // Its own table: suppression is a different failure from losing the
            // Buy Box, and mixing them would imply a competitor is involved.
            secondaryTable: suppressed.length
                ? {
                    title: 'Suppressed listings',
                    columns: [
                        { key: 'sku', label: 'SKU' },
                        { key: 'productName', label: 'Product' },
                        { key: 'enforcement', label: 'Enforcement' },
                        { key: 'exempt', label: 'Exempt' },
                        { key: 'reason', label: 'Reason' },
                    ],
                    rows: suppressed.slice(0, 25),
                    totalRows: suppression.total,
                }
                : null,
        },
        highlights: [
            losing.length
                ? highlight(`${plural(losing.length, 'ASIN')} of ${total} lost the Buy Box in the latest snapshot.`, 'watch')
                : highlight(`All ${total} tracked ASINs held the Buy Box in the latest snapshot.`, 'good'),
            ...(rows[0]?.periodsLosing > 1
                ? [highlight(`${rows[0].sku !== '-' ? rows[0].sku : rows[0].asin} has been losing for ${rows[0].periodsLosing} consecutive snapshots - the longest run on the account.`, 'watch')]
                : []),
            ...((latest.productsWithLowBuyBox || 0) > 0
                ? [highlight(`${plural(latest.productsWithLowBuyBox, 'ASIN')} held the Buy Box less than half the time.`, 'watch')]
                : []),
            ...(suppression.total
                ? [highlight(
                    `${plural(suppression.total, 'listing')} suppressed by Amazon and not visible to shoppers - a harder block on sales than losing the Buy Box.`,
                    'watch'
                )]
                : []),
            ...(suppression.atRisk
                ? [highlight(`${plural(suppression.atRisk, 'listing')} Amazon marks as at risk of suppression; still visible, but worth fixing first.`, 'watch')]
                : []),
            ...(widestGap
                ? [highlight(
                    `${widestGap.sku !== '-' ? widestGap.sku : widestGap.asin} is ${money(widestGap.priceGap)} above the Buy Box holder - the widest gap on the account.`,
                    'watch'
                )]
                : []),
            ...(pricingCaptured && rows.length && !above.length && pricedRows.length
                ? [highlight(
                    `None of the ${plural(pricedRows.length, 'contested ASIN')} is priced above the Buy Box holder, so price is not what is costing the Buy Box here.`,
                    'good'
                )]
                : []),
        ],
        caveats: [
            ...(dayCaveat ? [dayCaveat] : []),
            ...(pricingCaptured
                ? [
                    `Buy Box prices were read from Amazon's offer feed on ${formatDate(pricingFetchedAt)} and move daily.`,
                    // Amazon returns a merchant token and no endpoint converts
                    // one to a storefront name, so say what the column is.
                    ...(unknownSeller.length
                        ? [`Amazon withheld the seller identity on ${plural(unknownSeller.length, 'contested ASIN')}; the price and gap for those are still exact.`]
                        : ['The Buy Box seller is shown as Amazon\'s merchant token. Amazon does not publish a way to resolve one to a storefront name.']),
                    ...(listPriceRows.length
                        ? [`On ${plural(listPriceRows.length, 'ASIN')} our own offer was not in Amazon's returned list, so the gap uses our catalogue list price, which excludes delivery.`]
                        : []),
                    ...((pricing?.asinsRequested || 0) > (pricing?.items?.length || 0)
                        ? [`Pricing covered ${pricing.items.length} of ${pricing.asinsRequested} contested ASINs; the rest were cut by the per-run batch cap.`]
                        : []),
                ]
                : ['The competing seller and their price are fetched from Amazon\'s offer feed for contested ASINs only, from the next sync onwards. This edition shows them as not captured.']),
            ...(suppression.reportUsable
                ? [`Suppressed listings combine Amazon's Suppressed Listings Report, read on ${formatDate(suppression.reportFetchedAt)}, with the enforcement on each listing's own issues.`]
                : suppression.reportUnreadable
                    ? ["Amazon's Suppressed Listings Report arrived in a layout that could not be read, so only the enforcement on each listing's own issues is counted."]
                    : ["Suppression is read from the listing issues Amazon returns with each SKU. Amazon's Suppressed Listings Report is added to it once it has first been fetched."]),
            // Spec 1: there is no API for Seller Central support cases.
            'Case IDs for Buy Box or suppression disputes live in Seller Central, which has no case API. Your account manager adds them.',
        ],
    };
};

/* --------------------------------------------------- 4. FBA aged inventory */

const REPORT_AGED = { key: 'fba-aged-inventory', name: 'FBA Aged Inventory', cadence: 'MONTHLY', format: 'xlsx', tableTitle: 'Ageing stock by ASIN' };

/**
 * Age bands come from GET_FBA_INVENTORY_PLANNING_DATA. Only the fee-bearing
 * columns (181 days and older) are stored, so the two youngest bands the full
 * report wants are genuinely absent rather than zero — hence the caveat, and
 * hence "of the units we can see" in the headline.
 */
const buildAgedInventory = async (userId, country, region, { now = new Date() } = {}) => {
    // Never a snapshot taken after the report's moment, so a later rebuild shows what was sent.
    const asOf = { $lte: now };
    const [latest, removals] = await Promise.all([
        FbaInventoryPlanningData.findOne({ User: userId, country, region, createdAt: asOf }).sort({ createdAt: -1 }).lean(),
        // Stock already on its way out, so it is not planned for removal twice.
        RemovalOrders.findOne({ User: userId, country, region, createdAt: asOf }).sort({ createdAt: -1 }).lean(),
    ]);

    const items = latest?.data || [];
    if (!items.length) {
        const stocked = await hasFbaStock(userId, country, region);
        return unavailable(
            REPORT_AGED,
            stocked
                ? 'No FBA stock in this marketplace has aged past 180 days, so Amazon has no ageing report to give.'
                : 'No FBA inventory in this marketplace, so there is nothing ageing.'
        );
    }

    // Amazon's narrow bands, recombined into the bands the report is read in.
    let band181to270 = 0;
    let band271to365 = 0;
    let band365plus = 0;
    let unfulfillable = 0;

    for (const item of items) {
        band181to270 += num(item.quantity_to_be_charged_ais_181_210_days)
            + num(item.quantity_to_be_charged_ais_211_240_days)
            + num(item.quantity_to_be_charged_ais_241_270_days);
        band271to365 += num(item.quantity_to_be_charged_ais_271_300_days)
            + num(item.quantity_to_be_charged_ais_301_330_days)
            + num(item.quantity_to_be_charged_ais_331_365_days);
        band365plus += num(item.quantity_to_be_charged_ais_365_plus_days);
        unfulfillable += num(item.unfulfillable_quantity);
    }

    const aged = band181to270 + band271to365 + band365plus;

    // Spec 6, pending removals. Three states kept apart: never fetched, fetched
    // but unreadable, and read — only the last may say "none pending".
    const removalsRead = Boolean(removals) && !removals.unreadable;
    const pendingLines = removalsRead ? (removals.lines || []).filter((line) => line.isPending) : [];
    const pendingOrders = removalsRead ? removals.pendingOrderCount || 0 : 0;
    const pendingUnits = removalsRead ? removals.pendingUnits || 0 : 0;

    return {
        ...REPORT_AGED,
        available: true,
        // A stock snapshot, not a period total: say when it was taken, not a month name
        // that reads like the month it covers.
        date: `As of ${formatDate(latest.createdAt)}`,
        generatedAt: latest.createdAt,
        tone: band365plus > 0 ? 'watch' : 'neutral',
        insight: `${plural(items.length, 'ASIN')} tracked, ${plural(band365plus, 'unit')} over 365 days`,
        summary: {
            headline: `${aged} ageing units across ${items.length} ASINs`,
            stats: [
                { label: 'ASINs tracked', value: items.length },
                { label: '181–270 days', value: band181to270 },
                { label: '271–365 days', value: band271to365, tone: band271to365 > 0 ? 'watch' : 'neutral' },
                { label: '365+ days', value: band365plus, tone: band365plus > 0 ? 'watch' : 'neutral' },
                { label: 'Unfulfillable', value: unfulfillable, tone: unfulfillable > 0 ? 'watch' : 'neutral' },
                ...(removalsRead
                    ? [
                        { label: 'Pending removal orders', value: pendingOrders },
                        { label: 'Units pending removal', value: pendingUnits },
                    ]
                    : []),
            ],
            secondaryTable: pendingLines.length
                ? {
                    title: 'Pending removals',
                    columns: [
                        { key: 'orderId', label: 'Order ID' },
                        { key: 'sku', label: 'SKU' },
                        { key: 'orderType', label: 'Type' },
                        { key: 'orderStatus', label: 'Status' },
                        { key: 'requestedQuantity', label: 'Requested', format: 'number' },
                        { key: 'pendingQuantity', label: 'Pending', format: 'number' },
                        { key: 'requestDate', label: 'Requested on' },
                    ],
                    rows: pendingLines.slice(0, 25).map((line) => ({ ...line, requestDate: formatDate(line.requestDate) || line.requestDate })),
                    totalRows: pendingLines.length,
                }
                : null,
            columns: [
                { key: 'asin', label: 'ASIN' },
                { key: 'band181to270', label: '181–270', format: 'number' },
                { key: 'band271to365', label: '271–365', format: 'number' },
                { key: 'band365plus', label: '365+', format: 'number' },
                { key: 'unfulfillable', label: 'Unfulfillable', format: 'number' },
            ],
            rows: items
                .map((item) => ({
                    asin: item.asin,
                    band181to270: num(item.quantity_to_be_charged_ais_181_210_days)
                        + num(item.quantity_to_be_charged_ais_211_240_days)
                        + num(item.quantity_to_be_charged_ais_241_270_days),
                    band271to365: num(item.quantity_to_be_charged_ais_271_300_days)
                        + num(item.quantity_to_be_charged_ais_301_330_days)
                        + num(item.quantity_to_be_charged_ais_331_365_days),
                    band365plus: num(item.quantity_to_be_charged_ais_365_plus_days),
                    unfulfillable: num(item.unfulfillable_quantity),
                }))
                .filter((row) => row.band181to270 || row.band271to365 || row.band365plus || row.unfulfillable)
                .sort((a, b) => b.band365plus - a.band365plus || b.band271to365 - a.band271to365),
            // Also a good outcome: tracked stock exists, none of it is ageing.
            emptyMessage: 'No tracked ASIN is carrying stock older than 180 days.',
        },
        highlights: [
            band365plus
                ? highlight(`${plural(band365plus, 'unit')} have been in FBA for over a year and are accruing the highest storage rate.`, 'watch')
                : highlight('No stock has passed the 365-day mark.', 'good'),
            highlight(`${plural(aged, 'unit')} across ${items.length} ASINs are past 180 days and now incurring aged-storage fees.`, aged ? 'watch' : 'good'),
            ...(unfulfillable
                ? [highlight(`${plural(unfulfillable, 'unit')} ${verb(unfulfillable, 'is', 'are')} unfulfillable and should be removed or disposed of.`, 'watch')]
                : []),
            ...(pendingUnits
                ? [highlight(`${plural(pendingUnits, 'unit')} across ${plural(pendingOrders, 'removal order')} ${verb(pendingUnits, 'is', 'are')} already on their way out - leave them out of any new removal plan.`)]
                : removalsRead
                    ? [highlight('No removal orders are open, so every ageing unit above is still awaiting a decision.')]
                    : []),
        ],
        caveats: [
            'The 0–90 and 91–180 day bands are not shown. Amazon reports them, but only the storage-fee bands (181 days and older) are stored today, so younger stock is not counted here.',
            ...(removalsRead
                ? [`Pending removals cover orders requested in the ${removals.windowStart && removals.windowEnd ? `period ${formatDate(removals.windowStart)} to ${formatDate(removals.windowEnd)}` : 'last 180 days'}.`]
                : removals?.unreadable
                    ? ['Amazon\'s removal order report arrived in a layout that could not be read, so pending removals are not shown.']
                    : ['Pending removals are read from Amazon\'s removal order report from the next sync onwards.']),
            // Spec 6: outlet, coupon or liquidation is an agreed business rule,
            // not something the data decides.
            'The recommended action for each aged ASIN (outlet, coupon or liquidation) is set by your account manager.',
        ],
    };
};

/* -------------------------------------------------------- 5. listings audit */

const REPORT_AUDIT = { key: 'listings-audit', name: 'Listings Audit', cadence: 'QUARTERLY', format: 'xlsx', tableTitle: 'Listing scorecard' };

/** Each listing is scored against these; completion is the share that pass. */
const AUDIT_CHECKS = [
    { key: 'bullets', label: 'Bullet points' },
    { key: 'description', label: 'Description' },
    { key: 'images', label: '5+ images' },
    { key: 'video', label: 'Video' },
    { key: 'aPlus', label: 'A+ Content' },
    { key: 'brandStory', label: 'Brand Story' },
];

/**
 * Joins the catalogue with the content collections.
 *
 * Premium A+ now has a source — Amazon's own A+ Content API, stored separately
 * from the scraper's output — but only from the first sync onwards, so a
 * listing has three possible answers and not two: Yes, No, and not yet asked.
 * The third is an em dash with no tile and its own caveat, because reporting it
 * as No would read as a finding about the listing rather than a gap in ours.
 *
 * Storefront presence and content language still have no source anywhere and
 * are declared out of scope rather than scored as failures, which would
 * understate the audit.
 */
/**
 * One listing's content checks: true (passes), false (a real gap) or null (no
 * data to judge - shown as "Not available" and left out of the score).
 *
 * The rules match what becomes a task, so the report and the task list cannot
 * disagree:
 * - Bullets/description: the scrape returns [] both for "the listing has none" and
 *   for "the scrape could not read them", and getRankings raises no task on [].
 *   Empty is therefore no data, never "Missing".
 * - Images/video: a non-array is no data (checkNumberOfImages/checkIfVideoExists).
 * - A+: an unknown status raises no task (aplusStateOf).
 * - Brand Story: no verdict in a marketplace where no product shows one (36 of 76
 *   in production) - see marketplaceShowsBrandStory.
 * A listing missing from the scrape altogether has no data for any of these.
 */
const listingAuditChecks = (detail, aplusStatus, brandStoryKnown) => {
    const aplusState = aplusStateOf(aplusStatus);
    return {
        bullets: detail?.about_product?.length ? true : null,
        description: detail?.product_description?.length ? true : null,
        images: Array.isArray(detail?.product_photos) ? detail.product_photos.length >= 5 : null,
        video: Array.isArray(detail?.video_url) ? detail.video_url.length > 0 : null,
        aPlus: aplusState === 'unknown' ? null : aplusState === 'present',
        brandStory: detail && brandStoryKnown ? detail.has_brandstory === true : null,
    };
};

const NOT_AVAILABLE = 'Not available';
const yesNo = (value) => (value === null ? NOT_AVAILABLE : value ? 'Yes' : 'No');

const buildListingsAudit = async (userId, country, region) => {
    const [seller, content, aplus, premium] = await Promise.all([
        Seller.findOne({ User: userId }).select('sellerAccount').lean(),
        NumberOfProductReviews.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
        APlusContent.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
        APlusPremium.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).lean(),
    ]);

    const account = (seller?.sellerAccount || []).find((acc) => acc.region === region && acc.country === country);
    // Active listings only, like the task list: an inactive listing's content
    // gaps are not work the seller is asked to do, so scoring them understated
    // the catalogue.
    const products = (account?.products || []).filter((product) => product.status === 'Active');
    if (!products.length) {
        return unavailable(REPORT_AUDIT, account?.products?.length
            ? 'No active listings in this marketplace to audit.'
            : 'No listings have been synced for this marketplace yet.');
    }

    const contentByAsin = new Map((content?.Products || []).map((item) => [item.asin, item]));
    const aplusByAsin = new Map(
        (aplus?.ApiContentDetails || []).map((item) => [item.Asins, String(item.status || '').toUpperCase()])
    );
    // Premium is a separate tier, not a stronger A+ — a listing can have
    // standard A+ and no Premium. Absent until the A+ Content API has run, and
    // absent is reported as "not captured" rather than as "No".
    const premiumByAsin = new Map((premium?.documents || []).map((doc) => [doc.asin, doc.isPremium]));
    const premiumCaptured = Boolean(premium);

    const brandStoryKnown = marketplaceShowsBrandStory(content?.Products);

    const passCount = Object.fromEntries(AUDIT_CHECKS.map((check) => [check.key, 0]));
    const failCount = Object.fromEntries(AUDIT_CHECKS.map((check) => [check.key, 0]));

    let passed = 0;
    let scored = 0;
    let anyNotAvailable = false;
    const rows = [];

    for (const product of products) {
        const detail = contentByAsin.get(product.asin);
        const aplusStatus = aplusByAsin.get(product.asin) || '';

        const checks = listingAuditChecks(detail, aplusStatus, brandStoryKnown);

        let listingPassed = 0;
        let listingScored = 0;
        for (const check of AUDIT_CHECKS) {
            const value = checks[check.key];
            if (value === null) {
                anyNotAvailable = true;
                continue;
            }
            listingScored += 1;
            if (value) {
                passCount[check.key] += 1;
                listingPassed += 1;
            } else {
                failCount[check.key] += 1;
            }
        }
        passed += listingPassed;
        scored += listingScored;
        const gaps = listingScored - listingPassed;

        rows.push({
            asin: product.asin,
            sku: product.sku || '',
            productName: product.itemName || '',
            status: product.status || '',
            // The actual counts and flags, rather than a pass/fail that hides
            // whether a listing has three images or nine.
            images: detail?.product_photos?.length || 0,
            video: yesNo(checks.video),
            brandStory: yesNo(checks.brandStory),
            aPlus: yesNo(checks.aPlus),
            bullets: detail?.about_product?.length || 0,
            // Em dash, not "No", until the A+ Content API has run at least once:
            // "not captured" and "not Premium" are different statements.
            aPlusPremium: premiumCaptured ? (premiumByAsin.get(product.asin) ? 'Yes' : 'No') : '-',
            price: num(product.price),
            detailPage: detailPageUrl(product.asin, country),
            // Listing Quality Score: the share of the checks we could judge that
            // pass, on a 1-10 scale. A listing with nothing to judge has no score.
            lqs: listingScored ? round((listingPassed / listingScored) * 10, 1) : null,
            score: listingScored ? `${listingPassed}/${listingScored}` : '-',
            // Only real gaps: "Not available" is a gap in our data, not the listing.
            missing: AUDIT_CHECKS.filter((check) => checks[check.key] === false).map((check) => check.label).join(', ') || '-',
            gaps,
        });
    }

    // Null when nothing could be judged (no capture yet): the rows still carry
    // A+ Premium and the "Not available" cells, but there is no score to state.
    const completion = scored ? Math.round((passed / scored) * 100) : null;
    rows.sort((a, b) => b.gaps - a.gaps);

    return {
        ...REPORT_AUDIT,
        available: true,
        date: formatDate(content?.createdAt || new Date()),
        generatedAt: content?.createdAt || new Date(),
        tone: completion !== null && completion >= 80 ? 'good' : 'neutral',
        // This marketplace's own listings. It used to say "across N
        // marketplaces", counting every connected one, while the figure only
        // ever covered this one — wrong as soon as reports became account-wide.
        insight: completion === null
            ? `No listing content captured yet for ${plural(products.length, 'listing')}`
            : `${completion}% completion across ${plural(products.length, 'listing')}`,
        summary: {
            headline: `${products.length} listings reviewed against ${AUDIT_CHECKS.length} content checks`,
            stats: [
                { label: 'Completion', value: completion, format: 'percent', tone: completion === null ? 'neutral' : completion >= 80 ? 'good' : 'watch' },
                { label: 'Listings reviewed', value: products.length },
                // A check no listing could be judged on (e.g. Brand Story in a
                // gated marketplace) shows a dash, not "0 listings have it".
                ...AUDIT_CHECKS.map((check) => (passCount[check.key] + failCount[check.key] === 0
                    ? { label: check.label, value: null, tone: 'neutral' }
                    : {
                        label: check.label,
                        value: passCount[check.key],
                        tone: failCount[check.key] === 0 ? 'good' : 'watch',
                    })),
                ...(premiumCaptured
                    ? [{
                        label: 'A+ Premium',
                        value: products.filter((p) => premiumByAsin.get(p.asin)).length,
                    }]
                    : []),
            ],
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'productName', label: 'Product' },
                { key: 'status', label: 'Status' },
                { key: 'images', label: 'Images', format: 'number' },
                { key: 'video', label: 'Video' },
                { key: 'brandStory', label: 'Brand Story' },
                { key: 'aPlus', label: 'A+' },
                { key: 'aPlusPremium', label: 'A+ Premium' },
                { key: 'lqs', label: 'LQS /10', format: 'number' },
                { key: 'missing', label: 'Missing' },
            ],
            rows,
        },
        highlights: [
            ...(completion === null
                ? [highlight('No listing content has been captured for these listings yet, so no check could be scored.')]
                : [highlight(
                    `Catalogue is ${completion}% complete against the content checks we could judge.`,
                    completion >= 80 ? 'good' : 'watch'
                )]),
            // The check that fails most often is the single most useful line here.
            ...(completion === null ? [] : (() => {
                const worst = [...AUDIT_CHECKS]
                    .map((check) => ({ check, missing: failCount[check.key] }))
                    .sort((a, b) => b.missing - a.missing)[0];
                return worst && worst.missing > 0
                    ? [highlight(`${worst.check.label} is the widest gap - missing on ${worst.missing} of ${products.length} listings.`, 'watch')]
                    : [highlight('Every listing passes all content checks we could judge.', 'good')];
            })()),
            ...(rows[0]?.gaps
                ? [highlight(`${rows[0].sku || rows[0].asin} needs the most work, failing ${rows[0].gaps} of ${rows[0].score.split('/')[1]} checks.`, 'watch')]
                : []),
        ],
        caveats: [
            ...(premiumCaptured
                ? ['Storefront presence and content language are not audited - neither is available from the data we hold.']
                : ['Premium A+ is captured from the next A+ Content sync onwards; this edition shows it as not captured. Storefront presence and content language are not audited - neither is available from the data we hold.']),
            'Only active listings are audited.',
            ...(anyNotAvailable
                ? ['"Not available" means the listing content we captured could not answer that check (for example, no bullet points or description were read); it is left out of the score rather than counted as missing.']
                : []),
            ...(!brandStoryKnown
                ? ['Brand Story is not scored: none of the listings we captured shows one, which usually means the brand is not in Amazon Brand Registry (required for Brand Story) or the capture cannot see it.']
                : []),
        ],
    };
};

/* -------------------------------------------------------- 6. review requests */

const REPORT_REVIEWS = { key: 'review-requests', name: 'Review Requests', cadence: 'WEEKLY', format: 'docx', tableTitle: 'Review request funnel' };

/**
 * The review-request results of ONE reporting week, with every order counted exactly once.
 *
 * The week is reportWeek(): Tuesday to Monday, the week ending the day before the Tuesday
 * send. Consecutive editions meet exactly, so nothing is reported twice and nothing falls
 * between two reports, however late a run starts or how often it is retried or test-sent.
 *
 * An order is counted in the week its FINAL result became known, and never again:
 *   - request sent by SellerQI          -> week of reviewRequestLastSentAt
 *   - already requested (Seller Central) -> week of reviewRequestLastSentAt
 *   - failed                             -> week of reviewRequestFailedAt
 *   - window closed without a request    -> week the order turned maxOrderAgeDays old, split
 *     into "Amazon never allowed it", "allowed but not sent" and "never checked".
 * Orders still inside their window are not counted yet: an order Amazon said "no" to is
 * re-checked every few days, and counting those checks would repeat it week after week.
 *
 * (Counting orders PURCHASED in the week, as this used to, showed a fraction of the requests
 * really sent: Amazon only allows a request from about 5 days after delivery.)
 */
/** Kept for scripts/verifyEsfReportData.js and older callers: the shared reporting week. */
const reviewReportWeek = reportWeek;

const buildReviewRequests = async (userId, country, region, { now = new Date() } = {}) => {
    const newest = await ReviewOrder.findOne({ User: userId, country, region })
        .sort({ purchaseDate: -1 })
        .select('purchaseDate')
        .lean();

    if (!newest?.purchaseDate) {
        return unavailable(REPORT_REVIEWS, 'No orders have been ingested for review requests yet.');
    }

    const { start, end } = reviewReportWeek(now);
    const newestOrderDay = new Date(`${toYmd(new Date(newest.purchaseDate))}T00:00:00.000Z`);
    // Orders newer than this are not in SellerQI yet, so they cannot have been handled.
    const daysBehind = Math.round((new Date(`${toYmd(now)}T00:00:00.000Z`) - newestOrderDay) / 86400000);

    // Orders whose request window closed during the week: purchased exactly
    // maxOrderAgeDays before it. The sender never looks at them again.
    const closedFrom = addDays(start, -ORDER_CONFIG.maxOrderAgeDays);
    const closedTo = addDays(end, -ORDER_CONFIG.maxOrderAgeDays);

    const inWeek = { $gte: start, $lt: end };
    const between = (field, from, to) => ({ $and: [{ $gte: [field, from] }, { $lt: [field, to] }] });
    const sentInWeek = { $and: [
        { $eq: ['$reviewRequestStatus', 'sent'] },
        between('$reviewRequestLastSentAt', start, end),
    ] };
    const isExternal = { $eq: ['$reviewRequestError', SENT_EXTERNALLY_NOTE] };
    const closedInWeek = { $and: [
        { $eq: ['$reviewRequestStatus', 'not_requested'] },
        between('$purchaseDate', closedFrom, closedTo),
    ] };
    const count = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });

    const [[week = {}] = [], user] = await Promise.all([
        ReviewOrder.aggregate([
            {
                $match: {
                    User: toObjectId(userId),
                    country,
                    region,
                    $or: [
                        { reviewRequestStatus: 'sent', reviewRequestLastSentAt: inWeek },
                        { reviewRequestStatus: 'failed', reviewRequestFailedAt: inWeek },
                        { reviewRequestStatus: 'not_requested', purchaseDate: { $gte: closedFrom, $lt: closedTo } },
                    ],
                },
            },
            {
                $group: {
                    _id: null,
                    sent: count({ $and: [sentInWeek, { $not: [isExternal] }] }),
                    alreadyRequested: count({ $and: [sentInWeek, isExternal] }),
                    failed: count({ $and: [
                        { $eq: ['$reviewRequestStatus', 'failed'] },
                        between('$reviewRequestFailedAt', start, end),
                    ] }),
                    closedNotAllowed: count({ $and: [closedInWeek, { $eq: ['$canRequestReview', false] }] }),
                    closedNotSent: count({ $and: [closedInWeek, { $eq: ['$canRequestReview', true] }] }),
                    closed: count(closedInWeek),
                },
            },
        ]),
        User.findById(userId).select('reviewRequestAuthStatus').lean(),
    ]);

    const sent = week.sent || 0;
    const alreadyRequested = week.alreadyRequested || 0;
    const failed = week.failed || 0;
    const closedNotAllowed = week.closedNotAllowed || 0;
    const closedNotSent = week.closedNotSent || 0;
    // Never asked: canRequestReview still null (or missing).
    const closedUnchecked = Math.max((week.closed || 0) - closedNotAllowed - closedNotSent, 0);
    // Every order with a final result this week that Amazon was asked about.
    const eligible = sent + alreadyRequested + failed + closedNotSent;
    const checked = eligible + closedNotAllowed;
    const autoSendOn = !!user?.reviewRequestAuthStatus;
    const lastDay = addDays(end, -1);

    const caveats = [];
    if (!autoSendOn) {
        caveats.push('Automatic review requests are switched off for this account, so SellerQI does not send any requests.');
    }
    if (daysBehind > 10) {
        caveats.push(`The newest order SellerQI holds is from ${formatDate(newestOrderDay)}, ${daysBehind} days ago - orders after that have not been imported yet, so they are not counted.`);
    }

    return {
        ...REPORT_REVIEWS,
        available: true,
        date: formatWeek({ start, lastDay }),
        generatedAt: end,
        tone: failed > 0 ? 'watch' : 'neutral',
        insight: `${plural(sent, 'request')} sent this week`,
        summary: {
            headline: `${plural(sent, 'review request')} sent from ${formatDate(start)} to ${formatDate(lastDay)}`,
            stats: [
                { label: 'Orders checked', value: checked },
                { label: 'Eligible', value: eligible },
                { label: 'Requests sent', value: sent, tone: 'good' },
                { label: 'Already requested', value: alreadyRequested },
                { label: 'Not eligible', value: closedNotAllowed },
                { label: 'Never checked', value: closedUnchecked, tone: closedUnchecked > 0 ? 'watch' : 'good' },
                { label: 'Failed', value: failed, tone: failed > 0 ? 'watch' : 'good' },
            ],
            columns: [
                { key: 'stage', label: 'Stage' },
                { key: 'orders', label: 'Orders', format: 'number' },
                { key: 'note', label: 'Note' },
            ],
            rows: [
                { stage: 'Orders checked', orders: checked, note: 'Orders with a final result this week that were checked with Amazon' },
                { stage: 'Eligible', orders: eligible, note: 'Amazon allowed a review request' },
                { stage: 'Requests sent', orders: sent, note: 'Sent by SellerQI and accepted by Amazon this week' },
                { stage: 'Already requested', orders: alreadyRequested, note: 'Amazon said it was already requested, e.g. by hand in Seller Central' },
                { stage: 'Eligible, not sent', orders: closedNotSent, note: autoSendOn ? 'Request window closed before it was sent' : 'Automatic requests are switched off' },
                { stage: 'Not eligible', orders: closedNotAllowed, note: 'Request window closed; Amazon never allowed a request for these' },
                { stage: 'Never checked', orders: closedUnchecked, note: 'Request window closed before the order was checked with Amazon' },
                { stage: 'Failed', orders: failed, note: 'Amazon rejected the send or it errored' },
            ],
        },
        highlights: [
            highlight(
                `${plural(sent, 'review request')} sent between ${formatDate(start)} and ${formatDate(lastDay)}.`,
                sent ? 'good' : 'neutral'
            ),
            ...(alreadyRequested
                ? [highlight(`${plural(alreadyRequested, 'order')} had already been requested, e.g. by hand in Seller Central.`)]
                : []),
            ...(closedNotAllowed
                ? [highlight(`For ${plural(closedNotAllowed, 'order')} whose request window closed this week, Amazon never allowed a request.`)]
                : []),
            ...(closedNotSent && !autoSendOn
                ? [highlight(`${plural(closedNotSent, 'order')} could have been sent a review request if automatic requests were switched on.`, 'watch')]
                : []),
            ...(closedUnchecked
                ? [highlight(`${plural(closedUnchecked, 'order')} reached the end of the request window without being checked.`, 'watch')]
                : []),
            ...(failed
                ? [highlight(`${plural(failed, 'request')} failed on send.`, 'watch')]
                : []),
        ],
        caveats,
    };
};

/* --------------------------------------------------- 7. monthly performance */

const REPORT_MONTHLY = { key: 'monthly-performance', name: 'Monthly Performance Report', cadence: 'MONTHLY', format: 'docx', tableTitle: 'Month on month' };

/** 1 when the field holds a value, 0 when it is missing or null. */
const presentFlag = (field) => ({ $cond: [{ $ne: [{ $ifNull: [field, null] }, null] }, 1, 0] });

/**
 * The regular vs B2B split (and SalesOnlyMetrics' own sales) over a window.
 *
 * The split only counts days where Amazon actually reported a B2B figure, and
 * takes that day's all-channel total from the same row — so regular is always
 * total minus B2B from one source, never a subtraction across two.
 */
const sumSalesOnly = async (userId, country, region, startDate, endDate) => {
    const b2bReported = presentFlag('$b2b.unitsOrderedB2B');
    const [result] = await SalesOnlyMetrics.aggregate([
        { $match: { User: toObjectId(userId), country, region, date: { $gte: startDate, $lte: endDate } } },
        {
            $group: {
                _id: null,
                totalSales: { $sum: { $ifNull: ['$sales.amount', 0] } },
                unitsSold: { $sum: { $ifNull: ['$unitsSold', 0] } },
                // Days stored since the split was kept at all.
                b2bCapturedDays: { $sum: presentFlag('$b2b.unitsOrderedTotal') },
                b2bReportedDays: { $sum: b2bReported },
                b2bUnits: { $sum: { $ifNull: ['$b2b.unitsOrderedB2B', 0] } },
                b2bOrderItems: { $sum: { $ifNull: ['$b2b.orderItemsB2B', 0] } },
                splitTotalUnits: {
                    $sum: { $cond: [{ $eq: [b2bReported, 1] }, { $ifNull: ['$b2b.unitsOrderedTotal', 0] }, 0] },
                },
            },
        },
    ]);
    // A $group over no rows returns no document: no result = no rows, the
    // aggregate's equivalent of hasSalesOnlyRows.
    return result || null;
};

/**
 * Sum sales and units over a date window, plus the regular vs B2B split.
 *
 * Sales and units come from DailySkuFinance — written daily for every
 * marketplace, and what the Profitability page reads. SalesOnlyMetrics exists
 * for only a handful of marketplaces, so its sales are used only when the
 * window has no finance rows. B2B exists ONLY in SalesOnlyMetrics, so the
 * split is read from it whenever it has rows for the window.
 *
 * totalSales / unitsSold are null when neither source holds the window:
 * "not available", never a fabricated 0.
 */
const sumSales = async (userId, country, region, startDate, endDate) => {
    const [live, salesOnly] = await Promise.all([
        getFinanceTotals({ userId: toObjectId(userId), country, region, startDate, endDate }).catch((error) => {
            // A finance read must not sink the report; treat it as no rows.
            logger.warn(`[EsfReports] DailySkuFinance totals failed: ${error.message}`);
            return null;
        }),
        sumSalesOnly(userId, country, region, startDate, endDate),
    ]);

    const source = live ? 'live' : salesOnly ? 'sales_only' : null;
    let totalSales = null;
    let unitsSold = null;
    if (live) {
        totalSales = round(live.productSales || 0);
        unitsSold = Math.round(live.units || 0);
    } else if (salesOnly) {
        totalSales = round(salesOnly.totalSales || 0);
        unitsSold = salesOnly.unitsSold || 0;
    }

    const reportedDays = salesOnly?.b2bReportedDays || 0;
    return {
        source,
        totalSales,
        unitsSold,
        salesOnlyRows: Boolean(salesOnly),
        b2bCapturedDays: salesOnly?.b2bCapturedDays || 0,
        b2b: reportedDays
            ? {
                days: reportedDays,
                units: salesOnly.b2bUnits || 0,
                // Floored at zero: a B2B figure revised after the day's total
                // was captured must not produce negative regular units.
                regularUnits: Math.max((salesOnly.splitTotalUnits || 0) - (salesOnly.b2bUnits || 0), 0),
                orderItems: salesOnly.b2bOrderItems || 0,
                share: salesOnly.splitTotalUnits ? round(((salesOnly.b2bUnits || 0) / salesOnly.splitTotalUnits) * 100, 1) : null,
            }
            : null,
    };
};

/**
 * Units, sessions and page views over a window, from the Data Kiosk sales &
 * traffic snapshots.
 *
 * WHY NOT SalesOnlyMetrics.unitsSold
 * That field is 0 for every account checked, which is why the monthly report
 * showed revenue against "0 units sold". The same day's BuyBoxData carries real
 * unitsOrdered and sessions per ASIN, so this reads them from there.
 *
 * ONE SNAPSHOT PER DAY
 * BuyBoxData can hold several captures of the same day. Summing the documents
 * would count those days twice, so the latest capture of each date wins and the
 * rest are discarded before anything is added up.
 */
const sumTraffic = async (userId, country, region, startDate, endDate) => {
    const snapshots = await BuyBoxData.find({
        User: userId,
        country,
        region,
        date: { $gte: startDate, $lte: endDate },
        // An empty capture (totalProducts 0) is "no data", not a day of zero traffic;
        // without this a later empty capture of a day replaced the full one.
        totalProducts: { $gt: 0 },
    })
        .sort({ date: 1, createdAt: 1 })
        .select('date asinBuyBoxData')
        .lean();

    // Later captures of the same date overwrite earlier ones.
    const byDate = new Map();
    for (const snapshot of snapshots) {
        if (snapshot.date) byDate.set(snapshot.date, snapshot);
    }

    let unitsSold = 0;
    let sessions = 0;
    let pageViews = 0;
    // Per-ASIN totals for the breakdown the spec asks for (3.1). Built here
    // rather than in a second query because this loop already holds the rows.
    const byAsin = new Map();

    for (const snapshot of byDate.values()) {
        for (const row of snapshot.asinBuyBoxData || []) {
            unitsSold += row.unitsOrdered || 0;
            sessions += row.sessions || 0;
            pageViews += row.pageViews || 0;

            const asin = row.childAsin || row.parentAsin;
            if (!asin) continue;
            const entry = byAsin.get(asin) || { asin, pageViews: 0, sessions: 0, unitsOrdered: 0, sales: 0 };
            entry.pageViews += row.pageViews || 0;
            entry.sessions += row.sessions || 0;
            entry.unitsOrdered += row.unitsOrdered || 0;
            entry.sales += row.sales?.amount || 0;
            byAsin.set(asin, entry);
        }
    }

    const asinRows = [...byAsin.values()]
        .map((row) => ({ ...row, sales: round(row.sales) }))
        // Biggest sellers first: the order someone reads a performance report in.
        .sort((a, b) => b.sales - a.sales || b.unitsOrdered - a.unitsOrdered);

    return { unitsSold, sessions, pageViews, days: byDate.size, asinRows };
};

/** Sum ad spend and ad sales over a window; ACOS is derived, never averaged. */
const sumPpc = async (userId, country, region, startDate, endDate) => {
    // Central fetch (ESF_SHARED_ADS=owner): the same sums over the days with Bid Bison's Ads data.
    const ownerDocs = require('../Platform/OwnerAds.js').enabled()
        ? await PPCMetrics.findDailyDocs(String(userId), country, region, startDate, endDate)
        : null;
    const [result] = ownerDocs ? (ownerDocs.length ? [{
        adSales: require('../../utils/preciseSum.js').preciseSum(ownerDocs.map((d) => d.summary?.totalSales ?? 0)),
        adSpend: require('../../utils/preciseSum.js').preciseSum(ownerDocs.map((d) => d.summary?.totalSpend ?? 0)),
        impressions: require('../../utils/preciseSum.js').preciseSum(ownerDocs.map((d) => d.summary?.totalImpressions ?? 0)),
        clicks: require('../../utils/preciseSum.js').preciseSum(ownerDocs.map((d) => d.summary?.totalClicks ?? 0)),
    }] : []) : await PPCMetrics.aggregate([
        // PPCMetrics stores userId as a string, unlike the ObjectId used elsewhere.
        { $match: { userId: String(userId), country, region, metricDate: { $gte: startDate, $lte: endDate } } },
        {
            $group: {
                _id: null,
                adSales: { $sum: { $ifNull: ['$summary.totalSales', 0] } },
                adSpend: { $sum: { $ifNull: ['$summary.totalSpend', 0] } },
                // Already stored per day and never reported. CTR, CPC and ROAS
                // are recomputed from these totals rather than averaged out of
                // the daily rates, which would weight a quiet day the same as a
                // busy one.
                impressions: { $sum: { $ifNull: ['$summary.totalImpressions', 0] } },
                clicks: { $sum: { $ifNull: ['$summary.totalClicks', 0] } },
            },
        },
    ]);
    const adSales = round(result?.adSales || 0);
    const adSpend = round(result?.adSpend || 0);
    const impressions = result?.impressions || 0;
    const clicks = result?.clicks || 0;
    return {
        adSales,
        adSpend,
        impressions,
        clicks,
        acos: adSales ? round((adSpend / adSales) * 100) : null,
        // Return on ad spend, the inverse view of ACOS.
        roas: adSpend ? round(adSales / adSpend, 2) : null,
        ctr: impressions ? round((clicks / impressions) * 100, 2) : null,
        cpc: clicks ? round(adSpend / clicks, 2) : null,
    };
};

/** "August" — a chart's category label. */
const monthName = (date) => new Date(date).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
/** "Aug 2026" — the "vs ..." on a tile's change line. */
const shortMonth = (date) => new Date(date).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * The reference report's two page-one charts: sales split into ad and organic,
 * and ACOS against TACOS, previous period beside current.
 *
 * Drawn here as SVG, once, so the emailed PDF and the downloaded copy show the
 * same picture rather than two renderers' idea of it.
 */
const monthlyCharts = ({ country, categories, sales, adSales, organic, acos, tacos }) => {
    const symbol = printableCurrency(country);
    // Sign before the symbol: "-$17", never "$-17".
    const money = (value) => `${value < 0 ? '-' : ''}${symbol}${Math.abs(Math.round(value)).toLocaleString('en-GB')}`;
    const moneyAxis = (value) => (value >= 1000 ? `${symbol}${round(value / 1000, 1)}k` : `${symbol}${Math.round(value)}`);

    const charts = [{
        title: `${country} Sales Breakdown`,
        svg: barChartSvg({
            categories,
            series: [
                { name: 'Total Sales', color: BRAND.blue, values: sales },
                { name: 'Ad Sales', color: BRAND.red, values: adSales },
                { name: 'Organic Sales', color: BRAND.teal, values: organic },
            ],
            formatValue: money,
            formatAxis: moneyAxis,
        }),
    }];
    if ([...acos, ...tacos].some(isNum)) {
        charts.push({
            title: `${country} ACOS vs TACOS`,
            svg: lineChartSvg({
                categories,
                series: [
                    { name: 'ACOS', color: BRAND.red, values: acos },
                    { name: 'TACOS', color: BRAND.blue, values: tacos },
                ],
                formatValue: (value) => `${round(value, 1)}%`,
                formatAxis: (value) => `${round(value, 0)}%`,
            }),
        });
    }
    return charts;
};

const buildMonthlyPerformance = async (userId, country, region, { now = new Date() } = {}) => {
    // Always the COMPLETE previous calendar month, compared with the complete month before
    // it. The report goes out on the 3rd, by which time Amazon has delivered the whole
    // month; any day still missing is named in a caveat rather than silently left out.
    // (It used to follow the newest data day, which reported a 1-2 day sliver of the new
    // month when data had already arrived, and its like-for-like comparison window ran
    // into the reported month whenever that month had 31 days.)
    const month = previousMonth(now);
    const before = previousMonth(month.start);
    const currentStart = month.start;
    const currentEnd = month.end;
    const previousStart = before.start;
    const previousEnd = before.end;
    const partial = false;
    const spanDays = month.days - 1;

    // Which days of the month hold sales data: DailySkuFinance (what the app's
    // Profitability page reads), else SalesOnlyMetrics for a marketplace without it.
    const [financeDays, salesOnlyDays, anyPpc, newestFinance, newestSalesOnly] = await Promise.all([
        DailySkuFinance.distinct('date', { User: userId, country, region, date: { $gte: month.startYmd, $lte: month.endYmd } }),
        SalesOnlyMetrics.distinct('date', { User: userId, country, region, date: { $gte: month.startYmd, $lte: month.endYmd } }),
        require('../Platform/OwnerAds.js').enabled()
            ? PPCMetrics.findLatestForUser(String(userId), country, region)
            : PPCMetrics.findOne({ userId: String(userId), country, region }).select('metricDate').lean(),
        DailySkuFinance.findOne({ User: userId, country, region }).sort({ date: -1 }).select('date').lean(),
        SalesOnlyMetrics.findOne({ User: userId, country, region }).sort({ date: -1 }).select('date').lean(),
    ]);
    const useFinance = financeDays.length > 0;
    const salesDays = (useFinance ? financeDays : salesOnlyDays).map((d) => String(d).slice(0, 10));
    if (!salesDays.length && !anyPpc) {
        const everSold = await DailySkuFinance.findOne({ User: userId, country, region }).select('date').lean()
            || await SalesOnlyMetrics.findOne({ User: userId, country, region }).select('date').lean();
        if (!everSold) {
            return unavailable(REPORT_MONTHLY, 'No sales or advertising data has been recorded for this marketplace yet.');
        }
    }
    // Only the END of the month can be "not delivered yet": Amazon's lag is trailing. A gap in
    // the middle of the month, with data after it, is a day with no sales, not missing data.
    // And once any later day has arrived, the whole month has been delivered.
    const newestYmd = String((useFinance ? newestFinance : newestSalesOnly)?.date || '').slice(0, 10);
    const lastSalesDay = salesDays.slice().sort().pop();
    const missingSalesDays = lastSalesDay && newestYmd <= month.endYmd && lastSalesDay < month.endYmd
        ? missingDaysCaveat([], addDays(new Date(`${lastSalesDay}T00:00:00.000Z`), 1), month.end, 'sales')
        : null;

    const seller = await Seller.findOne({ User: userId }).select('sellerAccount').lean();
    const account = (seller?.sellerAccount || []).find((a) => a.region === region && a.country === country);
    const titleByAsin = new Map((account?.products || []).map((p) => [p.asin, p.itemName || '']));

    const [current, previous, ppcCurrent, ppcPrevious, trafficCurrent, trafficPrevious] = await Promise.all([
        sumSales(userId, country, region, toYmd(currentStart), toYmd(currentEnd)),
        sumSales(userId, country, region, toYmd(previousStart), toYmd(previousEnd)),
        sumPpc(userId, country, region, toYmd(currentStart), toYmd(currentEnd)),
        sumPpc(userId, country, region, toYmd(previousStart), toYmd(previousEnd)),
        sumTraffic(userId, country, region, toYmd(currentStart), toYmd(currentEnd)),
        sumTraffic(userId, country, region, toYmd(previousStart), toYmd(previousEnd)),
    ]);

    // Data Kiosk (BuyBox unitsOrdered) is the unit source; the sales
    // collections' units are used only if Data Kiosk has nothing to say.
    // Data Kiosk days with no units are a real 0; no source at all is unknown.
    const unitsOf = (traffic, sales) => traffic.unitsSold || (sales.unitsSold ?? (traffic.days ? 0 : null));
    const units = unitsOf(trafficCurrent, current);
    const unitsPrev = unitsOf(trafficPrevious, previous);
    const salesKnown = current.totalSales !== null;

    // Everything below is derived, and each one is defined once here so the
    // tiles, the table and the bullets cannot disagree about it. Every figure
    // built on total sales is null ("not available") when total sales are.
    // Organic is clamped at 0: attribution timing can make ad sales exceed
    // booked sales for a window, and negative organic sales mean nothing.
    const organicOf = (sales, ppc) => (sales.totalSales === null ? null : round(Math.max(sales.totalSales - ppc.adSales, 0)));
    const organic = organicOf(current, ppcCurrent);
    const organicPrev = organicOf(previous, ppcPrevious);
    // TACOS is ad spend against TOTAL sales, unlike ACOS which is against ad sales.
    const tacos = current.totalSales ? round((ppcCurrent.adSpend / current.totalSales) * 100) : null;
    const tacosPrev = previous.totalSales ? round((ppcPrevious.adSpend / previous.totalSales) * 100) : null;
    const conversion = trafficCurrent.sessions && units !== null ? round((units / trafficCurrent.sessions) * 100) : null;
    const conversionPrev = trafficPrevious.sessions && unitsPrev !== null ? round((unitsPrev / trafficPrevious.sessions) * 100) : null;
    // Average selling price.
    const asp = units && salesKnown ? round(current.totalSales / units) : null;
    const aspPrev = unitsPrev && previous.totalSales !== null ? round(previous.totalSales / unitsPrev) : null;

    if (!salesKnown && !ppcCurrent.adSales) {
        // Neither finance source holds the month and there were no ad sales:
        // nothing to report, and "dormant" would be a claim we cannot make.
        return unavailable(
            REPORT_MONTHLY,
            `Sales data is not available for ${formatMonth(currentStart)} yet, and no ad sales were recorded.`
        );
    }

    if (!current.totalSales && !ppcCurrent.adSales) {
        // We got past the guard above, so metric days DO exist — they just sum
        // to nothing. "No data" would read as a sync failure when the truthful
        // answer is that the marketplace sold nothing, so say which it is.
        return unavailable(
            REPORT_MONTHLY,
            `No sales or ad spend recorded in ${formatMonth(currentStart)} - this marketplace was dormant.`
        );
    }

    /** "+4.32%" / "-12%" / "—" — the change column's one format. */
    const pctCell = (now, before) => {
        const change = pctChange(now, before);
        return change === null ? '-' : `${change >= 0 ? '+' : ''}${change}%`;
    };
    /** "+1.59 pts" — for the metrics that move in points, not percent. */
    const ptsCell = (now, before) => (now === null || before === null
        ? '-'
        : `${now - before >= 0 ? '+' : ''}${round(now - before, 2)} pts`);

    // Both windows are the same length, so the label must say so — otherwise
    // "September" next to "August" implies whole months against each other.
    const periodLabel = partial
        ? `${formatMonth(currentStart)} to ${formatDate(currentEnd)}`
        : formatMonth(currentStart);
    const comparisonLabel = partial
        ? `the same ${spanDays + 1} days of ${formatMonth(previousStart)}`
        : formatMonth(previousStart);

    const salesChange = pctChange(current.totalSales, previous.totalSales);
    const acosDelta = ppcCurrent.acos !== null && ppcPrevious.acos !== null
        ? round(ppcCurrent.acos - ppcPrevious.acos, 1)
        : null;

    const insightParts = [];
    if (salesChange !== null) insightParts.push(`Sales ${salesChange >= 0 ? 'up' : 'down'} ${Math.abs(salesChange)}%`);
    if (ppcCurrent.acos !== null) insightParts.push(`ACOS ${ppcCurrent.acos}%`);

    return {
        ...REPORT_MONTHLY,
        available: true,
        date: periodLabel,
        generatedAt: currentEnd,
        tone: salesChange !== null && salesChange < 0 ? 'watch' : 'good',
        insight: insightParts.join(', ') || 'Performance recorded for the month',
        summary: {
            headline: `${periodLabel} against ${comparisonLabel}`,
            // What every tile's change line is measured against.
            comparisonLabel: `vs ${shortMonth(previousStart)}`,
            charts: monthlyCharts({
                country,
                categories: [monthName(previousStart), monthName(currentStart)],
                sales: [previous.totalSales, current.totalSales],
                adSales: [ppcPrevious.adSales, ppcCurrent.adSales],
                organic: [organicPrev, organic],
                acos: [ppcPrevious.acos, ppcCurrent.acos],
                tacos: [tacosPrev, tacos],
            }),
            stats: [
                { label: 'Total sales', value: current.totalSales, format: 'currency', delta: salesChange, deltaFormat: 'percent' },
                { label: 'Ad sales', value: ppcCurrent.adSales, format: 'currency', delta: pctChange(ppcCurrent.adSales, ppcPrevious.adSales), deltaFormat: 'percent' },
                { label: 'Organic sales', value: organic, format: 'currency', delta: pctChange(organic, organicPrev), deltaFormat: 'percent' },
                // `previous` lets an account-wide report sum the change across
                // marketplaces rather than averaging percentages.
                { label: 'Units sold', value: units, previous: unitsPrev, delta: pctChange(units, unitsPrev), deltaFormat: 'percent' },
                { label: 'Sessions', value: trafficCurrent.sessions, previous: trafficPrevious.sessions, delta: pctChange(trafficCurrent.sessions, trafficPrevious.sessions), deltaFormat: 'percent' },
                { label: 'Conversion rate', value: conversion, format: 'percent', delta: conversion !== null && conversionPrev !== null ? round(conversion - conversionPrev, 2) : null, deltaFormat: 'points' },
                { label: 'Ad spend', value: ppcCurrent.adSpend, format: 'currency', delta: pctChange(ppcCurrent.adSpend, ppcPrevious.adSpend), deltaFormat: 'percent', deltaGoodWhen: 'down' },
                { label: 'ACOS', value: ppcCurrent.acos, format: 'percent', delta: acosDelta, deltaFormat: 'points', deltaGoodWhen: 'down' },
                { label: 'TACOS', value: tacos, format: 'percent', delta: tacos !== null && tacosPrev !== null ? round(tacos - tacosPrev, 2) : null, deltaFormat: 'points', deltaGoodWhen: 'down' },
                { label: 'ROAS', value: ppcCurrent.roas, delta: pctChange(ppcCurrent.roas, ppcPrevious.roas), deltaFormat: 'percent' },
                { label: 'Impressions', value: ppcCurrent.impressions, delta: pctChange(ppcCurrent.impressions, ppcPrevious.impressions), deltaFormat: 'percent' },
                { label: 'Clicks', value: ppcCurrent.clicks, delta: pctChange(ppcCurrent.clicks, ppcPrevious.clicks), deltaFormat: 'percent' },
                { label: 'CTR', value: ppcCurrent.ctr, format: 'percent', delta: ppcCurrent.ctr !== null && ppcPrevious.ctr !== null ? round(ppcCurrent.ctr - ppcPrevious.ctr, 2) : null, deltaFormat: 'points' },
                { label: 'CPC', value: ppcCurrent.cpc, format: 'currency', delta: pctChange(ppcCurrent.cpc, ppcPrevious.cpc), deltaFormat: 'percent', deltaGoodWhen: 'down' },
                { label: 'Avg selling price', value: asp, format: 'currency', delta: pctChange(asp, aspPrev), deltaFormat: 'percent' },
                // Spec 2G. Only when Amazon reported a B2B figure: before the
                // first sync, or for a seller not in Amazon Business, a "0 B2B
                // units" tile would state something we do not know.
                ...(current.b2b
                    ? [
                        { label: 'Regular units', value: current.b2b.regularUnits, delta: previous.b2b ? pctChange(current.b2b.regularUnits, previous.b2b.regularUnits) : null, deltaFormat: 'percent' },
                        { label: 'B2B units', value: current.b2b.units, delta: previous.b2b ? pctChange(current.b2b.units, previous.b2b.units) : null, deltaFormat: 'percent' },
                        { label: 'B2B share of units', value: current.b2b.share, format: 'percent' },
                    ]
                    : []),
            ],
            columns: [
                { key: 'metric', label: 'Metric' },
                { key: 'current', label: periodLabel },
                { key: 'previous', label: partial ? `${formatMonth(previousStart)} (same days)` : formatMonth(previousStart) },
                { key: 'change', label: 'Change' },
            ],
            rows: [
                {
                    metric: 'Total sales',
                    // Money rows say so, since this table mixes money, counts
                    // and rates down each column. Both renderers read it.
                    __format: 'money',
                    current: current.totalSales,
                    previous: previous.totalSales,
                    change: salesChange === null ? '-' : `${salesChange >= 0 ? '+' : ''}${salesChange}%`,
                },
                { metric: 'Ad revenue', __format: 'money', current: ppcCurrent.adSales, previous: ppcPrevious.adSales, change: pctCell(ppcCurrent.adSales, ppcPrevious.adSales) },
                { metric: 'Organic revenue', __format: 'money', current: organic, previous: organicPrev, change: pctCell(organic, organicPrev) },
                { metric: 'Units sold', current: units, previous: unitsPrev, change: pctCell(units, unitsPrev) },
                ...(current.b2b
                    ? [
                        { metric: 'Regular units', current: current.b2b.regularUnits, previous: previous.b2b ? previous.b2b.regularUnits : '-', change: previous.b2b ? pctCell(current.b2b.regularUnits, previous.b2b.regularUnits) : '-' },
                        { metric: 'B2B units', current: current.b2b.units, previous: previous.b2b ? previous.b2b.units : '-', change: previous.b2b ? pctCell(current.b2b.units, previous.b2b.units) : '-' },
                        { metric: 'B2B order items', current: current.b2b.orderItems, previous: previous.b2b ? previous.b2b.orderItems : '-', change: previous.b2b ? pctCell(current.b2b.orderItems, previous.b2b.orderItems) : '-' },
                    ]
                    : []),
                { metric: 'Sessions', current: trafficCurrent.sessions, previous: trafficPrevious.sessions, change: pctCell(trafficCurrent.sessions, trafficPrevious.sessions) },
                {
                    metric: 'Conversion rate',
                    current: conversion === null ? '-' : `${conversion}%`,
                    previous: conversionPrev === null ? '-' : `${conversionPrev}%`,
                    change: ptsCell(conversion, conversionPrev),
                },
                { metric: 'Ad spend', __format: 'money', current: ppcCurrent.adSpend, previous: ppcPrevious.adSpend, change: pctCell(ppcCurrent.adSpend, ppcPrevious.adSpend) },
                {
                    metric: 'ACOS',
                    current: ppcCurrent.acos === null ? '-' : `${ppcCurrent.acos}%`,
                    previous: ppcPrevious.acos === null ? '-' : `${ppcPrevious.acos}%`,
                    change: acosDelta === null ? '-' : `${acosDelta >= 0 ? '+' : ''}${acosDelta} pts`,
                },
                {
                    metric: 'TACOS',
                    current: tacos === null ? '-' : `${tacos}%`,
                    previous: tacosPrev === null ? '-' : `${tacosPrev}%`,
                    change: ptsCell(tacos, tacosPrev),
                },
                { metric: 'Avg selling price', __format: 'money', current: asp, previous: aspPrev, change: pctCell(asp, aspPrev) },
                { metric: 'Impressions', current: ppcCurrent.impressions, previous: ppcPrevious.impressions, change: pctCell(ppcCurrent.impressions, ppcPrevious.impressions) },
                { metric: 'Clicks', current: ppcCurrent.clicks, previous: ppcPrevious.clicks, change: pctCell(ppcCurrent.clicks, ppcPrevious.clicks) },
                {
                    metric: 'CTR',
                    current: ppcCurrent.ctr === null ? '-' : `${ppcCurrent.ctr}%`,
                    previous: ppcPrevious.ctr === null ? '-' : `${ppcPrevious.ctr}%`,
                    change: ptsCell(ppcCurrent.ctr, ppcPrevious.ctr),
                },
                { metric: 'CPC', __format: 'money', current: ppcCurrent.cpc, previous: ppcPrevious.cpc, change: pctCell(ppcCurrent.cpc, ppcPrevious.cpc) },
                {
                    metric: 'ROAS',
                    current: ppcCurrent.roas === null ? '-' : `${ppcCurrent.roas}x`,
                    previous: ppcPrevious.roas === null ? '-' : `${ppcPrevious.roas}x`,
                    change: pctCell(ppcCurrent.roas, ppcPrevious.roas),
                },
            ],
    // Spec 3.1 — the same period broken down by ASIN. Its own table because
            // it answers "which products earned this" rather than "what did the
            // account earn", and the two belong side by side.
            secondaryTable: trafficCurrent.asinRows?.length
                ? {
                    title: 'Sales by ASIN',
                    columns: [
                        { key: 'asin', label: 'ASIN' },
                        { key: 'productName', label: 'Product' },
                        { key: 'pageViews', label: 'Page views', format: 'number' },
                        { key: 'sessions', label: 'Sessions', format: 'number' },
                        { key: 'unitsOrdered', label: 'Units', format: 'number' },
                        { key: 'sales', label: 'Sales', format: 'currency' },
                    ],
                    rows: trafficCurrent.asinRows.slice(0, 25).map((row) => ({
                        ...row,
                        productName: titleByAsin.get(row.asin) || '',
                    })),
                    totalRows: trafficCurrent.asinRows.length,
                }
                : null,
        },
        highlights: [
            ...(salesChange !== null
                ? [highlight(
                    `Total sales ${salesChange >= 0 ? 'grew' : 'fell'} ${Math.abs(salesChange)}% against ${comparisonLabel}.`,
                    salesChange >= 0 ? 'good' : 'watch'
                )]
                : []),
            ...(acosDelta !== null
                ? [highlight(
                    `ACOS moved from ${ppcPrevious.acos}% to ${ppcCurrent.acos}% - ${acosDelta <= 0 ? 'an improvement' : 'a decline'} of ${Math.abs(acosDelta)} points.`,
                    acosDelta <= 0 ? 'good' : 'watch'
                )]
                : []),
            ...(ppcCurrent.adSales && current.totalSales
                ? [highlight(`Advertising drove ${round((ppcCurrent.adSales / current.totalSales) * 100, 1)}% of total sales this period, leaving ${cash(country, organic)} organic.`)]
                : []),
            ...(tacos !== null
                ? [highlight(
                    `TACOS is ${tacos}% - ad spend against total sales, the figure that shows whether advertising is carrying the account.`,
                    tacosPrev !== null && tacos > tacosPrev ? 'watch' : 'neutral'
                )]
                : []),
            ...(conversion !== null
                ? [highlight(`${plural(trafficCurrent.sessions, 'session')} converted at ${conversion}%${asp === null ? '' : `, at an average selling price of ${cash(country, asp, 2)}`}.`)]
                : []),
            ...(ppcCurrent.roas !== null
                ? [highlight(
                    `Advertising returned ${ppcCurrent.roas}x on spend${ppcCurrent.ctr === null ? '' : `, from ${ppcCurrent.impressions.toLocaleString('en-GB')} impressions at a ${ppcCurrent.ctr}% click-through rate`}.`,
                    ppcPrevious.roas !== null && ppcCurrent.roas < ppcPrevious.roas ? 'watch' : 'good'
                )]
                : []),
            ...(current.b2b && current.b2b.units && current.b2b.share !== null
                ? [highlight(`Business customers bought ${plural(current.b2b.units, 'unit')}, ${current.b2b.share}% of units in the period.`)]
                : []),
        ],
        caveats: [
            ...(!salesKnown
                ? [`Total sales are not available for ${periodLabel} - no finance data has been recorded for it yet - so total and organic sales, TACOS and average selling price are not shown.`]
                : []),
            ...(missingSalesDays ? [missingSalesDays] : []),
            ...(partial
                ? [`${formatMonth(currentStart)} is still incomplete - this covers the ${spanDays + 1} days to ${formatDate(currentEnd)}, compared against the same ${spanDays + 1} days of ${formatMonth(previousStart)} so the two are like for like.`]
                : []),
            // Four different reasons the split can be missing or partial.
            // B2B lives only in SalesOnlyMetrics, which most marketplaces never had.
            ...(!current.salesOnlyRows
                ? ['The regular vs B2B split is not available for this marketplace in this period.']
                : !current.b2bCapturedDays
                    ? ['The regular vs B2B split is captured from the next sales sync onwards, so this edition does not show it.']
                    : !current.b2b
                        ? ['Amazon returned no B2B figures for this marketplace. It fills them only for sellers enrolled in Amazon Business.']
                        : current.b2b.days < spanDays + 1
                            ? [`The regular vs B2B split covers ${current.b2b.days} of the ${spanDays + 1} days in this period.`]
                            : []),
            // Full coverage only: on a partial one the totals differ for the
            // reason the caveat above already gives.
            ...(current.b2b && current.b2b.days === spanDays + 1 && current.b2b.units + current.b2b.regularUnits !== units
                ? ['The B2B split comes from Amazon\'s daily account totals, which can differ slightly from the per-ASIN units above.']
                : []),
            'The per-marketplace narrative, actions taken and planned focus areas come from your account manager and are not part of this live view.',
        ],
    };
};

/* --------------------------------------------------------------- assembly */

/**
 * Rows sent with the card payload. The page shows one screenful and pages the
 * rest through getEsfReportRows — a catalogue of 27,000 listings must never be
 * serialised into a cached JSON blob just to fill a preview table.
 */
const PREVIEW_ROWS = 10;

/** Hard ceiling on a single page, so a crafted ?limit cannot dump the catalogue. */
const MAX_PAGE_ROWS = 100;

/** Builders keyed the way the route addresses them. */
const BUILDERS = {
    [REPORT_RESTOCK.key]: { meta: REPORT_RESTOCK, build: buildRestock },
    [REPORT_ACCOUNT.key]: { meta: REPORT_ACCOUNT, build: buildAccountOverview },
    [REPORT_BUYBOX.key]: { meta: REPORT_BUYBOX, build: buildBuyBox },
    [REPORT_AGED.key]: { meta: REPORT_AGED, build: buildAgedInventory },
    [REPORT_AUDIT.key]: { meta: REPORT_AUDIT, build: buildListingsAudit },
    [REPORT_REVIEWS.key]: { meta: REPORT_REVIEWS, build: buildReviewRequests },
    [REPORT_MONTHLY.key]: { meta: REPORT_MONTHLY, build: buildMonthlyPerformance },
};

/**
 * Trim a built report down to what the card payload carries.
 *
 * Builders return every row they found; this is the ONLY place that decides how
 * many travel, so the preview and the paged fetch can never disagree about the
 * total.
 */
const toCard = (report, rowLimit = PREVIEW_ROWS) => {
    if (!report.available || !report.summary) return report;
    const rows = report.summary.rows || [];
    return {
        ...report,
        summary: {
            ...report.summary,
            rows: rows.slice(0, rowLimit),
            totalRows: rows.length,
            takeaway: report.summary.takeaway || takeawayOf(report.highlights),
        },
        pageSize: Math.min(rowLimit, PREVIEW_ROWS),
    };
};

/**
 * The Key Takeaway box: the report's lead highlight, then the first one that
 * needs attention, if that is a different line. Chosen from the highlights the
 * builder already wrote, so the box can never say something the bullets do not.
 * Worked out here, once, so the emailed and downloaded copies agree.
 */
const takeawayOf = (highlights) => {
    const written = (highlights || []).filter((item) => item?.text && item.tone !== 'fill');
    if (!written.length) return '';
    const lead = written[0];
    const flagged = written.find((item) => item.tone === 'watch' && item !== lead);
    return [lead.text, flagged?.text].filter(Boolean).join(' ');
};

/**
 * Build every report card for one marketplace.
 *
 * @param {string} userId  The client whose account is being viewed.
 * @param {string} country
 * @param {string} region
 */
const getEsfReports = async (userId, country, region, { now = new Date() } = {}) => {
    const startTime = Date.now();

    const built = await Promise.all(
        Object.values(BUILDERS).map(({ meta, build }) => settle(meta, () => build(userId, country, region, { now })))
    );
    // Not .map(toCard): map would pass each index as toCard's row limit.
    const reports = built.map((report) => toCard(report));

    const available = reports.filter((report) => report.available);

    // The card the page opens on: the most recently generated one that has data.
    const featured = [...available].sort(
        (a, b) => new Date(b.generatedAt || 0) - new Date(a.generatedAt || 0)
    )[0] || null;

    logger.info(
        `[EsfReports] user=${userId} ${country}/${region} built ${available.length}/${reports.length} reports in ${Date.now() - startTime}ms`
    );

    return {
        marketplace: { country, region },
        reports,
        featuredKey: featured?.key || null,
        counts: { total: reports.length, available: available.length },
    };
};

/**
 * One page of a single report's rows.
 *
 * Runs only that report's builder rather than all seven, then slices. The rows
 * are derived from snapshots already in Mongo, so rebuilding per page is
 * cheaper than holding tens of thousands of rows in the Redis-cached card
 * payload — and the route caches each page anyway.
 *
 * @returns {Promise<{rows, columns, page, pageSize, totalRows, totalPages}>}
 */
const getEsfReportRows = async (userId, country, region, reportKey, { page = 1, limit = PREVIEW_ROWS, now = new Date() } = {}) => {
    const entry = BUILDERS[reportKey];
    if (!entry) return null;

    const report = await settle(entry.meta, () => entry.build(userId, country, region, { now }));
    if (!report.available || !report.summary) {
        return { key: reportKey, available: false, reason: report.reason, rows: [], columns: [], page: 1, pageSize: limit, totalRows: 0, totalPages: 0 };
    }

    const allRows = report.summary.rows || [];
    const pageSize = Math.min(Math.max(parseInt(limit, 10) || PREVIEW_ROWS, 1), MAX_PAGE_ROWS);
    const totalPages = Math.max(Math.ceil(allRows.length / pageSize), 1);
    // Clamp rather than 404 on an out-of-range page: the row count can shrink
    // between the page being opened and a later page being asked for.
    const current = Math.min(Math.max(parseInt(page, 10) || 1, 1), totalPages);
    const start = (current - 1) * pageSize;

    return {
        key: reportKey,
        available: true,
        columns: report.summary.columns || [],
        rows: allRows.slice(start, start + pageSize),
        emptyMessage: report.summary.emptyMessage || null,
        page: current,
        pageSize,
        totalRows: allRows.length,
        totalPages,
    };
};

/* ----------------------------------------------------------------- history */

/**
 * Editions of one report over time.
 *
 * There is still no recurring-report model — nothing stores a "published
 * edition". What DOES exist is the snapshot trail: every fetcher writes a new
 * document per run with `.create()`, and none of those collections has a TTL or
 * a prune, so the history is genuinely there to be read. One snapshot is one
 * edition, and its date is when we captured it, not when anyone published it.
 *
 * That distinction is why nothing here says "Published 6:02 am": the editions
 * are as frequent as the underlying sync, which is hourly for some reports and
 * far rarer for others. Calling a capture a publication would be inventing a
 * schedule that does not exist.
 */
const HISTORY_LIMIT = 40;

/**
 * One row in the editions list.
 *
 * `when` is what the edition COVERS (a day, or a month); `capturedAt` is when
 * we actually took the snapshot, and the two are not the same thing. Several
 * captures can land on one day, and deriving the timestamp from the day would
 * collapse them into rows the reader cannot tell apart — which is exactly what
 * happened to Buy Box, where 23 of 35 editions rendered identically.
 *
 * A malformed date yields null rather than throwing: one bad row in a
 * collection must not take a whole history down (a single short `date` string
 * threw RangeError and made monthly performance unavailable for an account).
 */
const edition = (when, summary, tone = 'neutral', { capturedAt = null, showCapturedTime = true } = {}) => {
    const covers = new Date(when);
    if (Number.isNaN(covers.getTime())) return null;

    const captured = capturedAt ? new Date(capturedAt) : covers;
    const capturedValid = !Number.isNaN(captured.getTime());

    return {
        iso: covers.toISOString().slice(0, 10),
        date: formatDate(covers),
        capturedAt: capturedValid ? captured.toISOString() : null,
        // Only true where a clock time is meaningful. A month-grained edition
        // has no capture time worth printing, and printing 00:00 implies one.
        showCapturedTime: showCapturedTime && capturedValid,
        summary,
        tone,
    };
};

const historyBuilders = {
    [REPORT_BUYBOX.key]: async (userId, country, region) => {
        // Same as buildBuyBox: skip empty days, one capture per day.
        const snapshots = latestCapturePerBuyBoxDay(
            await BuyBoxData.find({ User: userId, country, region, totalProducts: { $gt: 0 } })
                .sort({ date: -1, createdAt: -1 }).limit(HISTORY_LIMIT * 3).lean(),
            HISTORY_LIMIT
        );
        if (!snapshots.length) return null;

        const editions = snapshots.map((snapshot) => {
            const losing = snapshot.asinBuyBoxData?.filter((r) => num(r.buyBoxPercentage) === 0).length || 0;
            const total = snapshot.totalProducts || snapshot.asinBuyBoxData?.length || 0;
            return edition(
                snapshot.date ? `${snapshot.date}T00:00:00.000Z` : snapshot.createdAt,
                `${losing} of ${total} ASINs losing buy box`,
                losing > 0 ? 'watch' : 'good',
                // createdAt, not the covered day: several captures share a day.
                { capturedAt: snapshot.createdAt }
            );
        }).filter(Boolean);

        // Longest run of consecutive snapshots in which any one ASIN held 0%.
        const streaks = new Map();
        let longest = 0;
        for (const snapshot of snapshots) {
            const losingNow = new Set(
                (snapshot.asinBuyBoxData || []).filter((r) => num(r.buyBoxPercentage) === 0).map((r) => r.childAsin)
            );
            for (const asin of losingNow) {
                const next = (streaks.get(asin) || 0) + 1;
                streaks.set(asin, next);
                if (next > longest) longest = next;
            }
            for (const asin of [...streaks.keys()]) if (!losingNow.has(asin)) streaks.delete(asin);
        }

        const latest = snapshots[0];
        return {
            editions,
            stats: [
                { label: 'ASINs tracked', value: latest.totalProducts || 0 },
                { label: 'Currently losing', value: latest.asinBuyBoxData?.filter((r) => num(r.buyBoxPercentage) === 0).length || 0, tone: 'watch' },
                { label: 'Longest losing run', value: longest, suffix: longest === 1 ? 'snapshot' : 'snapshots' },
            ],
        };
    },

    [REPORT_RESTOCK.key]: async (userId, country, region) => {
        const snapshots = await RestockInventoryRecommendations.find({ User: userId, country, region })
            .sort({ createdAt: -1 }).limit(HISTORY_LIMIT).lean();
        if (!snapshots.length) return null;

        const editions = snapshots.map((snapshot) => {
            const products = snapshot.Products || [];
            const urgent = products.filter((p) => /urgent|out of stock/i.test(String(p.alert || ''))).length;
            const needed = products.filter((p) => num(p.recommendedReplenishmentQty) > 0).length;
            return edition(
                snapshot.createdAt,
                urgent ? `${urgent} urgent, ${needed} need restock` : `${needed} need restock, none urgent`,
                urgent > 0 ? 'watch' : 'good'
            );
        }).filter(Boolean);

        const latest = snapshots[0].Products || [];
        return {
            editions,
            stats: [
                { label: 'SKUs tracked', value: latest.length },
                { label: 'Urgent now', value: latest.filter((p) => /urgent|out of stock/i.test(String(p.alert || ''))).length, tone: 'watch' },
                { label: 'Editions on file', value: snapshots.length },
            ],
        };
    },

    [REPORT_AGED.key]: async (userId, country, region) => {
        const snapshots = await FbaInventoryPlanningData.find({ User: userId, country, region })
            .sort({ createdAt: -1 }).limit(HISTORY_LIMIT).lean();
        if (!snapshots.length) return null;

        const over365 = (snapshot) => (snapshot.data || [])
            .reduce((sum, item) => sum + num(item.quantity_to_be_charged_ais_365_plus_days), 0);

        const editions = snapshots.map((snapshot) => edition(
            snapshot.createdAt,
            `${plural(over365(snapshot), 'unit')} over 365 days across ${plural((snapshot.data || []).length, 'ASIN')}`,
            over365(snapshot) > 0 ? 'watch' : 'good'
        )).filter(Boolean);

        return {
            editions,
            stats: [
                { label: 'ASINs tracked', value: (snapshots[0].data || []).length },
                { label: 'Units over 365 days', value: over365(snapshots[0]), tone: over365(snapshots[0]) > 0 ? 'watch' : 'good' },
                { label: 'Editions on file', value: snapshots.length },
            ],
        };
    },

    [REPORT_ACCOUNT.key]: async (userId, country, region) => {
        const history = await AccountHistory.findOne({ User: userId, country, region }).lean();
        const entries = [...(history?.accountHistory || [])]
            .filter((entry) => entry?.Date)
            .sort((a, b) => new Date(b.Date) - new Date(a.Date))
            .slice(0, HISTORY_LIMIT);
        if (!entries.length) return null;

        const editions = entries.map((entry) => edition(
            entry.Date,
            `Health ${num(entry.HealthScore)}, ${plural(num(entry.TotalNumberOfIssues), 'issue')} across ${plural(num(entry.TotalListings ?? entry.TotalProducts), 'listing')}`,
            num(entry.TotalNumberOfIssues) > 0 ? 'watch' : 'good'
        )).filter(Boolean);

        const current = entries[0];
        const previous = entries[1];
        return {
            editions,
            stats: [
                { label: 'Health score', value: num(current.HealthScore), delta: previous ? round(num(current.HealthScore) - num(previous.HealthScore), 1) : null },
                { label: 'Open issues', value: num(current.TotalNumberOfIssues), tone: 'watch', delta: previous ? num(current.TotalNumberOfIssues) - num(previous.TotalNumberOfIssues) : null, deltaGoodWhen: 'down' },
                { label: 'Weeks recorded', value: entries.length },
            ],
        };
    },

    [REPORT_AUDIT.key]: async (userId, country, region) => {
        const snapshots = await NumberOfProductReviews.find({ User: userId, country, region })
            .sort({ createdAt: -1 }).limit(HISTORY_LIMIT).lean();
        if (!snapshots.length) return null;

        // Scored against the five checks each snapshot carries on its own, with the
        // same rules as the audit itself (listingAuditChecks): empty bullets or
        // description and a gated Brand Story are no data, not a gap. A+ is in a
        // separate collection with no history of its own, so it is left out here
        // rather than scored as absent, which would understate every edition.
        // Snapshots carry no listing status, so today's active ASINs stand in.
        const seller = await Seller.findOne({ User: userId }).select('sellerAccount').lean();
        const account = (seller?.sellerAccount || []).find((acc) => acc.region === region && acc.country === country);
        const activeAsins = account
            ? new Set((account.products || []).filter((p) => p.status === 'Active').map((p) => p.asin))
            : null;
        const completionOf = (snapshot) => {
            const products = (snapshot.Products || []).filter((p) => !activeAsins || activeAsins.has(p.asin));
            const brandStoryKnown = marketplaceShowsBrandStory(snapshot.Products);
            let passed = 0;
            let scored = 0;
            for (const p of products) {
                const { aPlus, ...checks } = listingAuditChecks(p, null, brandStoryKnown);
                for (const value of Object.values(checks)) {
                    if (value === null) continue;
                    scored += 1;
                    if (value) passed += 1;
                }
            }
            return scored ? Math.round((passed / scored) * 100) : 0;
        };

        const editions = snapshots.map((snapshot) => edition(
            snapshot.createdAt,
            `${completionOf(snapshot)}% content completion across ${plural((snapshot.Products || []).length, 'listing')}`,
            completionOf(snapshot) >= 80 ? 'good' : 'neutral'
        )).filter(Boolean);

        return {
            editions,
            stats: [
                { label: 'Content completion', value: completionOf(snapshots[0]), format: 'percent' },
                { label: 'Listings captured', value: (snapshots[0].Products || []).length },
                { label: 'Editions on file', value: snapshots.length },
            ],
            note: 'Completion here covers the five checks each capture carries (bullets, description, images, video, Brand Story), for today\'s active listings, leaving out checks a capture could not answer. A+ Content is stored separately with no history of its own, so it is not scored in these editions.',
        };
    },

    [REPORT_REVIEWS.key]: async (userId, country, region) => {
        // Orders grouped by the week they were PURCHASED — one week is one edition. Requests
        // for a week's orders go out 1-4 weeks later, so the newest editions keep growing.
        // Orders already requested in Seller Central are not counted as sent by SellerQI.
        const rows = await ReviewOrder.aggregate([
            { $match: { User: toObjectId(userId), country, region, purchaseDate: { $ne: null } } },
            {
                $group: {
                    _id: { $dateToString: { format: '%G-W%V', date: '$purchaseDate' } },
                    weekStart: { $min: '$purchaseDate' },
                    orders: { $sum: 1 },
                    sent: { $sum: { $cond: [{ $and: [
                        { $eq: ['$reviewRequestStatus', 'sent'] },
                        { $ne: ['$reviewRequestError', SENT_EXTERNALLY_NOTE] },
                    ] }, 1, 0] } },
                    failed: { $sum: { $cond: [{ $eq: ['$reviewRequestStatus', 'failed'] }, 1, 0] } },
                },
            },
            { $sort: { weekStart: -1 } },
            { $limit: HISTORY_LIMIT },
        ]);
        if (!rows.length) return null;

        const editions = rows.map((row) => edition(
            row.weekStart,
            `${plural(row.sent, 'request')} sent for ${plural(row.orders, 'order')} placed that week`,
            row.failed > 0 ? 'watch' : 'neutral'
        )).filter(Boolean);

        return {
            editions,
            stats: [
                { label: 'Requests sent', value: rows.reduce((n, r) => n + r.sent, 0) },
                { label: 'Orders placed', value: rows.reduce((n, r) => n + r.orders, 0) },
                { label: 'Weeks on file', value: rows.length },
            ],
        };
    },

    [REPORT_MONTHLY.key]: async (userId, country, region) => {
        // Same rule as the report itself: DailySkuFinance per month, and
        // SalesOnlyMetrics only for a month with no finance rows.
        const match = { User: toObjectId(userId), country, region };
        const [liveRows, salesOnlyRows] = await Promise.all([
            DailySkuFinance.aggregate([
                { $match: match },
                {
                    $group: {
                        _id: { $substr: ['$date', 0, 7] },
                        sales: { $sum: { $ifNull: ['$productSales', 0] } },
                        units: { $sum: { $ifNull: ['$units', 0] } },
                        // One row per SKU per day, so days are counted distinct.
                        dates: { $addToSet: '$date' },
                    },
                },
                { $project: { sales: 1, units: 1, days: { $size: '$dates' } } },
                { $sort: { _id: -1 } },
                { $limit: HISTORY_LIMIT },
            ]),
            SalesOnlyMetrics.aggregate([
                { $match: match },
                {
                    $group: {
                        _id: { $substr: ['$date', 0, 7] },
                        sales: { $sum: { $ifNull: ['$sales.amount', 0] } },
                        units: { $sum: { $ifNull: ['$unitsSold', 0] } },
                        days: { $sum: 1 },
                    },
                },
                { $sort: { _id: -1 } },
                { $limit: HISTORY_LIMIT },
            ]),
        ]);
        const byMonth = new Map((salesOnlyRows || []).map((row) => [row._id, row]));
        for (const row of liveRows || []) byMonth.set(row._id, row);
        const rows = [...byMonth.values()]
            .sort((a, b) => String(b._id).localeCompare(String(a._id)))
            .slice(0, HISTORY_LIMIT);
        if (!rows.length) return null;

        const editions = rows.map((row, index) => {
            // _id is a YYYY-MM slice of the stored date; a short or malformed
            // date string yields something that is not a month, and one such row
            // must not sink the whole history.
            if (!/^\d{4}-\d{2}$/.test(String(row._id || ''))) return null;
            const previous = rows[index + 1];
            const change = previous ? pctChange(row.sales, previous.sales) : null;
            return {
                ...edition(
                    `${row._id}-01T00:00:00.000Z`,
                    `${formatMonth(`${row._id}-01T00:00:00.000Z`)}: ${round(row.sales)} sales over ${plural(row.days, 'day')}`
                        + (change === null ? '' : `, ${change >= 0 ? 'up' : 'down'} ${Math.abs(change)}%`),
                    change === null ? 'neutral' : change >= 0 ? 'good' : 'watch',
                    // A month has no capture time worth showing.
                    { showCapturedTime: false }
                ),
                // Whole months read better than a day for this one.
                date: formatMonth(`${row._id}-01T00:00:00.000Z`),
            };
        }).filter(Boolean);

        return {
            editions,
            stats: [
                { label: 'Latest month sales', value: round(rows[0].sales), format: 'currency' },
                { label: 'Units', value: rows[0].units },
                { label: 'Months on file', value: rows.length },
            ],
        };
    },
};

/**
 * Every recorded edition of one report.
 *
 * @returns {Promise<object|null>} null when the key is not a report we publish
 */
const getEsfReportHistory = async (userId, country, region, reportKey) => {
    const entry = BUILDERS[reportKey];
    if (!entry) return null;

    const meta = {
        key: entry.meta.key,
        name: entry.meta.name,
        cadence: entry.meta.cadence,
        marketplace: { country, region },
    };

    let built = null;
    try {
        built = await historyBuilders[reportKey]?.(userId, country, region);
    } catch (error) {
        logger.error(`[EsfReports] history for ${reportKey} failed: ${error.message}`, { stack: error.stack });
    }

    if (!built) {
        return { ...meta, available: false, editions: [], totalEditions: 0, stats: [], reason: 'No editions of this report have been captured for this marketplace yet.' };
    }

    return {
        ...meta,
        available: true,
        editions: built.editions,
        totalEditions: built.editions.length,
        stats: built.stats || [],
        note: built.note || null,
        // Said once, here, because every editions list is capture times rather
        // than publication times and the difference matters to a reader.
        capturedNote: 'Each edition is a capture of your account data at that moment. There is no separate publishing schedule behind these yet.',
    };
};

module.exports = {
    getEsfReports,
    getEsfReportRows,
    getEsfReportHistory,
    // for the account-wide layer (EsfAccountReportsService.js)
    BUILDERS,
    settle,
    toCard,
    takeawayOf,
    formatDate,
    printableMoney: cash,
    // exported for tests and scripts/verifyEsfReportData.js
    buildReviewRequests,
    reviewReportWeek,
    reportWeek,
    previousMonth,
    missingDaysCaveat,
    num,
    pctChange,
    PREVIEW_ROWS,
    MAX_PAGE_ROWS,
};
