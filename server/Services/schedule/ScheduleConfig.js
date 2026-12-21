/**
 * ScheduleConfig.js
 * 
 * Configuration for scheduling different API functions based on days of the week.
 * This file defines which functions should run on which days.
 */

// Sunday (weekly) - Functions that run only on Sunday
const SUNDAY_FUNCTIONS = {
    'productReview': {
        service: require('../Sp_API/NumberOfProductReviews.js'),
        functionName: 'addReviewDataTODatabase',
        description: 'Product Reviews Data',
        apiDataKey: 'productReview'
    },
    'keywordRecommendations': {
        service: require('../AmazonAds/KeyWordsRecommendations.js'),
        functionName: 'getKeywordRecommendations',
        description: 'Keyword Recommendations',
        requiresAdsToken: true,
        apiDataKey: 'keywordRecommendations'
    },
    // ── 'ltsfData' (Long-Term Storage Fee Charges) is DELIBERATELY NOT REGISTERED ──
    // The sync exists at Services/Sp_API/GET_FBA_FULFILLMENT_LONGTERM_STORAGE_FEE_CHARGES_DATA.js
    // and its report TYPE is verified, but its TSV column mapping has never been
    // checked against a live response — no public source documents this report's
    // headers. Running it unverified would silently store $0 long-term storage
    // fees and burn a weekly report-quota slot for nothing.
    //
    // To enable:
    //   1. node server/scripts/discoverLtsfReportHeaders.js --user-id=<id> --country=<CC> --region=<RR>
    //   2. Correct the findField() candidate lists in the sync file to the real headers
    //   3. Restore the entry below, and re-add 'ltsfData' to the batch-routing list
    //      and _SLICE_CATEGORY_MAP.inventory in ScheduledIntegration.js
    //
    // 'ltsfData': {
    //     service: require('../Sp_API/GET_FBA_FULFILLMENT_LONGTERM_STORAGE_FEE_CHARGES_DATA.js'),
    //     functionName: null, // Default export, use service directly
    //     description: 'Long-Term Storage Fee Charges',
    //     requiresAccessToken: true,
    //     apiDataKey: 'ltsfData',
    //     isDefaultExport: true
    // },

    // Listing items for ACTIVE SKUs (one GET per SKU).
    // Weekly rather than daily: this endpoint supplies `has_b2b_pricing` and the
    // backend generic_keyword, both of which are listing configuration that rarely
    // changes, and a daily run would cost ~1 call per active SKU per account per day.
    // NOTE: this entry is NOT dispatched through the promise registry — it is handled
    // inline in ScheduledIntegration.fetchScheduledApiData (it needs paired sku/asin
    // arrays and persists its own results). The entry exists so the inline block knows
    // today is a day it should run. It is assigned to batch 4 (sched_batch_4).
    'GetListingItem': {
        service: require('../Sp_API/GetListingItemsIssues.js'),
        functionName: 'GetListingItem',
        description: 'Listing Items (Active SKUs)',
        requiresAccessToken: true,
        apiDataKey: 'listingItems'
    },
    // FBA removal orders, for "Pending removals" on the ESF FBA Aged Inventory
    // report. Weekly: that report is monthly, and removals move over days.
    'removalOrdersData': {
        service: require('../Sp_API/GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA.js'),
        functionName: null, // Default export, use service directly
        description: 'FBA Removal Orders',
        requiresAccessToken: true,
        apiDataKey: 'removalOrdersData',
        isDefaultExport: true
    },
    // FBA fee estimates per SKU (size tier, dimensions, expected fulfilment fee), for the
    // tasks-logics.xlsx "FBA fee increase or size tier change" task, which compares this
    // week's snapshot with last week's. Weekly: fees and size tiers change rarely, and
    // ProductWiseFBADataService keeps the last 3 batches, so that is 3 weeks of history.
    // Its columns are copied as-is from the report, so no header mapping can drift.
    'fbaFeeEstimatesData': {
        service: require('../Sp_API/GetProductWiseFBAData.js'),
        functionName: null, // Default export, use service directly
        description: 'FBA Fee Estimates',
        requiresAccessToken: true,
        apiDataKey: 'fbaFeeEstimatesData',
        isDefaultExport: true
    },
    // Who offers on the seller's own brand listings (top 200 by revenue), for the
    // tasks-logics.xlsx "New seller on brand listing" task. Weekly: the Product Pricing
    // batch call allows one request per 11s, so 200 ASINs take about two minutes.
    // Batch 3, after the brand sync. Stored in BrandOfferSnapshot, never in
    // CompetitiveOffers (the ESF Buy Box report's source).
    // FBA customer returns with their reasons, for the tasks-logics.xlsx "Return
    // reason spike" task. Weekly: the rule looks at 30 days of returns.
    'customerReturnsData': {
        service: require('../Sp_API/GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA.js'),
        functionName: null, // Default export, use service directly
        description: 'FBA Customer Returns',
        requiresAccessToken: true,
        apiDataKey: 'customerReturnsData',
        isDefaultExport: true
    },
    // Weekly reads for "priced above featured offer", Subscribe & Save and inbound
    // placement fees (tasks-logics.xlsx). Batch 3, after the daily Sales & Traffic read.
    'weeklySignalsData': {
        service: require('../Sp_API/WeeklySignalsSync.js'),
        functionName: null, // Default export, use service directly
        description: 'Weekly pricing, Subscribe & Save and placement fee reads',
        requiresAccessToken: true,
        apiDataKey: 'weeklySignalsData',
        isDefaultExport: true
    },
    'brandOffersData': {
        service: require('../Sp_API/BrandOffersSync.js'),
        functionName: null, // Default export, use service directly
        description: 'Brand Listing Offers',
        requiresAccessToken: true,
        apiDataKey: 'brandOffersData',
        isDefaultExport: true
    },
    // ── The two AI views are NOT registered here, deliberately ──
    // Both derive from TaskItem, and tasks are refreshed by addNewAccountHistory,
    // which runs AFTER fetchScheduledApiData completes. A batch-5 service would
    // therefore narrate the previous cycle's tasks. They are invoked directly after
    // ScheduledIntegration.addNewAccountHistory instead, matching the order
    // Integration.addNewAccountHistory already uses.
    //
    // Note they are not on a weekday schedule at all: they fire when a task REBUILD
    // happens, since task renewal is a rolling per-account 7-day timer rather than a
    // fixed day. Registering them here — on any day — would reintroduce the mismatch
    // between a view and the tasks it describes. See the call site for the full note.
};

// Monday, Wednesday, Friday (3x/week) - Non-ads services that don't need daily freshness.
// All Amazon Ads services (reports + entities) have been moved to DAILY_FUNCTIONS.
const MON_WED_FRI_FUNCTIONS = {
    // MCP SalesOnly (key retained as mcpEconomicsData for backward compatibility)
    'mcpEconomicsData': {
        service: require('../MCP/MCPSalesOnlyIntegration.js'),
        functionName: 'fetchAndStoreSalesOnlyData',
        description: 'MCP SalesOnly Data',
        requiresRefreshToken: true,
        apiDataKey: 'mcpEconomicsData'
    },
};

// Previously Tue/Thu/Sat/Sun only — now empty since BuyBox moved to DAILY_FUNCTIONS
const OTHER_DAYS_FUNCTIONS = {};

// Every day except Sunday - the fees file Refunzo asks for in each daily run. Sunday's weekly
// 'fbaFeeEstimatesData' already shares that day's file (and stores the snapshot), so it is not asked twice.
// Shares only, stores nothing, and asks Amazon only for people with a Refunzo account (GetProductWiseFBAData).
const NOT_SUNDAY_FUNCTIONS = {
    'fbaFeesForRefunzo': {
        service: require('../Sp_API/GetProductWiseFBAData.js').getReportForRefunzo,
        functionName: null,
        description: 'FBA Fee Estimates (daily file for Refunzo)',
        requiresAccessToken: true,
        apiDataKey: 'fbaFeesForRefunzo',
        isDefaultExport: true
    },
};

// Saturday (weekly) - Reimbursement data fetching and calculation functions
// Note: Data fetching functions run first to ensure fresh data for calculations
const SATURDAY_FUNCTIONS = {
    // Data fetching for reimbursement calculations
    'ledgerSummaryViewData': {
        service: require('../Sp_API/GET_LEDGER_SUMMARY_VIEW_DATA.js'),
        functionName: null, // Default export
        description: 'Ledger Summary View Data (for Lost/Found Units)',
        requiresAccessToken: true,
        apiDataKey: 'ledgerSummaryViewData',
        isDefaultExport: true
    },
    'ledgerDetailViewData': {
        service: require('../Sp_API/GET_LEDGER_DETAIL_VIEW_DATA.js'),
        functionName: null, // Default export
        description: 'Ledger Detail View Data (for Damaged/Disposed)',
        requiresAccessToken: true,
        apiDataKey: 'ledgerDetailViewData',
        isDefaultExport: true
    },
    'fbaReimbursementsData': {
        service: require('../Sp_API/GET_FBA_REIMBURSEMENTS_DATA.js'),
        functionName: null, // Default export
        description: 'FBA Reimbursements Data (for Lost Inventory)',
        requiresAccessToken: true,
        apiDataKey: 'fbaReimbursementsData',
        isDefaultExport: true
    },
    // Reimbursement calculation functions
    'calculateShipmentDiscrepancy': {
        service: require('../Calculations/Reimbursement.js'),
        functionName: 'calculateShipmentDiscrepancy',
        description: 'Shipment Discrepancy Reimbursement'
    },
    'calculateLostInventoryReimbursement': {
        service: require('../Calculations/Reimbursement.js'),
        functionName: 'calculateLostInventoryReimbursement',
        description: 'Lost Inventory Reimbursement'
    },
    'calculateDamagedInventoryReimbursement': {
        service: require('../Calculations/Reimbursement.js'),
        functionName: 'calculateDamagedInventoryReimbursement',
        description: 'Damaged Inventory Reimbursement'
    },
    'calculateDisposedInventoryReimbursement': {
        service: require('../Calculations/Reimbursement.js'),
        functionName: 'calculateDisposedInventoryReimbursement',
        description: 'Disposed Inventory Reimbursement'
    }
};

// Daily - All other functions that run every day
// NOTE: All Amazon Ads services (PPC reports + entity endpoints) run daily to ensure
// no staleness gap between performance data and structural data (campaigns, keywords, etc.).
const DAILY_FUNCTIONS = {
    // --- Amazon Ads: PPC Async Report Services (isolated into sched_ads phase) ---
    'ppcSpendsBySKU': {
        service: require('../AmazonAds/GetPPCProductWise.js'),
        functionName: 'getPPCSpendsBySKU',
        description: 'PPC Spends by SKU',
        requiresAdsToken: true,
        apiDataKey: 'ppcSpendsBySKU'
    },
    'adsKeywordsPerformanceData': {
        service: require('../AmazonAds/GetWastedSpendKeywords.js'),
        functionName: 'getKeywordPerformanceReport',
        description: 'Ads Keywords Performance',
        requiresAdsToken: true,
        apiDataKey: 'adsKeywordsPerformanceData'
    },
    'ppcSpendsDateWise': {
        service: require('../AmazonAds/GetDateWiseSpendKeywords.js'),
        functionName: 'getPPCSpendsDateWise',
        description: 'PPC Spends Date Wise',
        requiresAdsToken: true,
        apiDataKey: 'ppcSpendsDateWise'
    },
    'ppcMetricsAggregated': {
        service: require('../AmazonAds/GetPPCMetrics.js'),
        functionName: 'getPPCMetrics',
        description: 'PPC Metrics (Aggregated)',
        requiresAdsToken: true,
        apiDataKey: 'ppcMetricsAggregated'
    },
    // --- Amazon Ads: Entity endpoints (campaigns, ad groups, keywords) ---
    // Moved from MON_WED_FRI_FUNCTIONS so structural data is never stale relative
    // to the daily PPC report data above.
    'campaignData': {
        service: require('../AmazonAds/GetCampaigns.js'),
        functionName: 'getCampaign',
        description: 'Campaign Data',
        requiresAdsToken: true,
        apiDataKey: 'campaignData'
    },
    'adGroupsData': {
        service: require('../AmazonAds/AdGroups.js'),
        functionName: 'getAdGroups',
        description: 'Ad Groups Data',
        requiresAdsToken: true,
        apiDataKey: 'adGroupsData'
    },
    'adsKeywords': {
        service: require('../AmazonAds/Keywords.js'),
        functionName: 'getKeywords',
        description: 'Ads Keywords',
        requiresAdsToken: true,
        apiDataKey: 'adsKeywords'
    },
    'negativeKeywords': {
        service: require('../AmazonAds/NegetiveKeywords.js'),
        functionName: 'getNegativeKeywords',
        description: 'Negative Keywords',
        requiresAdsToken: true,
        apiDataKey: 'negativeKeywords'
    },
    'searchKeywords': {
        service: require('../AmazonAds/GetSearchKeywords.js'),
        functionName: 'getSearchKeywords',
        description: 'Search Keywords',
        requiresAdsToken: true,
        apiDataKey: 'searchKeywords'
    },
    'v2data': {
        service: require('../Sp_API/V2_Seller_Performance_Report.js'),
        functionName: null, // Default export, use service directly
        description: 'V2 Seller Performance Report',
        requiresAccessToken: true,
        apiDataKey: 'v2data',
        isDefaultExport: true
    },
    'v1data': {
        service: require('../Sp_API/GET_V1_SELLER_PERFORMANCE_REPORT.js'),
        functionName: null, // Default export, use service directly
        description: 'V1 Seller Performance Report',
        requiresAccessToken: true,
        apiDataKey: 'v1data',
        isDefaultExport: true
    },
    'RestockinventoryData': {
        service: require('../Sp_API/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT.js'),
        functionName: null, // Default export, use service directly
        description: 'Restock Inventory Recommendations',
        requiresAccessToken: true,
        apiDataKey: 'RestockinventoryData',
        isDefaultExport: true
    },
    'fbaInventoryPlanningData': {
        service: require('../Sp_API/GET_FBA_INVENTORY_PLANNING_DATA.js'),
        functionName: null, // Default export, use service directly
        description: 'FBA Inventory Planning',
        requiresAccessToken: true,
        apiDataKey: 'fbaInventoryPlanningData',
        isDefaultExport: true
    },
    'strandedInventoryData': {
        service: require('../Sp_API/GET_STRANDED_INVENTORY_UI_DATA.js'),
        functionName: null, // Default export, use service directly
        description: 'Stranded Inventory',
        requiresAccessToken: true,
        apiDataKey: 'strandedInventoryData',
        isDefaultExport: true
    },
    'inboundNonComplianceData': {
        service: require('../Sp_API/GET_FBA_FULFILLMENT_INBOUND_NONCOMPLIANCE_DATA.js'),
        functionName: null, // Default export, use service directly
        description: 'Inbound Non-Compliance',
        requiresAccessToken: true,
        apiDataKey: 'inboundNonComplianceData',
        isDefaultExport: true
    },
    // Amazon's Suppressed Listings Report, for the ESF catalogue "Suppressed"
    // count and the Buy Box report's suppressed-listings table. Daily because a
    // suppressed listing cannot be bought at all, so a week's lag is a week of
    // lost sales nobody was told about.
    'suppressedListingsData': {
        service: require('../Sp_API/GET_MERCHANTS_LISTINGS_FYP_REPORT.js'),
        functionName: null, // Default export, use service directly
        description: 'Suppressed Listings Report',
        requiresAccessToken: true,
        apiDataKey: 'suppressedListingsData',
        isDefaultExport: true
    },
    'shipment': {
        service: require('../Sp_API/shipment.js'),
        functionName: null, // Default export, use service directly
        description: 'Shipment Data',
        requiresAccessToken: true,
        apiDataKey: 'shipment',
        isDefaultExport: true
    },
    'brandData': {
        service: require('../Sp_API/GetBrand.js'),
        functionName: 'getBrand',
        description: 'Brand Data',
        requiresAccessToken: true,
        apiDataKey: 'brandData'
    },
    // Product issues - runs daily at the end (batch 5, after all API fetches)
    // Updates Seller model with per-product issueCount for dashboard/top issues
    'productIssues': {
        service: require('../Calculations/ProductIssuesService.js'),
        functionName: 'calculateAndStoreProductIssues',
        description: 'Product Issues',
        apiDataKey: 'productIssues',
        isCalculationService: true
    },
    // Dashboard issue counts (IssueSummary) and the Issues pages (IssuesDataChunks).
    // These ran on Sundays only while tasks changed daily, so the Issues page could
    // show last Sunday's problems next to today's tasks. They store from the same
    // batch-5 compute-once analyseData as productIssues (ScheduledIntegration
    // CALCULATION_STORERS), so running daily adds only the store, not a second
    // calculation.
    'issueSummary': {
        service: require('../Calculations/IssueSummaryService.js'),
        functionName: 'calculateAndStoreIssueSummary',
        description: 'Issue Summary',
        apiDataKey: 'issueSummary',
        isCalculationService: true, // Flag to indicate this is a calculation, not API fetch
        runOrder: 99 // Runs last after all data fetches
    },
    'issuesData': {
        service: require('../Calculations/IssuesDataService.js'),
        functionName: 'calculateAndStoreIssuesData',
        description: 'Issues Data (for Issues pages)',
        apiDataKey: 'issuesData',
        isCalculationService: true,
        runOrder: 101 // Runs after productIssues
    },

    // MCP BuyBox Data - fetches yesterday's traffic data daily
    'mcpBuyBoxData': {
        service: require('../MCP/MCPBuyBoxIntegration.js'),
        functionName: 'fetchAndStoreBuyBoxData',
        description: 'MCP BuyBox Data',
        requiresRefreshToken: true,
        apiDataKey: 'mcpBuyBoxData'
    },
    // Unified Finance Sync - Sales Report + Finance API → DailySkuFinance,
    // DailyOverheadFinance, AsinRelationship, FinanceSyncLog. Runs daily so
    // the profitability dashboard always has fresh data. Replaces the legacy
    // `expenseReport` (Finance API only) and `asinWiseSales` (Sales Report
    // only) entries that previously lived in MON_WED_FRI_FUNCTIONS.
    'financeSync': {
        service: require('../Sp_API/FinanceService.js'),
        functionName: 'syncFinanceData',
        description: 'Finance Sync (Sales + Expenses)',
        requiresAccessToken: true,
        apiDataKey: 'financeSync'
    }
};

/**
 * Get functions that should run on a specific day
 * @param {number} dayOfWeek - 0 (Sunday) to 6 (Saturday)
 * @returns {Object} Object with function configurations
 */
function getFunctionsForDay(dayOfWeek) {
    const functions = {};

    // Sunday = 0
    if (dayOfWeek === 0) {
        Object.assign(functions, SUNDAY_FUNCTIONS);
    }

    // Monday = 1, Wednesday = 3, Friday = 5
    if (dayOfWeek === 1 || dayOfWeek === 3 || dayOfWeek === 5) {
        Object.assign(functions, MON_WED_FRI_FUNCTIONS);
    }

    // Saturday = 6
    if (dayOfWeek === 6) {
        Object.assign(functions, SATURDAY_FUNCTIONS);
    }

    if (dayOfWeek !== 0) {
        Object.assign(functions, NOT_SUNDAY_FUNCTIONS);
    }

    // Daily functions run every day
    Object.assign(functions, DAILY_FUNCTIONS);

    // Other days functions (Tuesday=2, Thursday=4, Saturday=6, Sunday=0) - excludes Mon/Wed/Fri
    // Note: Saturday and Sunday already have their own functions, but we add OTHER_DAYS_FUNCTIONS to them too
    if (dayOfWeek === 0 || dayOfWeek === 2 || dayOfWeek === 4 || dayOfWeek === 6) {
        Object.assign(functions, OTHER_DAYS_FUNCTIONS);
    }

    return functions;
}

/**
 * Check if a specific function should run today
 * @param {string} functionKey - Key of the function
 * @param {number} dayOfWeek - 0 (Sunday) to 6 (Saturday)
 * @returns {boolean}
 */
function shouldRunFunction(functionKey, dayOfWeek) {
    // Check if it's a daily function
    if (DAILY_FUNCTIONS[functionKey]) {
        return true;
    }

    if (dayOfWeek !== 0 && NOT_SUNDAY_FUNCTIONS[functionKey]) {
        return true;
    }

    // Check Sunday functions
    if (dayOfWeek === 0 && SUNDAY_FUNCTIONS[functionKey]) {
        return true;
    }

    // Check Monday/Wednesday/Friday functions
    if ((dayOfWeek === 1 || dayOfWeek === 3 || dayOfWeek === 5) && MON_WED_FRI_FUNCTIONS[functionKey]) {
        return true;
    }

    // Check Saturday functions
    if (dayOfWeek === 6 && SATURDAY_FUNCTIONS[functionKey]) {
        return true;
    }

    return false;
}

module.exports = {
    SUNDAY_FUNCTIONS,
    MON_WED_FRI_FUNCTIONS,
    SATURDAY_FUNCTIONS,
    DAILY_FUNCTIONS,
    OTHER_DAYS_FUNCTIONS,
    NOT_SUNDAY_FUNCTIONS,
    getFunctionsForDay,
    shouldRunFunction
};

