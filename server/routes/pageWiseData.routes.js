/**
 * Page-wise Data Routes
 * 
 * These routes provide separate endpoints for each dashboard page.
 * Data is calculated in the backend and sent to the frontend ready for display.
 */

const express = require('express');
const { getMarketplaceComparisonData } = require('../controllers/analytics/MarketplaceComparisonController.js');
const router = express.Router();
const auth = require('../middlewares/Auth/auth.js');
const { getLocation, getLocationOptional } = require('../middlewares/Auth/getLocation.js');
const { analyseDataCache } = require('../middlewares/redisCache.js');
const { validateAsinParam, validateTaskStatusBody } = require('../middlewares/validator/pageWiseDataValidate.js');
// Rate limiters disabled except for authentication
// const { analyticsRateLimiter } = require('../middlewares/rateLimiting.js');

const {
    getDashboardData,
    getDashboardSummary,
    getProductCheckerData,
    getTop4ProductsOptimized,
    getTopPriorityProductsToFix,
    getTopOpportunities,
    getTopProducts,
    getProfitabilityData,
    getProfitabilitySummary,
    getPPCData,
    getIssuesData,
    getIssuesByProductData,
    getKeywordAnalysisData,
    getReimbursementData,
    getTasksData,
    getTasksOverview,
    getTasksList,
    exportTasksCsv,
    updateTaskStatus,
    getTaskCounts,
    approveTaskActions,
    confirmListingChanges,
    getLeadTime,
    setLeadTime,
    getFeesAtRisk,
    getInventoryData,
    getAsinWiseSalesData,
    getYourProductsData,
    getNavbarData,
    getAccountHistoryData,
    getProductHistory,
    // Per-ASIN product details endpoints
    getProductBasicInfo,
    getProductPerformance,
    getProductIssues,
    getProductPPCIssues,
    // Product PPC keyword tables (paginated)
    getProductWastedSpendKeywords,
    getProductTopPerformingKeywords,
    getProductSearchTermsZeroSales,
    getProductPPCKeywordTabCounts,
    // v2 optimized endpoints
    getYourProductsInitialV2,
    getYourProductsByStatusV2,
    // v3 highly optimized endpoints
    getYourProductsSummaryV3,
    getYourProductsActiveV3,
    getYourProductsInactiveV3,
    getYourProductsIncompleteV3,
    getYourProductsNonSellableV3,
    getYourProductsWithoutAPlusV3,
    getYourProductsNotTargetedInAdsV3,
    getOptimizationProductsV3,
    // Multi-phase dashboard endpoints
    getDashboardPhase1,
    getDashboardPhase2,
    getDashboardPhase3,
    getProductCatalog,
    lookupProductCatalog,
    getAdsKeywordsPerformance,
    // Phased profitability endpoints (parallel loading)
    getProfitabilityMetrics,
    getProfitabilityChart,
    getProfitabilityTable,
    // Profitability issues endpoints
    getProfitabilityIssues,
    getProfitabilityIssuesSummary
} = require('../controllers/analytics/PageWiseDataController.js');

const {
    getLatestPPCMetrics,
    getPPCMetricsByDateRange,
    getPPCMetricsForGraph,
    getPPCMetricsHistory
} = require('../controllers/analytics/PPCMetricsController.js');

const {
    getLatestPPCUnitsSold,
    getPPCUnitsSoldByDateRange,
    getPPCUnitsSoldSummary
} = require('../controllers/analytics/PPCUnitsSoldController.js');

const {
    getPPCKPISummary,
    getHighAcosCampaigns,
    getWastedSpendKeywords,
    getWastedCampaignSpend,
    getCampaignsWithoutNegatives,
    getTopPerformingKeywords,
    getSearchTermsZeroSales,
    getAutoCampaignInsights,
    getTabCounts
} = require('../controllers/analytics/PPCCampaignAnalysisController.js');

const { getAsinDailyAggregation } = require('../controllers/analytics/ProductWiseAsinDailyController.js');
const { getEsfClientDashboard } = require('../controllers/analytics/EsfClientDashboardController.js');
const { getEsfProjectStatus } = require('../controllers/analytics/EsfProjectStatusController.js');
const { getEsfUntapped } = require('../controllers/analytics/EsfUntappedController.js');
const { postEsfTaskReply } = require('../controllers/analytics/EsfProjectReplyController.js');
const { downloadDeliverable, downloadTaskZip, setDeliverableVisibility } = require('../controllers/analytics/EsfDeliverablesController.js');
const { getEsfBilling, downloadEsfInvoice } = require('../controllers/analytics/EsfBillingController.js');
const { getEsfMessages, getEsfMessageThread, postEsfMessageReply, postEsfNewTicket, downloadEsfAttachment, postEsfTaskRequest } = require('../controllers/analytics/EsfClientMessagesController.js');
const gmailUpload = require('../middlewares/multer/gmailUpload.js');
const { getEsfReportsData, getEsfReportRowsData, getEsfReportHistoryData, getEsfReportDocumentData, getEsfNextReport } = require('../controllers/analytics/EsfReportsController.js');
const { zohoUpload, MAX_FILES, MAX_FILE_BYTES } = require('../middlewares/multer/zohoUpload.js');
const { ApiResponse } = require('../utils/ApiResponse.js');
const esfClientOnly = require('../middlewares/Auth/esfClientOnly.js');


const {
    getIssuesSummary,
    getRankingIssues,
    getConversionIssues,
    getInventoryIssues,
    getAccountIssues,
    getProductsWithIssues
} = require('../controllers/analytics/IssuesPaginatedController.js');

// ===== NAVBAR DATA =====
// Returns minimal data for top navigation bar (user info, accounts, brand, health)
// Cache TTL: 5 minutes (shorter as it's lightweight)
router.get('/navbar', auth, getLocation, analyseDataCache(300, 'navbar'), getNavbarData);

// ===== MAIN DASHBOARD =====
// Returns full calculated dashboard data
// Cache TTL: 1 hour, page-specific cache key
router.get('/dashboard', auth, getLocation, analyseDataCache(3600, 'dashboard'), getDashboardData);

// ===== DASHBOARD SUMMARY (Fast, lightweight) =====
// Returns minimal data for first-load performance (Phase 1)
// Only loads: account health, total sales, orders, quick stats
// Cache TTL: 1 hour
router.get('/dashboard-summary', auth, getLocation, analyseDataCache(3600, 'dashboard-summary'), getDashboardSummary);

// ===== PRODUCT CHECKER DATA (Phase 2 - Full) =====
// Returns full error analysis for Product Checker component
// Call after dashboard-summary for progressive loading
// Cache TTL: 1 hour
router.get('/product-checker', auth, getLocation, analyseDataCache(3600, 'product-checker'), getProductCheckerData);

// ===== TOP 4 PRODUCTS (Phase 4 - Optimized) =====
// LIGHTWEIGHT: Returns ONLY top 4 products for main dashboard
// Does NOT run full Analyse service - single MongoDB aggregation
// Expected response time: 50-200ms (vs 2-5s for /product-checker)
// Cache TTL: 1 hour
router.get('/top4-products', auth, getLocation, analyseDataCache(3600, 'top4-products'), getTop4ProductsOptimized);

// ===== TOP PRIORITY PRODUCTS TO FIX =====
// Returns top 4 products with issues, sorted by highest sales (desc)
// Cache TTL: 1 hour
router.get('/top-priority-products', auth, getLocation, analyseDataCache(3600, 'top-priority-products'), getTopPriorityProductsToFix);

// ===== TOP OPPORTUNITIES (AI-ranked money recovery) =====
// Returns the top 5-6 actions to recover the most money, chosen by the LLM from a
// pre-ranked shortlist. Reads the weekly pre-computed result — no OpenAI call here.
// Cache TTL: 1 hour
router.get('/top-opportunities', auth, getLocation, analyseDataCache(3600, 'top-opportunities'), getTopOpportunities);

// ===== TOP PRODUCTS TO FIX (AI-narrated, product-level) =====
// The same tasks as /top-opportunities and the Tasks page, grouped by ASIN instead
// of by issue type, so "which product should I fix" and "which problem is biggest"
// can never disagree. Reads the pre-computed result — no OpenAI call here.
// Cache TTL: 1 hour
router.get('/top-products', auth, getLocation, analyseDataCache(3600, 'top-products'), getTopProducts);

// ===== MULTI-PHASE DASHBOARD (Progressive Loading) =====
// Phase 1: Instant (~50ms) - precomputed error counts, product counts, date range
// Every marketplace side by side, each in its own currency (caches internally; on unless ALL_MARKETPLACES_DASHBOARD_ENABLED=false).
router.get('/dashboard-marketplaces', auth, getMarketplaceComparisonData);
router.get('/dashboard-phase1', auth, getLocation, analyseDataCache(3600, 'dashboard-phase1'), getDashboardPhase1);

// Phase 2: Core (~150ms) - sales totals, account health, finance summary, PPC summary
router.get('/dashboard-phase2', auth, getLocation, analyseDataCache(3600, 'dashboard-phase2'), getDashboardPhase2);

// Phase 3: Charts - date-wise sales and PPC cost series (products and orders no longer ride along)
router.get('/dashboard-phase3', auth, getLocation, analyseDataCache(3600, 'dashboard-phase3'), getDashboardPhase3);
// Light product list for name lookups (Tasks, Profitability); used to ride along in phase 3.
// The full list is for the Profitability CSV export only; pages look up the ASINs they show.
router.get('/product-catalog', auth, getLocation, analyseDataCache(3600, 'product-catalog'), getProductCatalog);
router.post('/product-catalog/lookup', auth, getLocation, lookupProductCatalog);
// The PPC Dashboard's keyword performance rows (used to ride along in phase 3).
router.get('/ads-keywords-performance', auth, getLocation, analyseDataCache(3600, 'ads-keywords-performance'), getAdsKeywordsPerformance);

// ===== PROFITABILITY DASHBOARD =====
// OPTIMIZED: Returns profitability-specific calculated data (3-4x faster than before)
// Uses ProfitabilityService which fetches only 5-8 collections instead of 24+
router.get('/profitability', auth, getLocation, analyseDataCache(3600, 'profitability'), getProfitabilityData);

// ===== PROFITABILITY SUMMARY (PHASE 1 - FAST) =====
// Returns only metrics and chart data for instant rendering (~100-200ms)
// Use this for initial load, then fetch full data for table
router.get('/profitability-summary', auth, getLocation, analyseDataCache(3600, 'profitability-summary'), getProfitabilitySummary);

// ===== PHASED PROFITABILITY (PARALLEL LOADING) =====
// These 3 endpoints are designed to be called in parallel for fastest page load
// Each endpoint can complete independently and display as soon as ready

// Phase 1: Metrics (KPI boxes) - Total Sales, PPC Sales, Ad Spend, ACOS%, Amazon Fees, Gross Profit
// Expected time: ~50-100ms | Cache TTL: 1 hour
router.get('/profitability/metrics', auth, getLocation, analyseDataCache(3600, 'profitability-metrics'), getProfitabilityMetrics);

// Phase 2: Chart data - Datewise gross profit and total sales
// Expected time: ~50-100ms | Cache TTL: 1 hour
router.get('/profitability/chart', auth, getLocation, analyseDataCache(3600, 'profitability-chart'), getProfitabilityChart);

// Phase 3: Table data - PAGINATED profitability table (10 items per page)
// Query params: page (default: 1), limit (default: 10)
// Expected time: ~100-300ms | Cache TTL: 1 hour (only page 1 cached)
router.get('/profitability/table', auth, getLocation, analyseDataCache(3600, 'profitability-table'), getProfitabilityTable);

// ===== PROFITABILITY ISSUES ENDPOINTS =====
// Returns detailed profitability issues with recommendations
// Uses SAME calculation logic as DashboardCalculation.calculateProfitabilityErrors

// Issues list - Paginated list of products with profitability issues
// Query params: page (default: 1), limit (default: 10)
// Expected time: ~100-200ms | Cache TTL: 1 hour (only page 1 cached)
router.get('/profitability/issues', auth, getLocation, analyseDataCache(3600, 'profitability-issues'), getProfitabilityIssues);

// Issues summary - Fast endpoint for counts only
// Expected time: ~50-100ms | Cache TTL: 1 hour
router.get('/profitability/issues/summary', auth, getLocation, analyseDataCache(3600, 'profitability-issues-summary'), getProfitabilityIssuesSummary);

// ===== ASIN-WISE SALES DATA =====
// Returns ASIN-wise sales data for profitability table
// Separate endpoint to handle big accounts where data is stored in separate collection
// Cache TTL: 1 hour
router.get('/asin-wise-sales', auth, getLocation, analyseDataCache(3600, 'asin-wise-sales'), getAsinWiseSalesData);

// ===== PPC/SPONSORED ADS DASHBOARD =====
// Returns PPC/sponsored ads specific calculated data (LEGACY - kept for backward compatibility)
router.get('/ppc', auth, getLocation, analyseDataCache(3600, 'ppc'), getPPCData);

// ===== PPC CAMPAIGN ANALYSIS (OPTIMIZED - PAGINATED) =====
// These endpoints replace the monolithic /ppc endpoint for the Campaign Audit page
// Each endpoint fetches only the data needed for its specific tab

// PPC KPI Summary (lightweight - for top boxes: spend, sales, acos, tacos, units, issues)
// Cache TTL: 5 minutes
router.get('/ppc/summary', auth, getLocation, analyseDataCache(300, 'ppc-summary'), getPPCKPISummary);

// Tab counts for all campaign analysis tabs (lightweight - for tab badges)
// Cache TTL: 10 minutes
router.get('/ppc/tab-counts', auth, getLocation, analyseDataCache(600, 'ppc-tab-counts'), getTabCounts);

// High ACOS Campaigns (Tab 0) - ACOS > 40% and sales > 0
// Query params: page, limit, startDate, endDate
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/ppc/high-acos', auth, getLocation, analyseDataCache(600, 'ppc-high-acos'), getHighAcosCampaigns);

// Wasted Spend Keywords (Tab 1) - cost > 0 and sales < 0.01
// Query params: page, limit, startDate, endDate
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/ppc/wasted-spend', auth, getLocation, analyseDataCache(600, 'ppc-wasted-spend'), getWastedSpendKeywords);
// The Wasted Ad Spend card: spend in campaigns with no purchases in the range (SP, SB, SD, ST).
router.get('/ppc/wasted-campaign-spend', auth, getLocation, analyseDataCache(600, 'ppc-wasted-campaigns'), getWastedCampaignSpend);

// Campaigns Without Negative Keywords (Tab 2)
// Query params: page, limit
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/ppc/no-negatives', auth, getLocation, analyseDataCache(600, 'ppc-no-negatives'), getCampaignsWithoutNegatives);

// Top Performing Keywords (Tab 3) - ACOS < 20%, sales > 100, impressions > 1000
// Query params: page, limit, startDate, endDate
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/ppc/top-keywords', auth, getLocation, analyseDataCache(600, 'ppc-top-keywords'), getTopPerformingKeywords);

// Search Terms with Zero Sales (Tab 4) - clicks >= 10 and sales < 0.01
// Query params: page, limit, startDate, endDate
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/ppc/zero-sales', auth, getLocation, analyseDataCache(600, 'ppc-zero-sales'), getSearchTermsZeroSales);

// Auto Campaign Insights (Tab 5) - sales > 30, auto campaign, not in manual campaigns
// Query params: page, limit, startDate, endDate
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/ppc/auto-insights', auth, getLocation, analyseDataCache(600, 'ppc-auto-insights'), getAutoCampaignInsights);

// ASIN daily PPC aggregation (ProductWiseSponsoredAdsItem — spend + sales per ASIN per date)
// Query params: startDate, endDate (YYYY-MM-DD; default last 30 days through yesterday)
// Cache TTL: 10 minutes
router.get('/ppc/asin-daily', auth, getLocation, analyseDataCache(600, 'ppc-asin-daily'), getAsinDailyAggregation);

// The PPC page's pause / negative buttons used to change Amazon Ads straight from
// these endpoints, with no preview or record. They now go through /api/actions/ads
// (previewed, approved, logged); these paths say so.
const adsWritesMoved = (req, res) => res.status(410).json({
    statusCode: 410,
    data: null,
    message: 'Changes on Amazon Ads now need your approval: reload the page and use the buttons again.'
});
router.post('/ads/pause-keyword', auth, adsWritesMoved);
router.post('/ads/add-to-negative', auth, adsWritesMoved);
router.post('/ads/pause-and-add-to-negative', auth, adsWritesMoved);
router.post('/ads/pause-keywords', auth, adsWritesMoved);
router.post('/ads/pause-and-add-to-negative-bulk', auth, adsWritesMoved);

// ===== ESF-ONLY CLIENT DASHBOARD =====
// Total Sales / PPC Sales / ACOS charted and tabled by day, with the selected
// window compared against a previous one.
// Visible ONLY to ESF-managed clients - esfClientOnly returns 403 otherwise.
// Query params: startDate, endDate, compareStartDate, compareEndDate (YYYY-MM-DD)
// Cache TTL: 10 minutes (keyed per date range by the cache middleware)
router.get('/esf/client-dashboard', auth, esfClientOnly, getLocationOptional, analyseDataCache(600, 'esf-client-dashboard'), getEsfClientDashboard);

// The Status page reads the nightly Zoho task sync. No getLocation: this is
// project data, not marketplace data, so it has no country/region dimension.
// Cached briefly because the underlying rows only change once a day anyway.
// Read-only, so a past Fix it buyer keeps it too (esfClientOnly.orFixItHistory).
router.get('/esf/project-status', auth, esfClientOnly.orFixItHistory, analyseDataCache(300, 'esf-project-status'), getEsfProjectStatus);

// The Untapped page, from the same nightly Zoho sync. No getLocation, for the same
// reason as the Status route above.
//
// Deliberately NOT cached. analyseDataCache is a no-op on these ESF routes — it needs
// req.country/req.region and bails without them (middlewares/redisCache.js), and none of
// them run getLocation. Adding it here would read like caching while doing nothing, and
// the rows only change once a day regardless.
router.get('/esf/untapped', auth, esfClientOnly, getEsfUntapped);

// Invoices + the card on file, from the nightly Zoho Billing sync. Same shape as the
// Status route above: no getLocation (billing has no marketplace dimension) and a
// short cache, since the rows only change once a day.
router.get('/esf/billing', auth, esfClientOnly, analyseDataCache(300, 'esf-billing'), getEsfBilling);

// The invoice PDF. Deliberately NOT behind analyseDataCache — that cache serves JSON
// and would corrupt a binary body. Scoped to the caller inside the controller.
router.get('/esf/billing/invoices/:invoiceNumber/pdf', auth, esfClientOnly, downloadEsfInvoice);

// Every recurring report type, each computed live from the collection that backs it,
// for the WHOLE account: each report covers every connected marketplace, whichever one
// is selected. getLocationOptional stays only because analyseDataCache keys on it — the
// payload is the same under every marketplace, so that is a duplicate entry, never a wrong
// one. It is the OPTIONAL variant because the strict one answers 401 without the cookie,
// and a client who has not connected Amazon yet does not have one: that made Reports the
// only client-facing ESF page that hard-failed on day one. Clients with a marketplace
// still get the cache; clients without get an uncached page instead of a dead one.
// Cached for 10 minutes:
// the underlying snapshots are refreshed hourly at most, and the fan-out here touches
// eight collections, so re-running it per page view would be wasteful.
router.get('/esf/reports', auth, esfClientOnly, getLocationOptional, analyseDataCache(600, 'esf-reports'), getEsfReportsData);

// When the client's next batch of reports goes out. Registered before the :reportKey routes
// so a future bare '/esf/reports/:reportKey' cannot swallow "next" as a key.
//
// No getLocationOptional: nothing here is marketplace-scoped. No analyseDataCache either —
// that middleware keys on req.country and bails without it, so it would read as caching while
// doing nothing at all for exactly the clients this endpoint was added for.
router.get('/esf/reports/next', auth, esfClientOnly, getEsfNextReport);

// One page of a single report's table, for the preview panel's pagination.
// Deliberately NOT behind analyseDataCache: that middleware builds its key from
// pageType + user + marketplace only, adding page/limit for a hardcoded list of
// pageTypes (see redisCache.js). This route would therefore serve page 1 of the
// first report for every page of every report. Rebuilding one report costs a
// couple of Mongo reads against snapshots, which is cheaper than the bug.
router.get('/esf/reports/:reportKey/rows', auth, esfClientOnly, getLocationOptional, getEsfReportRowsData);

// Every captured edition of one report, for the Report History page. Cached for
// 10 minutes and keyed per report by the path, which analyseDataCache does not
// see — so, like the rows route above, it is left uncached rather than served
// the wrong report's history.
router.get('/esf/reports/:reportKey/history', auth, esfClientOnly, getLocationOptional, getEsfReportHistoryData);
// One report for the whole account at emailed-PDF depth, for Download.
router.get('/esf/reports/:reportKey/document', auth, esfClientOnly, getLocationOptional, getEsfReportDocumentData);

// Deliberately NOT behind analyseDataCache. Every sibling ESF route uses a 300s TTL;
// on a chat surface that makes a reply appear to vanish for five minutes.
router.get('/esf/messages', auth, esfClientOnly, getEsfMessages);
// Raise a ticket. The open-ticket cap lives in the service rather than here, because
// the thing worth preventing is sprawl (twenty threads about one problem), not speed.
router.post('/esf/messages', auth, esfClientOnly, gmailUpload.array('files', 5), postEsfNewTicket);
router.get('/esf/messages/:threadId', auth, esfClientOnly, getEsfMessageThread);
router.post('/esf/messages/:threadId/reply', auth, esfClientOnly, gmailUpload.array('files', 5), postEsfMessageReply);
router.get('/esf/messages/:threadId/attachments/:messageId/:index', auth, esfClientOnly, downloadEsfAttachment);

// Request a task. Files go to Gmail (Zoho cannot accept them on this portal), so this
// uses the same upload middleware and limits as Messages.
router.post('/esf/task-requests', auth, esfClientOnly, gmailUpload.array('files', 5), postEsfTaskRequest);

/**
 * Reply to a task from the Status page — text, files, or both, sent on to Zoho.
 *
 * Not cached, obviously, and deliberately not behind analyseDataCache: the GET above
 * caches for 300s, so a client can briefly still see "waiting on you" after replying.
 * The response carries the new state so the page can update without a refetch.
 *
 * Multer errors (too large, too many, wrong type) arrive as thrown errors rather than
 * validation results, so they are translated here instead of in the controller — the
 * request never reaches it.
 */
router.post(
    '/esf/project-status/tasks/:taskId/reply',
    auth,
    esfClientOnly,
    (req, res, next) => zohoUpload.array('files', MAX_FILES)(req, res, (error) => {
        if (!error) {
            return next();
        }

        const message = error.code === 'LIMIT_FILE_SIZE'
            ? `Each file must be under ${Math.round(MAX_FILE_BYTES / (1024 * 1024))}MB`
            : error.code === 'LIMIT_FILE_COUNT'
                ? `Please attach at most ${MAX_FILES} files`
                : error.code === 'UNSUPPORTED_FILE_TYPE'
                    ? error.message
                    : 'We could not read that upload';

        return res.status(400).json(new ApiResponse(400, '', message));
    }),
    postEsfTaskReply
);

/**
 * Deliverables the team produced (Zoho WorkDrive files on task comments), for the Status page.
 * Binary responses: deliberately NOT behind analyseDataCache, which would corrupt them, as
 * with the invoice PDF route. Scoped to the client's own project inside the controller.
 */
router.get('/esf/project-status/files/:key', auth, esfClientOnly.orFixItHistory, downloadDeliverable);
router.get('/esf/project-status/tasks/:taskId/files.zip', auth, esfClientOnly.orFixItHistory, downloadTaskZip);
router.post('/esf/project-status/files/:key/visibility', auth, esfClientOnly, setDeliverableVisibility);

// ===== ISSUES PAGE =====
// Returns issues summary data
router.get('/issues', auth, getLocation, analyseDataCache(3600, 'issues'), getIssuesData);

// ===== ISSUES BY PRODUCT PAGE =====
// Returns detailed issues by product data
router.get('/issues-by-product', auth, getLocation, analyseDataCache(3600, 'issues-by-product'), getIssuesByProductData);

// ===== ISSUES PAGINATED ENDPOINTS (OPTIMIZED) =====
// These endpoints replace the monolithic /issues and /issues-by-product endpoints
// Each endpoint fetches only the data needed for its specific tab/section

// Issues Summary - Fast endpoint for counts only (uses pre-computed IssueSummary)
// Returns: totalRankingErrors, totalConversionErrors, totalInventoryErrors, totalAccountErrors, etc.
// Expected time: ~10-50ms | Cache TTL: 1 hour
router.get('/issues/summary', auth, getLocation, analyseDataCache(3600, 'issues-summary'), getIssuesSummary);

// Ranking Issues - Paginated list for Ranking tab
// Query params: page (default: 1), limit (default: 10)
// Expected time: ~50-100ms | Cache TTL: 10 minutes (only page 1 cached)
router.get('/issues/ranking', auth, getLocation, analyseDataCache(600, 'issues-ranking'), getRankingIssues);

// Conversion Issues - Paginated list for Conversion tab (includes buy box data)
// Query params: page (default: 1), limit (default: 10)
// Expected time: ~50-100ms | Cache TTL: 10 minutes (only page 1 cached)
router.get('/issues/conversion', auth, getLocation, analyseDataCache(600, 'issues-conversion'), getConversionIssues);

// Inventory Issues - Paginated list for Inventory tab
// Query params: page (default: 1), limit (default: 10)
// Expected time: ~50-100ms | Cache TTL: 10 minutes (only page 1 cached)
router.get('/issues/inventory', auth, getLocation, analyseDataCache(600, 'issues-inventory'), getInventoryIssues);

// Account Issues - Account health and issues (no pagination - small data set)
// Expected time: ~20-50ms | Cache TTL: 1 hour
router.get('/issues/account', auth, getLocation, analyseDataCache(3600, 'issues-account'), getAccountIssues);

// Products with Issues - Paginated list for Issues by Product page
// Query params: page (default: 1), limit (default: 6), sort, sortOrder, priority, search
// Sort options: issues, sessions, conversion, sales, acos, name, asin, price
// Priority filter: high (>=5), medium (2-4), low (1)
// Expected time: ~50-150ms | Cache TTL: 10 minutes (only page 1 cached)
router.get('/issues/products', auth, getLocation, analyseDataCache(600, 'issues-products'), getProductsWithIssues);

// ===== PRODUCT HISTORY (for single product trend graphs) =====
// Returns historical performance data for a specific ASIN
router.get('/product-history/:asin', auth, getLocation, validateAsinParam, getProductHistory);

// ===== PER-ASIN PRODUCT DETAILS ENDPOINTS =====
// These endpoints fetch data for a single ASIN when not present in cached issues-by-product data
// No Redis cache - these are fast per-ASIN queries

// GET /product/:asin/info - Basic product info (name, SKU, price, image, sales, profit, ratings)
router.get('/product/:asin/info', auth, getLocation, validateAsinParam, getProductBasicInfo);

// GET /product/:asin/performance - Performance metrics with optional comparison
// Query params: comparison (none | wow | mom)
router.get('/product/:asin/performance', auth, getLocation, validateAsinParam, getProductPerformance);

// GET /product/:asin/issues - Full issues structure (ranking, conversion, inventory errors)
router.get('/product/:asin/issues', auth, getLocation, validateAsinParam, getProductIssues);

// GET /product/:asin/ppc-issues - PPC-related issues for the product
// Returns: ad metrics (spend, sales, ACOS, CTR), detected issues, keywords, ad group breakdown
router.get('/product/:asin/ppc-issues', auth, getLocation, validateAsinParam, getProductPPCIssues);

// GET /product/:asin/ppc-wasted-spend - Wasted spend keywords for the product (paginated)
// Query params: page, limit (default: 1, 10)
router.get('/product/:asin/ppc-wasted-spend', auth, getLocation, validateAsinParam, getProductWastedSpendKeywords);

// GET /product/:asin/ppc-top-keywords - Top performing keywords for the product (paginated)
// Query params: page, limit (default: 1, 10)
router.get('/product/:asin/ppc-top-keywords', auth, getLocation, validateAsinParam, getProductTopPerformingKeywords);

// GET /product/:asin/ppc-zero-sales-search-terms - Search terms with zero sales for the product (paginated)
// Query params: page, limit (default: 1, 10)
router.get('/product/:asin/ppc-zero-sales-search-terms', auth, getLocation, validateAsinParam, getProductSearchTermsZeroSales);

// GET /product/:asin/ppc-keyword-tab-counts - Tab counts for product PPC keyword tables
// Returns: counts for wastedSpend, topPerforming, searchTermsZeroSales
router.get('/product/:asin/ppc-keyword-tab-counts', auth, getLocation, validateAsinParam, getProductPPCKeywordTabCounts);

// ===== KEYWORD ANALYSIS PAGE =====
// Returns keyword analysis data
router.get('/keyword-analysis', auth, getLocation, analyseDataCache(3600, 'keyword-analysis'), getKeywordAnalysisData);

// ===== REIMBURSEMENT DASHBOARD =====
// Returns reimbursement data
router.get('/reimbursement', auth, getLocation, analyseDataCache(3600, 'reimbursement'), getReimbursementData);

// ===== INVENTORY PAGE =====
// Returns inventory data
router.get('/inventory', auth, getLocation, analyseDataCache(3600, 'inventory'), getInventoryData);

// ===== YOUR PRODUCTS PAGE =====
// Returns all products with status, ratings, A+ content info
// Cache TTL: 15 minutes (shorter than other pages due to frequent product updates)
// Only page 1 is cached - Load More requests (page > 1) bypass cache for data consistency
router.get('/your-products', auth, getLocation, analyseDataCache(900, 'your-products'), getYourProductsData);

// ===== YOUR PRODUCTS V2 (OPTIMIZED) =====
// Uses MongoDB aggregation - does NOT load full Seller document
// Much faster for large product catalogs

// Initial load - returns summary counts + first 20 Active products in ONE call
// This is the ONLY call needed on first render
// Cache TTL: 15 minutes
router.get('/your-products-v2/initial', auth, getLocation, analyseDataCache(900, 'your-products-v2-initial'), getYourProductsInitialV2);

// Products by status - called on tab switch (Inactive/Incomplete) or Load More
// Query params: status (required: Active|Inactive|Incomplete), page, limit
// Cache TTL: 15 minutes, keyed by status + page + limit
router.get('/your-products-v2/products', auth, getLocation, analyseDataCache(900, 'your-products-v2-products'), getYourProductsByStatusV2);

// ===== YOUR PRODUCTS V3 (HIGHLY OPTIMIZED - SEPARATE ENDPOINTS) =====
// Each endpoint is minimal and fast - returns only what's needed

// Summary endpoint - counts only (for summary boxes)
// Returns: totalProducts, activeProducts, inactiveProducts, incompleteProducts, productsWithoutAPlus, hasBrandStory
// Cache TTL: 15 minutes
router.get('/your-products-v3/summary', auth, getLocation, analyseDataCache(900, 'your-products-v3-summary'), getYourProductsSummaryV3);

// Active products - paginated (NO A+ or Ads columns)
// Query params: page, limit (default: page=1, limit=20)
// Cache TTL: 15 minutes (only page 1 cached)
router.get('/your-products-v3/active', auth, getLocation, analyseDataCache(900, 'your-products-v3-active'), getYourProductsActiveV3);

// Inactive products - paginated (from Seller model only)
// Query params: page, limit
// Cache TTL: 15 minutes (only page 1 cached)
router.get('/your-products-v3/inactive', auth, getLocation, analyseDataCache(900, 'your-products-v3-inactive'), getYourProductsInactiveV3);

// Incomplete products - paginated (from Seller model only)
// Query params: page, limit
// Cache TTL: 15 minutes (only page 1 cached)
router.get('/your-products-v3/incomplete', auth, getLocation, analyseDataCache(900, 'your-products-v3-incomplete'), getYourProductsIncompleteV3);

// Non-Sellable products (Inactive + Incomplete combined) - paginated (from Seller model only)
// Returns both inactive and incomplete products in a single request
// Note: B2B pricing is NOT included for non-sellable products
// Query params: page, limit
// Cache TTL: 15 minutes (only page 1 cached)
router.get('/your-products-v3/non-sellable', auth, getLocation, analyseDataCache(900, 'your-products-v3-non-sellable'), getYourProductsNonSellableV3);

// Products without A+ content - paginated
// Query params: page, limit
// Cache TTL: 15 minutes (only page 1 cached)
router.get('/your-products-v3/without-aplus', auth, getLocation, analyseDataCache(900, 'your-products-v3-without-aplus'), getYourProductsWithoutAPlusV3);

// Products not targeted in ads - paginated (Active products only)
// Query params: page, limit
// Cache TTL: 15 minutes (only page 1 cached)
router.get('/your-products-v3/not-targeted-in-ads', auth, getLocation, analyseDataCache(900, 'your-products-v3-not-targeted-in-ads'), getYourProductsNotTargetedInAdsV3);

// ===== V3 OPTIMIZATION TAB (LIGHTWEIGHT) =====
// Dedicated fast endpoint for optimization tab - skips full Analyse/analyseData
// Only fetches: active products + BuyBoxData + EconomicsMetrics + SponsoredAds
// Frontend generates recommendations client-side
// Query params: page, limit
// Cache TTL: 10 minutes (only page 1 cached)
router.get('/your-products-v3/optimization', auth, getLocation, analyseDataCache(600, 'your-products-v3-optimization'), getOptimizationProductsV3);

// ===== ACCOUNT HISTORY PAGE =====
// Returns historical account metrics data
router.get('/account-history', auth, getLocation, analyseDataCache(3600, 'account-history'), getAccountHistoryData);

// ===== TASKS PAGE =====
// Returns tasks data
router.get('/tasks', auth, getLocation, getTasksData);
// Open-task counts for the sidebar badges (every page), instead of the full task list.
router.get('/tasks/counts', auth, getLocation, getTaskCounts);
// The Tasks page a page at a time (TaskPageService): summary + highlighted rows, the next page
// of the rest, and the CSV export. Not cached: a tick must show at once.
router.get('/tasks/overview', auth, getLocation, getTasksOverview);
router.get('/tasks/list', auth, getLocation, getTasksList);
router.get('/tasks/export.csv', auth, getLocation, exportTasksCsv);

// Update task status
router.put('/tasks/status', auth, validateTaskStatusBody, updateTaskStatus);

// Make the changes the seller approved on the Tasks page (TaskActionService).
router.post('/tasks/approve-actions', auth, getLocation, approveTaskActions);

// "I made this change" on a detail-page-changed task.
router.post('/tasks/listing-changes/confirm', auth, getLocation, confirmListingChanges);

// The seller's replenishment lead time for this marketplace.
router.get('/inventory/lead-time', auth, getLocation, getLeadTime);
router.put('/inventory/lead-time', auth, getLocation, setLeadTime);

// Fees at Risk dashboard tile (the fees we have data for).
router.get('/dashboard/fees-at-risk', auth, getLocation, getFeesAtRisk);

// ===== PPC METRICS (from PPCMetrics Model) =====
// Get latest PPC metrics for dashboards
// Cache TTL: 10 minutes
router.get('/ppc-metrics/latest', auth, getLocation, analyseDataCache(600, 'ppc-metrics-latest'), getLatestPPCMetrics);

// Get PPC metrics filtered by date range
// Note: Date range params handled via ppc-metrics-filter cache type (includes dates in key)
// Cache TTL: 10 minutes
router.get('/ppc-metrics/filter', auth, getLocation, analyseDataCache(600, 'ppc-metrics-filter'), getPPCMetricsByDateRange);

// Get PPC metrics for graph/chart display
// Cache TTL: 10 minutes
router.get('/ppc-metrics/graph', auth, getLocation, analyseDataCache(600, 'ppc-metrics-graph'), getPPCMetricsForGraph);

// Get PPC metrics history
// Cache TTL: 10 minutes
router.get('/ppc-metrics/history', auth, getLocation, analyseDataCache(600, 'ppc-metrics-history'), getPPCMetricsHistory);

// ===== PPC UNITS SOLD (from PPCUnitsSold Model) =====
// Get latest PPC units sold data (default: 30 days)
// Cache TTL: 10 minutes
router.get('/ppc-units-sold/latest', auth, getLocation, analyseDataCache(600, 'ppc-units-sold-latest'), getLatestPPCUnitsSold);

// Get PPC units sold filtered by date range
// Note: Date range params handled via ppc-units-sold-filter cache type (includes dates in key)
// Cache TTL: 10 minutes
router.get('/ppc-units-sold/filter', auth, getLocation, analyseDataCache(600, 'ppc-units-sold-filter'), getPPCUnitsSoldByDateRange);

// Get PPC units sold summary for KPI display
// Cache TTL: 10 minutes
router.get('/ppc-units-sold/summary', auth, getLocation, analyseDataCache(600, 'ppc-units-sold-summary'), getPPCUnitsSoldSummary);

module.exports = router;

