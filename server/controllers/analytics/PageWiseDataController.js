/**
 * Page-wise Data Controller
 * 
 * This controller provides separate endpoints for each dashboard page.
 * Data is calculated in the backend and sent to the frontend ready for display.
 * 
 * NOTE: History recording is NOT done here. History is recorded:
 * 1. After first integration completes (in Integration.js)
 * 2. Weekly via dedicated WeeklyHistoryWorker (runs on Sundays)
 */

const { ApiError } = require('../../utils/ApiError.js');
const { summarizeProducts, normalizeAsin } = require('../../shared/productCounts.js');
const { resolveDefaultDataWindow } = require('../../Services/Finance/defaultDataWindow.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const { AnalyseService } = require('../../Services/main/Analyse.js');
const { analyseData } = require('../../Services/Calculations/DashboardCalculation.js');
const CreateTaskService = require('../../Services/Calculations/CreateTasksService.js');
// One reading of a stored A+ status for every endpoint (string values from several
// ingest generations; see Conversion.aplusStateOf).
const { aplusStateOf } = require('../../Services/Calculations/Conversion.js');
const logger = require('../../utils/Logger.js');
const EconomicsMetrics = require('../../models/MCP/EconomicsMetricsModel.js');
const AsinWiseSalesForBigAccounts = require('../../models/MCP/AsinWiseSalesForBigAccountsModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const NumberOfProductReviews = require('../../models/seller-performance/NumberOfProductReviewsModel.js');
const APlusContent = require('../../models/seller-performance/APlusContentModel.js');
const AccountHistory = require('../../models/user-auth/AccountHistory.js');
const User = require('../../models/user-auth/userModel.js');
const { getProductWiseSponsoredAdsData } = require('../../Services/amazon-ads/ProductWiseSponsoredAdsService.js');
const ProfitabilityService = require('../../Services/Calculations/ProfitabilityService.js');
const { summarizeBuyBoxCounts, activeAsinSetOf } = require('../../Services/Calculations/RecoverableAmountUtils.js');
const { enrichProductsWithFbaInventory } = require('../../Services/inventory/AmazonInventoryDisplayMapper.js');

/**
 * Get full dashboard data - calculates all data in backend
 * This is the main endpoint that replaces the old flow of:
 * 1. Frontend calling /getData
 * 2. Frontend calling calculation server
 * 3. Frontend displaying data
 */
const getDashboardData = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const adminId = req.query.adminId || null;

    // Validate required parameters
    if (!userId) {
        logger.error('Missing userId in request');
        return res.status(400).json(
            new ApiError(400, 'User ID is required')
        );
    }
    
    if (!Country || !Region) {
        logger.error('Missing country or region in request', { Country, Region });
        return res.status(400).json(
            new ApiError(400, 'Country and region are required')
        );
    }

    try {
        logger.info(`[PERF] Getting dashboard data for user ${userId}, region ${Region}, country ${Country}`);

        // Step 1: Get raw data from Analyse service
        let analyseResult;
        const analyseStartTime = Date.now();
        try {
            analyseResult = await AnalyseService.Analyse(userId, Country, Region, adminId);
            const analyseEndTime = Date.now();
            logger.info(`[PERF] Analyse service completed in ${analyseEndTime - analyseStartTime}ms, status: ${analyseResult?.status}`);
        } catch (analyseError) {
            logger.error('Error calling AnalyseService.Analyse:', {
                message: analyseError.message,
                stack: analyseError.stack,
                name: analyseError.name
            });
            return res.status(500).json(
                new ApiError(500, `Error fetching analysis data: ${analyseError.message || 'Unknown error'}`)
            );
        }
        
        if (!analyseResult || analyseResult.status !== 200) {
            logger.error('Analyse service returned error', { 
                status: analyseResult?.status, 
                message: analyseResult?.message 
            });
            return res.status(analyseResult?.status || 500).json(
                new ApiError(analyseResult?.status || 500, analyseResult?.message || 'Analysis failed')
            );
        }

        // Validate that analyseResult.message exists
        if (!analyseResult.message) {
            logger.error('Analyse service returned success but message is missing', { analyseResult });
            return res.status(500).json(
                new ApiError(500, 'Analysis data is missing')
            );
        }

        // Step 2: Calculate dashboard data using the calculation service
        let calculatedData;
        const calcStartTime = Date.now();
        try {
            logger.info('[PERF] Starting dashboard calculation...');
            logger.info(`analyseResult.message type: ${typeof analyseResult.message}, keys: ${Object.keys(analyseResult.message || {}).join(', ')}`);
            calculatedData = await analyseData(analyseResult.message, userId);
            const calcEndTime = Date.now();
            logger.info(`[PERF] Dashboard calculation completed in ${calcEndTime - calcStartTime}ms`);
            
            if (!calculatedData || !calculatedData.dashboardData) {
                throw new Error('Calculated data is missing dashboardData property');
            }
        } catch (calcError) {
            logger.error('Error in analyseData calculation:', {
                message: calcError.message,
                stack: calcError.stack,
                name: calcError.name
            });
            return res.status(500).json(
                new ApiError(500, `Error calculating dashboard data: ${calcError.message || 'Unknown error'}`)
            );
        }

        // NOTE: History recording removed from here
        // History is now recorded only:
        // 1. After first integration completes (Integration.js)
        // 2. Weekly via WeeklyHistoryWorker (runs on Sundays)

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Dashboard data total processing time: ${totalTime}ms`);

        // Return calculated dashboard data
        return res.status(200).json(
            new ApiResponse(200, {
                dashboardData: calculatedData.dashboardData
            }, "Dashboard data calculated successfully")
        );

    } catch (error) {
        logger.error("Unexpected error in getDashboardData:", {
            message: error.message,
            stack: error.stack,
            name: error.name
        });
        return res.status(500).json(
            new ApiError(500, `Error getting dashboard data: ${error.message || 'Unknown error'}`)
        );
    }
});

/**
 * Get profitability dashboard data (OPTIMIZED VERSION)
 * 
 * This endpoint uses the optimized ProfitabilityService which:
 * 1. Fetches only 5-8 collections instead of 24+ (3-4x faster)
 * 2. Computes only profitability-related calculations
 * 3. Returns the exact same data structure as before
 */
const getProfitabilityData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability data (OPTIMIZED) for user ${userId}`);

        // OPTIMIZED: Fetch only profitability-required data (5 queries instead of 24+)
        const rawData = await ProfitabilityService.fetchProfitabilityData(userId, Country, Region);
        
        const fetchTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability raw data fetched in ${fetchTime}ms`);

        // OPTIMIZED: Calculate only profitability-related data
        const profitabilityData = await ProfitabilityService.calculateProfitabilityDashboard(rawData);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability data TOTAL time: ${totalTime}ms (optimized)`);

        return res.status(200).json(
            new ApiResponse(200, profitabilityData, "Profitability data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilityData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability data: ${error.message}`)
        );
    }
});

/**
 * Get profitability summary data (PHASE 1 - FAST)
 * Returns only metrics and chart data for instant rendering
 * The heavy product table data can be loaded separately
 */
const getProfitabilitySummary = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability summary for user ${userId}`);

        const summaryData = await ProfitabilityService.getProfitabilitySummary(userId, Country, Region);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability summary TOTAL time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, summaryData, "Profitability summary retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilitySummary:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability summary: ${error.message}`)
        );
    }
});

/**
 * ============================================================================
 * PHASED PROFITABILITY ENDPOINTS (for parallel loading)
 * ============================================================================
 * These endpoints load data in parallel for faster page rendering.
 * Each endpoint can be called independently and cached separately.
 */

/**
 * PHASE 1: Get profitability metrics (KPI boxes)
 * Returns: Total Sales, Total PPC Sales, Total Ad Spend, ACOS%, Amazon Fees, Gross Profit
 * Expected time: ~50-100ms
 */
const getProfitabilityMetrics = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability metrics (PHASE 1) for user ${userId}`);

        const metricsData = await ProfitabilityService.getProfitabilityMetrics(userId, Country, Region);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability metrics TOTAL time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, metricsData, "Profitability metrics retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilityMetrics:", error?.message || error, error?.stack);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability metrics: ${error?.message || 'Unknown error'}`)
        );
    }
});

/**
 * PHASE 2: Get profitability chart data
 * Returns: Datewise gross profit and total sales for chart
 * Expected time: ~50-100ms
 */
const getProfitabilityChart = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability chart (PHASE 2) for user ${userId}`);

        const chartData = await ProfitabilityService.getProfitabilityChart(userId, Country, Region);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability chart TOTAL time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, chartData, "Profitability chart retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilityChart:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability chart: ${error.message}`)
        );
    }
});

/**
 * PHASE 3: Get profitability table data (PAGINATED)
 * Returns: Paginated ASIN-wise profitability data
 * Expected time: ~100-300ms
 * 
 * Query params:
 * - page: Page number (1-indexed, default: 1)
 * - limit: Items per page (default: 10)
 */
const getProfitabilityTable = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability table (PHASE 3) for user ${userId}, page ${page}, limit ${limit}`);

        const tableData = await ProfitabilityService.getProfitabilityTable(userId, Country, Region, page, limit);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability table TOTAL time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, tableData, "Profitability table retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilityTable:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability table: ${error.message}`)
        );
    }
});

/**
 * Get profitability issues (detailed issues with recommendations)
 * Returns: Paginated list of products with profitability issues
 * Uses SAME logic as DashboardCalculation.calculateProfitabilityErrors
 * 
 * Query params:
 * - page: Page number (1-indexed, default: 1)
 * - limit: Items per page (default: 10)
 */
const getProfitabilityIssues = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const startDate = req.query.startDate || null;
    const endDate = req.query.endDate || null;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability issues for user ${userId}, page ${page}, limit ${limit}, range ${startDate}..${endDate}`);

        const ProfitabilityIssuesService = require('../../Services/Calculations/ProfitabilityIssuesService.js');
        const issuesData = await ProfitabilityIssuesService.getProfitabilityIssues(userId, Country, Region, page, limit, startDate, endDate);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability issues TOTAL time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, issuesData, "Profitability issues retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilityIssues:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability issues: ${error.message}`)
        );
    }
});

/**
 * Get profitability issues summary (counts only, no pagination)
 * Fast endpoint for overview
 */
const getProfitabilityIssuesSummary = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const startDate = req.query.startDate || null;
    const endDate = req.query.endDate || null;

    try {
        const startTime = Date.now();
        logger.info(`[PERF] Getting profitability issues summary for user ${userId}, range ${startDate}..${endDate}`);

        const ProfitabilityIssuesService = require('../../Services/Calculations/ProfitabilityIssuesService.js');
        const summaryData = await ProfitabilityIssuesService.getProfitabilityIssuesSummary(userId, Country, Region, startDate, endDate);
        
        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Profitability issues summary TOTAL time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, summaryData, "Profitability issues summary retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProfitabilityIssuesSummary:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting profitability issues summary: ${error.message}`)
        );
    }
});

/**
 * Get PPC/Sponsored Ads dashboard data
 */
const getPPCData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        logger.info(`Getting PPC data for user ${userId}`);

        // Get raw data
        const analyseResult = await AnalyseService.Analyse(userId, Country, Region);
        
        if (analyseResult.status !== 200) {
            return res.status(analyseResult.status).json(
                new ApiError(analyseResult.status, analyseResult.message)
            );
        }

        // Calculate full dashboard data
        const calculatedData = await analyseData(analyseResult.message, userId);
        const dashboardData = calculatedData.dashboardData;

        // Extract PPC-specific data - all data needed by PPCDashboard.jsx
        const ppcData = {
            // Core PPC metrics
            sponsoredAdsMetrics: dashboardData.sponsoredAdsMetrics || {},
            negativeKeywordsMetrics: dashboardData.negativeKeywordsMetrics || [],
            ProductWiseSponsoredAds: dashboardData.ProductWiseSponsoredAds || [],
            ProductWiseSponsoredAdsGraphData: dashboardData.ProductWiseSponsoredAdsGraphData || [],
            totalSponsoredAdsErrors: dashboardData.totalSponsoredAdsErrors || 0,
            sponsoredAdsErrorDetails: dashboardData.sponsoredAdsErrorDetails || [],
            
            // Cost and sales data
            dateWiseTotalCosts: dashboardData.dateWiseTotalCosts || [],
            campaignWiseTotalSalesAndCost: dashboardData.campaignWiseTotalSalesAndCost || [],
            
            // Keywords and search terms
            keywords: dashboardData.keywords || [],
            searchTerms: dashboardData.searchTerms || [],
            adsKeywordsPerformanceData: dashboardData.adsKeywordsPerformanceData || [],
            negetiveKeywords: dashboardData.negetiveKeywords || [],
            
            // Campaign and ad group data
            campaignData: dashboardData.campaignData || [],
            AdsGroupData: dashboardData.AdsGroupData || [],
            
            // PPCUnitsSold data
            PPCUnitsSold: dashboardData.PPCUnitsSold || { totalUnits: 0, dateWiseUnits: [] },
            
            // Sales data for TACOS calculation
            TotalSales: dashboardData.TotalSales || [],
            TotalWeeklySale: dashboardData.TotalWeeklySale || 0,
            accountFinance: dashboardData.accountFinance || {},
            
            // Date range
            calendarMode: dashboardData.calendarMode || 'default',
            Country: dashboardData.Country,
            startDate: dashboardData.startDate,
            endDate: dashboardData.endDate
        };

        return res.status(200).json(
            new ApiResponse(200, ppcData, "PPC data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getPPCData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting PPC data: ${error.message}`)
        );
    }
});

/**
 * Get Issues page data
 * 
 * OPTIMIZED: Uses pre-computed data from MongoDB when available.
 * Falls back to full calculation only when data is stale/missing.
 */
const getIssuesData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const forceRefresh = req.query.forceRefresh === 'true';

    try {
        logger.info(`Getting issues data for user ${userId}`, { forceRefresh });

        // Use optimized service that reads from MongoDB when possible
        const IssuesDataService = require('../../Services/Calculations/IssuesDataService.js');
        const result = await IssuesDataService.getIssuesData(userId, Country, Region, forceRefresh);
        
        if (!result.success) {
            logger.error("Failed to get issues data from service:", result.error);
            
            // Fallback to direct calculation if service fails completely
            logger.info("Falling back to direct calculation for issues data");
            const analyseResult = await AnalyseService.Analyse(userId, Country, Region);
            
            if (analyseResult.status !== 200) {
                return res.status(analyseResult.status).json(
                    new ApiError(analyseResult.status, analyseResult.message)
                );
            }

            const calculatedData = await analyseData(analyseResult.message, userId);
            const dashboardData = calculatedData.dashboardData;

            const issuesData = {
                productWiseError: dashboardData.productWiseError || [],
                rankingProductWiseErrors: dashboardData.rankingProductWiseErrors || [],
                conversionProductWiseErrors: dashboardData.conversionProductWiseErrors || [],
                inventoryProductWiseErrors: dashboardData.inventoryProductWiseErrors || [],
                totalErrorInAccount: dashboardData.totalErrorInAccount || 0,
                totalErrorInConversion: dashboardData.totalErrorInConversion || 0,
                TotalRankingerrors: dashboardData.TotalRankingerrors || 0,
                totalInventoryErrors: dashboardData.totalInventoryErrors || 0,
                totalProfitabilityErrors: dashboardData.totalProfitabilityErrors || 0,
                totalSponsoredAdsErrors: dashboardData.totalSponsoredAdsErrors || 0,
                profitabilityErrorDetails: dashboardData.profitabilityErrorDetails || [],
                sponsoredAdsErrorDetails: dashboardData.sponsoredAdsErrorDetails || [],
                AccountErrors: dashboardData.AccountErrors || {},
                accountHealthPercentage: dashboardData.accountHealthPercentage || { Percentage: 0, status: 'Unknown' },
                buyBoxData: dashboardData.buyBoxData || { asinBuyBoxData: [] },
                first: dashboardData.first,
                second: dashboardData.second,
                third: dashboardData.third,
                fourth: dashboardData.fourth,
                TotalProduct: dashboardData.TotalProduct || [],
                ActiveProducts: dashboardData.ActiveProducts || [],
                Country: dashboardData.Country
            };

            return res.status(200).json(
                new ApiResponse(200, issuesData, "Issues data retrieved successfully (fallback)")
            );
        }

        logger.info(`Issues data retrieved successfully`, {
            source: result.source,
            duration: result.duration,
            productCount: result.data?.productWiseError?.length || 0
        });

        return res.status(200).json(
            new ApiResponse(200, result.data, `Issues data retrieved successfully (${result.source})`)
        );

    } catch (error) {
        logger.error("Error in getIssuesData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting issues data: ${error.message}`)
        );
    }
});

/**
 * Get Issues by Product data
 * Enhanced with product performance metrics, recommendations, and optional WoW/MoM comparison
 * 
 * Query params:
 * - comparison: 'wow' | 'mom' | 'none' (default: 'none') - comparison type for performance deltas
 */
const getIssuesByProductData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    // Optional comparison type from query params (wow, mom, none)
    const comparisonType = req.query.comparison || 'none';

    try {
        logger.info(`Getting issues by product data for user ${userId}, comparison: ${comparisonType}`);

        // Get raw data
        const analyseResult = await AnalyseService.Analyse(userId, Country, Region);
        
        if (analyseResult.status !== 200) {
            return res.status(analyseResult.status).json(
                new ApiError(analyseResult.status, analyseResult.message)
            );
        }

        // Calculate full dashboard data
        const calculatedData = await analyseData(analyseResult.message, userId);
        const dashboardData = calculatedData.dashboardData;
        
        // Get raw data for performance metrics
        const rawData = analyseResult.message;

        // Import performance and recommendation services
        const { aggregateProductPerformance, enrichProductsWithPerformance } = require('../../Services/Calculations/ProductPerformanceService.js');
        const ProfitabilityService = require('../../Services/Calculations/ProfitabilityService.js');
        const { buildErrorMaps, generateAllRecommendations, enrichProductsWithRecommendations } = require('../../Services/Calculations/RecommendationService.js');
        const { fetchAndEnrichWithComparison, COMPARISON_TYPES } = require('../../Services/Calculations/ProductPerformanceComparisonService.js');
        
        // Aggregate performance metrics per ASIN (sales/units same source as profitability table)
        const productList = dashboardData.productWiseError || [];
        // Shared per-ASIN rule: a stale EconomicsMetrics map is dropped and live
        // DailySkuFinance takes over, so these figures match the dashboard.
        const { resolveAsinFinance } = require('../../Services/Finance/AsinFinanceWindowService.js');
        const { asinPpcSales: economicsAsinSalesOverride } = await resolveAsinFinance({
            economicsMetrics: rawData.EconomicsMetrics,
            userId,
            country: Country,
            region: Region
        });
        const performanceMap = aggregateProductPerformance({
            productList,
            buyBoxData: rawData.BuyBoxData,
            productWiseSponsoredAds: rawData.ProductWiseSponsoredAds,
            economicsMetrics: rawData.EconomicsMetrics,
            economicsAsinSalesOverride
        });
        
        // Enrich products with performance
        let enrichedProducts = enrichProductsWithPerformance(productList, performanceMap);
        
        // Optionally enrich with comparison data (WoW/MoM) - MUST be done BEFORE recommendations
        // so that recommendations can consider sales/traffic trends
        let comparisonMeta = null;
        if (comparisonType && comparisonType !== 'none') {
            logger.info('[PageWiseDataController] Calling fetchAndEnrichWithComparison', {
                userId,
                region: Region,
                country: Country,
                comparisonType,
                hasBuyBoxData: !!rawData.BuyBoxData,
                buyBoxDateRange: rawData.BuyBoxData?.dateRange,
                hasEconomicsData: !!rawData.EconomicsMetrics,
                economicsDateRange: rawData.EconomicsMetrics?.dateRange,
                productsCount: enrichedProducts?.length
            });
            
            const comparisonResult = await fetchAndEnrichWithComparison({
                userId,
                region: Region,
                country: Country,
                comparisonType,
                currentBuyBoxData: rawData.BuyBoxData,
                currentEconomicsData: rawData.EconomicsMetrics,
                products: enrichedProducts
            });
            enrichedProducts = comparisonResult.products;
            comparisonMeta = comparisonResult.comparisonMeta;
            
            logger.info('[PageWiseDataController] Comparison enrichment complete', {
                comparisonMeta,
                productsWithComparison: enrichedProducts.filter(p => p.comparison?.hasComparison).length,
                sampleComparison: enrichedProducts[0]?.comparison
            });
        }
        
        // Build error maps for recommendations (including inventory errors)
        const errorMaps = buildErrorMaps(
            dashboardData.conversionProductWiseErrors || [],
            dashboardData.rankingProductWiseErrors || [],
            dashboardData.inventoryProductWiseErrors || []
        );
        
        // Generate recommendations (now with comparison data available for trend-based recommendations)
        const recommendationsMap = generateAllRecommendations(enrichedProducts, errorMaps);
        
        // Enrich products with recommendations
        enrichedProducts = enrichProductsWithRecommendations(enrichedProducts, recommendationsMap);

        // Extract issues by product specific data (with enriched product data)
        const issuesByProductData = {
            productWiseError: enrichedProducts,
            rankingProductWiseErrors: dashboardData.rankingProductWiseErrors || [],
            conversionProductWiseErrors: dashboardData.conversionProductWiseErrors || [],
            inventoryProductWiseErrors: dashboardData.inventoryProductWiseErrors || [],
            TotalProduct: dashboardData.TotalProduct || [],
            ActiveProducts: dashboardData.ActiveProducts || [],
            InventoryAnalysis: dashboardData.InventoryAnalysis || {},
            Country: dashboardData.Country,
            // Include profitability data for Product Details page (grossProfit per ASIN)
            profitibilityData: dashboardData.profitibilityData || [],
            // Include BuyBox summary for reference. Counted over ACTIVE ASINs by the
            // same rule as the dashboard (summarizeBuyBoxCounts), so "without Buy
            // Box" here equals the No Buy Box task count rather than the effective
            // doc's all-ASIN figure.
            buyBoxSummary: rawData.BuyBoxData ? {
                ...summarizeBuyBoxCounts(rawData.BuyBoxData, activeAsinSetOf(rawData.TotalProducts)),
                dateRange: rawData.BuyBoxData.dateRange
            } : null,
            // Comparison metadata (if comparison was requested)
            comparisonMeta: comparisonMeta
        };

        return res.status(200).json(
            new ApiResponse(200, issuesByProductData, "Issues by product data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getIssuesByProductData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting issues by product data: ${error.message}`)
        );
    }
});

/**
 * Get Keyword Analysis data
 */
const getKeywordAnalysisData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        logger.info(`Getting keyword analysis data for user ${userId}`);

        // Get raw data
        const analyseResult = await AnalyseService.Analyse(userId, Country, Region);
        
        if (analyseResult.status !== 200) {
            return res.status(analyseResult.status).json(
                new ApiError(analyseResult.status, analyseResult.message)
            );
        }

        // Calculate full dashboard data
        const calculatedData = await analyseData(analyseResult.message, userId);
        const dashboardData = calculatedData.dashboardData;

        // Extract keyword analysis specific data - all data needed by KeywordAnalysisDashboard.jsx
        const keywordData = {
            // Keywords and search terms
            keywords: dashboardData.keywords || [],
            searchTerms: dashboardData.searchTerms || [],
            negativeKeywordsMetrics: dashboardData.negativeKeywordsMetrics || [],
            negetiveKeywords: dashboardData.negetiveKeywords || [],
            adsKeywordsPerformanceData: dashboardData.adsKeywordsPerformanceData || [],
            keywordTrackingData: dashboardData.keywordTrackingData || {},
            
            // Campaign and ad group data
            campaignData: dashboardData.campaignData || [],
            AdsGroupData: dashboardData.AdsGroupData || [],
            
            // Product data for ASIN/SKU lookups
            TotalProduct: dashboardData.TotalProduct || [],
            productWiseError: dashboardData.productWiseError || [],
            
            Country: dashboardData.Country
        };

        return res.status(200).json(
            new ApiResponse(200, keywordData, "Keyword analysis data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getKeywordAnalysisData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting keyword analysis data: ${error.message}`)
        );
    }
});

/**
 * Get Reimbursement data
 */
const getReimbursementData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        logger.info(`Getting reimbursement data for user ${userId}`);

        // Get raw data
        const analyseResult = await AnalyseService.Analyse(userId, Country, Region);
        
        if (analyseResult.status !== 200) {
            return res.status(analyseResult.status).json(
                new ApiError(analyseResult.status, analyseResult.message)
            );
        }

        // Calculate full dashboard data
        const calculatedData = await analyseData(analyseResult.message, userId);
        const dashboardData = calculatedData.dashboardData;

        // Extract reimbursement specific data
        const reimbursementData = {
            reimbustment: dashboardData.reimbustment || { totalReimbursement: 0 },
            TotalProduct: dashboardData.TotalProduct || [],
            ActiveProducts: dashboardData.ActiveProducts || [],
            accountFinance: dashboardData.accountFinance || {},
            Country: dashboardData.Country,
            startDate: dashboardData.startDate,
            endDate: dashboardData.endDate
        };

        return res.status(200).json(
            new ApiResponse(200, reimbursementData, "Reimbursement data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getReimbursementData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting reimbursement data: ${error.message}`)
        );
    }
});

/**
 * The money figures over a marketplace's OPEN tasks, for the Tasks page headline.
 * The same per-product rollup the Dashboard's Potential Profit Impact reads, so the
 * two pages cannot disagree. Null when it cannot be built (the page then falls back
 * to its own sum of recurring-profit tasks).
 *
 * Read through the Top Products resolver: the saved copy when it is current, a live build
 * for a small account, and for a large account the saved copy while a background rebuild
 * refreshes it. Rebuilding it live here took 12-24 s on big accounts, on every Tasks page
 * load and on every tick.
 */
async function buildTaskFinancialSummary(userId, country, region) {
    try {
        const { getTopProductsForMarketplace } = require('../../Services/Calculations/TopProductsResolver.js');
        const { data } = await getTopProductsForMarketplace(userId, country, region);
        // Nothing saved yet on a large account (being prepared), or the build failed.
        if (!data || data.preparing || data.headlineStale) return null;
        return {
            // Recurring monthly profit, de-duplicated per product: a product's loss
            // already includes its ad spend, and a campaign's high-ACoS excess already
            // includes its zero-sales keywords, so neither is added twice.
            potentialProfitImpact: data.potentialProfitImpact || 0,
            // Revenue the account is not making (out of stock, suppressed, lost Buy Box). Not profit.
            lostSalesAtRisk: data.lostSalesAtRisk || 0,
            // Amounts Amazon owes back once (claims). Not monthly.
            oneTimeRecoverable: data.oneTimeRecoverable || 0,
            capitalTiedUp: data.capitalTiedUp || 0,
            unattributedAmount: data.unattributedAmount || 0,
            // A large account's figure from before the latest change; a fresh one is being built.
            pendingRefresh: !!data.awaitingRefresh,
        };
    } catch (summaryError) {
        logger.warn('Could not build task financial summary', {
            userId,
            country,
            region,
            error: summaryError.message,
        });
        return null;
    }
}

/**
 * Amazon's own verdict on the account (newest V2 Seller Performance report), so the
 * Tasks page only says "account at risk" when Amazon does. Kulture Games is Healthy
 * on Amazon but read "account at risk" over a product safety issue. Null when there
 * is no report or it cannot be read; the page then keeps its cautious wording.
 */
async function readAmazonAccountHealth(userId, country, region) {
    try {
        const V2Report = require('../../models/seller-performance/V2_Seller_Performance_ReportModel.js');
        const { calculateAccountHealthPercentage } = require('../../Services/Calculations/AccountHealth.js');
        const filter = { User: userId };
        if (country) filter.country = country;
        if (region) filter.region = region;
        const doc = await V2Report.findOne(filter)
            .sort({ createdAt: -1 })
            .select('ahrScore accountStatuses createdAt')
            .lean();
        if (!doc) return null;
        return {
            status: calculateAccountHealthPercentage(doc).status,
            ahrScore: doc.ahrScore ?? null,
            accountStatus: doc.accountStatuses || null,
            reportedAt: doc.createdAt || null,
        };
    } catch (healthError) {
        logger.warn('Could not read Amazon account health for tasks', { userId, country, region, error: healthError.message });
        return null;
    }
}

/**
 * Get Tasks data
 */
const getTasksData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    // Marketplace the seller is currently viewing (set by getLocation). Without
    // it the page returned every marketplace's tasks in one list.
    const country = req.country;
    const region = req.region;

    try {
        logger.info(`Getting tasks data for user ${userId} [${country}-${region}]`);

        // The list, the headline and Amazon's health verdict are independent: read them
        // together (the headline used to wait for the list, adding 12-24 s on big accounts).
        const [tasksDocument, financialSummary, accountHealth] = await Promise.all([
            CreateTaskService.getUserTasks(userId, { country, region }),
            buildTaskFinancialSummary(userId, country, region),
            readAmazonAccountHealth(userId, country, region),
        ]);

        if (!tasksDocument) {
            return res.status(200).json(
                new ApiResponse(200, { tasks: [], groups: [], financialSummary: null, taskRenewalDate: null }, "No tasks found")
            );
        }

        return res.status(200).json(
            new ApiResponse(200, {
                tasks: tasksDocument.tasks || [],
                // Issue-type groups, so a task row can show its standing within the
                // same figure the Dashboard's "Top things to fix" reports.
                groups: tasksDocument.groups || [],
                financialSummary,
                // Dictionary for the tasks' errorIdx / solutionIdx. Must travel with
                // them — without it the client has indices and nothing to resolve.
                texts: tasksDocument.texts || [],
                taskRenewalDate: tasksDocument.taskRenewalDate,
                lastReconciledAt: tasksDocument.lastReconciledAt || null,
                accountHealth
            }, "Tasks data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getTasksData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting tasks data: ${error.message}`)
        );
    }
});

/**
 * GET /api/pagewise/tasks/overview
 * The Tasks page without its full list: counts, issue-type groups, headline totals, the High
 * impact and Quick wins rows and the size of "Everything else", for the page's filters
 * (status, category, type, asin, q, highlight=fees). TaskPageService.
 */
const getTasksOverview = asyncHandler(async (req, res) => {
    const { userId, country, region } = req;
    if (!userId || !country || !region) {
        return res.status(400).json(new ApiError(400, 'User ID, country, and region are required'));
    }
    try {
        const TaskPageService = require('../../Services/Calculations/TaskPageService.js');
        const Task = require('../../models/MCP/TaskModel.js');
        const [overview, financialSummary, accountHealth, meta] = await Promise.all([
            TaskPageService.getOverview(userId, country, region, req.query),
            buildTaskFinancialSummary(userId, country, region),
            readAmazonAccountHealth(userId, country, region),
            Task.findOne({ userId, country, region }).select('taskRenewalDate lastReconciledAt').lean().catch(() => null),
        ]);
        return res.status(200).json(new ApiResponse(200, {
            ...overview,
            financialSummary,
            accountHealth,
            taskRenewalDate: meta?.taskRenewalDate || null,
            lastReconciledAt: meta?.lastReconciledAt || null,
        }, 'Tasks overview'));
    } catch (error) {
        logger.error('Error in getTasksOverview:', { message: error.message });
        return res.status(500).json(new ApiError(500, `Error getting tasks overview: ${error.message}`));
    }
});

/**
 * GET /api/pagewise/tasks/list
 * One page of tasks in the Tasks page's order, for the same filters as the overview, plus
 * offset, limit (max 200) and exclude (the highlighted rows already shown).
 */
const getTasksList = asyncHandler(async (req, res) => {
    const { userId, country, region } = req;
    if (!userId || !country || !region) {
        return res.status(400).json(new ApiError(400, 'User ID, country, and region are required'));
    }
    try {
        const TaskPageService = require('../../Services/Calculations/TaskPageService.js');
        const page = await TaskPageService.getList(userId, country, region, req.query);
        return res.status(200).json(new ApiResponse(200, page, 'Tasks page'));
    } catch (error) {
        logger.error('Error in getTasksList:', { message: error.message });
        return res.status(500).json(new ApiError(500, `Error getting tasks: ${error.message}`));
    }
});

/**
 * GET /api/pagewise/tasks/export.csv
 * The filtered tasks as CSV, streamed (the page used to build it from the full list).
 */
const exportTasksCsv = asyncHandler(async (req, res) => {
    const { userId, country, region } = req;
    if (!userId || !country || !region) {
        return res.status(400).json(new ApiError(400, 'User ID, country, and region are required'));
    }
    const TaskPageService = require('../../Services/Calculations/TaskPageService.js');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tasks-${country}-${new Date().toISOString().slice(0, 10)}.csv"`);
    try {
        await TaskPageService.writeCsv(userId, country, region, req.query, res);
        res.end();
    } catch (error) {
        logger.error('Error in exportTasksCsv:', { message: error.message });
        if (!res.headersSent) return res.status(500).json(new ApiError(500, 'Error exporting tasks'));
        res.destroy(error);
    }
});

/**
 * GET /api/pagewise/tasks/counts
 * Open tasks for the sidebar badges: the total and per category (e.g. 'account'). Open means the
 * same as on the Tasks page: not done by the seller and not resolved by the system
 * (TaskItem.OPEN_STATUSES). One indexed count query instead of the full task list, which every
 * page used to download for two numbers (12-33 s and 14-26 MB on big accounts).
 */
const getTaskCounts = asyncHandler(async (req, res) => {
    const { userId, country, region } = req;
    if (!userId || !country || !region) {
        return res.status(400).json(new ApiError(400, 'User ID, country, and region are required'));
    }
    try {
        const mongoose = require('mongoose');
        const TaskItem = require('../../models/MCP/TaskItemModel.js');
        const userObjectId = mongoose.Types.ObjectId.isValid(String(userId)) ? new mongoose.Types.ObjectId(String(userId)) : userId;
        const rows = await TaskItem.aggregate([
            { $match: { userId: userObjectId, country, region, status: { $in: TaskItem.OPEN_STATUSES } } },
            { $group: { _id: '$errorCategory', count: { $sum: 1 } } },
        ]);
        const byCategory = {};
        let open = 0;
        for (const row of rows) {
            byCategory[row._id || 'other'] = (byCategory[row._id || 'other'] || 0) + row.count;
            open += row.count;
        }
        return res.status(200).json(new ApiResponse(200, { open, byCategory }, 'Task counts retrieved'));
    } catch (error) {
        logger.error('Error in getTaskCounts:', { message: error.message });
        return res.status(500).json(new ApiError(500, `Error getting task counts: ${error.message}`));
    }
});

/**
 * Update task status
 */
/**
 * POST /api/pagewise/tasks/approve-actions
 * Body: { taskIds: string[] } — the changes the seller approved on the Tasks page.
 * Each change is re-derived from the stored task, never taken from the body.
 */
const approveTaskActions = asyncHandler(async (req, res) => {
    const { taskIds, content } = req.body || {};
    if (!Array.isArray(taskIds) || taskIds.length === 0) {
        return res.status(400).json(new ApiError(400, 'taskIds is required'));
    }
    const TaskActionService = require('../../Services/Calculations/TaskActionService.js');
    if (taskIds.length > TaskActionService.MAX_ACTIONS_PER_REQUEST) {
        return res.status(400).json(new ApiError(400, `At most ${TaskActionService.MAX_ACTIONS_PER_REQUEST} changes at a time`));
    }
    if (TaskActionService.actionsDisabled()) {
        return res.status(503).json(new ApiError(503, 'Changes on Amazon are switched off right now'));
    }
    const results = await TaskActionService.approveTaskActions({
        userId: req.userId,
        country: req.country,
        region: req.region,
        taskIds,
        // Text the seller approved for listing fixes, keyed by taskId; ignored for every other change.
        content: content && typeof content === 'object' ? content : {},
        approvedBy: { userId: req.userId, memberId: req.memberId, adminId: req.adminId, superAdminId: req.superAdminId, esfUserId: req.esfUserId }
    });
    return res.status(200).json(new ApiResponse(200, { results }, 'Approved changes processed'));
});

/**
 * POST /api/pagewise/tasks/listing-changes/confirm
 * Body: { taskId } — the seller says a "detail page changed" task's changes were
 * theirs: those changes are never reported again, and the task is done.
 */
const confirmListingChanges = asyncHandler(async (req, res) => {
    const { taskId } = req.body || {};
    if (!taskId) return res.status(400).json(new ApiError(400, 'taskId is required'));
    const TaskItem = require('../../models/MCP/TaskItemModel.js');
    const ListingChangeEvent = require('../../models/products/ListingChangeEventModel.js');
    const task = await TaskItem.findOne({ userId: req.userId, country: req.country, region: req.region, taskId, errorType: 'detail_page_changed' }).lean();
    if (!task) return res.status(404).json(new ApiError(404, 'Task not found'));
    const ids = (task.renderData?.eventIds || []).filter(Boolean);
    const updated = ids.length
        ? await ListingChangeEvent.updateMany({ _id: { $in: ids }, User: req.userId, country: req.country, region: req.region }, { $set: { sellerConfirmed: true } })
        : { modifiedCount: 0 };
    await TaskItem.updateOne({ _id: task._id }, { $set: { status: 'completed', completedAt: new Date(), stillDetected: false } });
    require('../../Services/Calculations/TaskViewsFreshness.js').noteTaskViewsChanged(req.userId, req.country, req.region);
    return res.status(200).json(new ApiResponse(200, { confirmed: updated.modifiedCount || 0 }, 'Marked as your change'));
});

/**
 * GET / PUT /api/pagewise/inventory/lead-time  Body (PUT): { days: 1-365 | null }
 * The seller's replenishment lead time for this marketplace; null returns to the
 * 45-day default. Used from the next data refresh.
 */
const getLeadTime = asyncHandler(async (req, res) => {
    const Seller = require('../../models/user-auth/sellerCentralModel.js');
    const { REPLENISH_DEFAULT_LEAD_TIME_DAYS } = require('../../Services/Calculations/Inventory_.js');
    const seller = await Seller.findOne({ User: req.userId }).select('sellerAccount.country sellerAccount.region sellerAccount.replenishLeadTimeDays').lean();
    const account = (seller?.sellerAccount || []).find(a => a.country === req.country && a.region === req.region);
    const days = Number(account?.replenishLeadTimeDays) > 0 ? Number(account.replenishLeadTimeDays) : null;
    return res.status(200).json(new ApiResponse(200, { days, defaultDays: REPLENISH_DEFAULT_LEAD_TIME_DAYS }, 'Lead time'));
});

const setLeadTime = asyncHandler(async (req, res) => {
    const raw = req.body?.days;
    const days = raw === null || raw === '' ? null : Number(raw);
    if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 365)) {
        return res.status(400).json(new ApiError(400, 'Lead time must be a whole number of days from 1 to 365'));
    }
    const Seller = require('../../models/user-auth/sellerCentralModel.js');
    const update = days === null
        ? { $unset: { 'sellerAccount.$[acct].replenishLeadTimeDays': '' } }
        : { $set: { 'sellerAccount.$[acct].replenishLeadTimeDays': days } };
    const result = await Seller.updateOne({ User: req.userId }, update, { arrayFilters: [{ 'acct.country': req.country, 'acct.region': req.region }] });
    if (!result.matchedCount) return res.status(404).json(new ApiError(404, 'Seller account not found'));
    return res.status(200).json(new ApiResponse(200, { days }, 'Lead time saved; it applies from the next data refresh'));
});

/**
 * GET /api/pagewise/dashboard/fees-at-risk
 * tasks-logics.xlsx "Fees at Risk" tile, partly: the fees we have data for, from the
 * newest FBA inventory planning report. Aged inventory surcharge: Amazon's own
 * estimate (estimated-ais-*), summed. Low-inventory-level fee: products Amazon says
 * it charges this week and that are not exempt (the report gives no per-unit amount).
 * Storage utilization: last month's ratio and surcharge from the weekly signals.
 * Returns processing fees are not included (no threshold data).
 */
const getFeesAtRisk = asyncHandler(async (req, res) => {
    const Planning = require('../../models/inventory/GET_FBA_INVENTORY_PLANNING_DATA_Model.js');
    const { feesAtRiskFromPlanning } = require('../../Services/Calculations/FeesAtRisk.js');
    const doc = await Planning.findOne({ User: req.userId, country: req.country, region: req.region })
        .sort({ createdAt: -1 }).select('createdAt data.asin data.estimated_ais_total data.low_inventory_level_fee_applied data.low_inventory_level_fee_exempt').lean();
    const signals = await require('../../models/products/WeeklySignalsModel.js')
        .findOne({ User: req.userId, country: req.country, region: req.region, storageUtilization: { $ne: null }, createdAt: { $gte: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) } })
        .sort({ createdAt: -1 }).select('storageUtilization').lean().catch(() => null);
    return res.status(200).json(new ApiResponse(200, feesAtRiskFromPlanning(doc, new Date(), signals?.storageUtilization), 'Fees at risk'));
});

const updateTaskStatus = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const { taskId, status } = req.body;

    if (!taskId || !status) {
        return res.status(400).json(
            new ApiError(400, "taskId and status are required")
        );
    }

    try {
        logger.info(`Updating task ${taskId} status to ${status} for user ${userId}`);

        const updatedDocument = await CreateTaskService.updateTaskStatus(userId, taskId, status);
        const taskCountry = updatedDocument?.country || req.country;
        const taskRegion = updatedDocument?.region || req.region;

        // The headline changes with every tick: send it back for the task's own
        // marketplace, so the page never shows a total for the previous open set.
        // Stamp the saved copies as changed first (updateTaskStatus does it in the
        // background), so a small account's headline is rebuilt with this tick in it; a
        // large account gets its saved figure while a background rebuild catches up.
        await require('../../Services/Calculations/TaskViewsFreshness.js').markTaskViewsChanged(userId, taskCountry, taskRegion);
        const financialSummary = await buildTaskFinancialSummary(userId, taskCountry, taskRegion);

        return res.status(200).json(
            new ApiResponse(200, {
                tasks: updatedDocument.tasks,
                taskRenewalDate: updatedDocument.taskRenewalDate,
                financialSummary
            }, "Task status updated successfully")
        );

    } catch (error) {
        logger.error("Error in updateTaskStatus:", error);
        return res.status(500).json(
            new ApiError(500, `Error updating task status: ${error.message}`)
        );
    }
});

/**
 * Get inventory data
 */
const getInventoryData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        logger.info(`Getting inventory data for user ${userId}`);

        // Get raw data
        const analyseResult = await AnalyseService.Analyse(userId, Country, Region);
        
        if (analyseResult.status !== 200) {
            return res.status(analyseResult.status).json(
                new ApiError(analyseResult.status, analyseResult.message)
            );
        }

        // Calculate full dashboard data
        const calculatedData = await analyseData(analyseResult.message, userId);
        const dashboardData = calculatedData.dashboardData;

        // Extract inventory specific data
        const inventoryData = {
            InventoryAnalysis: dashboardData.InventoryAnalysis || {},
            inventoryProductWiseErrors: dashboardData.inventoryProductWiseErrors || [],
            totalInventoryErrors: dashboardData.totalInventoryErrors || 0,
            TotalProduct: dashboardData.TotalProduct || [],
            ActiveProducts: dashboardData.ActiveProducts || [],
            Country: dashboardData.Country
        };

        return res.status(200).json(
            new ApiResponse(200, inventoryData, "Inventory data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getInventoryData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting inventory data: ${error.message}`)
        );
    }
});

/**
 * Get ASIN-wise sales data for profitability table
 * This is a separate endpoint to handle big accounts where asinWiseSales is stored separately
 * to avoid memory issues with the main dashboard endpoint.
 * 
 * For normal accounts: Returns asinWiseSales from EconomicsMetrics
 * For big accounts (isBig=true): Returns asinWiseSales from AsinWiseSalesForBigAccounts collection
 * Stale (> ECONOMICS_MAX_AGE_DAYS), missing or empty EconomicsMetrics: live
 * DailySkuFinance via resolveAsinFinance, as aggregated rows (`source: 'dailySkuFinance'`).
 */
const getAsinWiseSalesData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const region = req.region;
    const country = req.country;

    try {
        logger.info(`Getting ASIN-wise sales data for user ${userId}`, { country, region });

        // Get the latest EconomicsMetrics document
        const economicsMetrics = await EconomicsMetrics.findOne({
            User: userId,
            country: country,
            region: region
        }).sort({ createdAt: -1 }).lean();

        // EconomicsMetrics stopped being written in April 2026 but this query still
        // returns its last doc, so Product Details and the Profitability table were
        // showing ~6-month-old per-ASIN sales as current. Resolve with the shared
        // rule first: only a FRESH doc is read below exactly as before; a stale or
        // missing doc is served from live DailySkuFinance (30 days to yesterday).
        const { resolveAsinFinance, resolveWindow } = require('../../Services/Finance/AsinFinanceWindowService.js');
        const { isEconomicsFresh } = require('../../Services/Calculations/RecoverableAmountUtils.js');

        // Live fallback, shared by "no/stale doc" and "fresh doc with no per-ASIN rows".
        const respondFromLiveFinance = async () => {
            // Passing the doc lets the resolver log a stale drop with its age.
            const resolved = await resolveAsinFinance({ economicsMetrics, userId, country, region });
            if (resolved.source !== 'dailySkuFinance') {
                logger.warn('No current per-ASIN finance for ASIN-wise sales', {
                    userId, country, region, hasEconomicsMetrics: !!economicsMetrics
                });
                return res.status(200).json(
                    new ApiResponse(200, { asinWiseSales: [], isBig: false }, "No economics metrics data found")
                );
            }
            // Same aggregated row shape the big-account branch below returns
            // ({ amount } money fields, date: null), which both clients already read.
            const liveRows = Object.entries(resolved.asinPpcSales).map(([asin, d]) => ({
                asin,
                parentAsin: d.parentAsin || asin,
                sales: { amount: d.sales || 0 },
                grossProfit: { amount: d.grossProfit || 0 },
                unitsSold: d.unitsSold || 0,
                refunds: { amount: 0 },
                // Per-ASIN ad spend is not in DailySkuFinance; clients fall back to Ads API spend.
                ppcSpent: { amount: 0 },
                fbaFees: { amount: d.fbaFees || 0 },
                storageFees: { amount: d.storageFees || 0 },
                amazonFees: { amount: d.amazonFees || 0 },
                totalFees: { amount: d.totalFees || 0 },
                date: null
            }));
            const { startStr, endStr } = resolveWindow(null, null);
            return res.status(200).json(
                new ApiResponse(200, {
                    asinWiseSales: liveRows,
                    isBig: false,
                    isAggregated: true,
                    dateRange: { startDate: startStr, endDate: endStr },
                    metricsId: null,
                    source: 'dailySkuFinance'
                }, "ASIN-wise sales data retrieved successfully")
            );
        };

        if (!economicsMetrics || !isEconomicsFresh(economicsMetrics)) {
            return respondFromLiveFinance();
        }

        let asinWiseSales = [];
        const totalSalesAmount = economicsMetrics.totalSales?.amount || 0;
        const isBigAccount = economicsMetrics.isBig === true || 
            (totalSalesAmount > 5000 && (!economicsMetrics.asinWiseSales || economicsMetrics.asinWiseSales.length === 0));

        logger.info('ASIN-wise sales endpoint - checking data source', {
            userId,
            country,
            region,
            isBig: economicsMetrics.isBig,
            totalSales: totalSalesAmount,
            isBigAccount
        });

        if (isBigAccount) {
            // BIG ACCOUNT: Use MongoDB aggregation to get pre-aggregated data
            // This avoids loading all date documents into memory (which causes OOM)
            try {
                const profitabilityMap = await AsinWiseSalesForBigAccounts.getProfitabilityMapByMetricsId(economicsMetrics._id);
                
                if (profitabilityMap && profitabilityMap.size > 0) {
                    // Convert Map to array format expected by frontend
                    // Return AGGREGATED data (totals per ASIN) instead of per-date data
                    profitabilityMap.forEach((data, asin) => {
                        asinWiseSales.push({
                            asin: asin,
                            parentAsin: data.parentAsin || asin,
                            sales: { amount: data.sales || 0 },
                            grossProfit: { amount: data.grossProfit || 0 },
                            unitsSold: data.unitsSold || 0,
                            refunds: { amount: data.refunds || 0 },
                            ppcSpent: { amount: data.ads || 0 },
                            fbaFees: { amount: data.fbaFees || 0 },
                            storageFees: { amount: data.storageFees || 0 },
                            amazonFees: { amount: data.amzFee || 0 },
                            totalFees: { amount: data.totalFees || 0 },
                            date: null // Aggregated - no specific date
                        });
                    });
                    
                    logger.info('Fetched AGGREGATED ASIN-wise sales for big account via aggregation', {
                        userId,
                        country,
                        region,
                        totalAsins: asinWiseSales.length,
                        message: 'Using aggregated data to prevent OOM'
                    });
                } else {
                    logger.info('No data in separate collection for big account', {
                        userId,
                        country,
                        region
                    });
                }
            } catch (fetchError) {
                logger.error('Error fetching ASIN data for big account via aggregation', {
                    metricsId: economicsMetrics._id,
                    error: fetchError.message
                });
            }
        } else {
            // Normal account - get from main document
            asinWiseSales = economicsMetrics.asinWiseSales || [];
            logger.info('Returning ASIN-wise sales from main document', {
                userId,
                country,
                region,
                totalRecords: asinWiseSales.length
            });
        }

        // A fresh doc with no per-ASIN rows: same rule as resolveAsinFinance (empty -> live).
        if (asinWiseSales.length === 0) {
            return respondFromLiveFinance();
        }

        return res.status(200).json(
            new ApiResponse(200, {
                asinWiseSales: asinWiseSales,
                isBig: isBigAccount,
                isAggregated: isBigAccount, // Flag to tell frontend data is pre-aggregated
                dateRange: economicsMetrics.dateRange,
                metricsId: economicsMetrics._id
            }, "ASIN-wise sales data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getAsinWiseSalesData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting ASIN-wise sales data: ${error.message}`)
        );
    }
});

/**
 * Get Your Products data with pagination support
 * Returns products with their details including status, ratings, A+ content status
 * 
 * Query params:
 * - page: Page number (default: 1)
 * - limit: Items per page (default: 20, max: 100)
 * - summaryOnly: If true, return only summary data (default: false)
 */
const getYourProductsData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    
    // Pagination parameters
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const summaryOnly = req.query.summaryOnly === 'true';
    
    // Status filter parameter (optional): 'Active', 'Inactive', 'Incomplete', or undefined (all)
    const statusFilter = req.query.status || undefined;

    try {
        logger.info(`Getting Your Products data for user ${userId}, region ${Region}, country ${Country}, page ${page}, limit ${limit}, status: ${statusFilter || 'all'}`);

        // Get seller data with products
        const seller = await Seller.findOne({ User: userId });
        
        if (!seller) {
            return res.status(404).json(
                new ApiError(404, 'Seller account not found')
            );
        }

        // Find the seller account for the current region
        const sellerAccount = seller.sellerAccount.find(
            acc => acc.region === Region && acc.country === Country
        );

        if (!sellerAccount) {
            return res.status(404).json(
                new ApiError(404, 'No seller account found for this region')
            );
        }

        // Get products from seller account - convert Mongoose subdocuments to plain objects
        // This ensures all fields including 'issues' array are properly accessible
        const allProducts = (sellerAccount.products || []).map(p => p.toObject ? p.toObject() : p);
        const totalProducts = allProducts.length;

        // Calculate summary metrics first (always needed)
        // We need to calculate this from all products, not just paginated
        let activeProducts = 0;
        let inactiveProducts = 0;
        let incompleteProducts = 0;
        
        allProducts.forEach(p => {
            if (p.status === 'Active') activeProducts++;
            else if (p.status === 'Inactive') inactiveProducts++;
            else if (p.status === 'Incomplete') incompleteProducts++;
        });
        
        // Filter products by status BEFORE pagination (if status filter is provided)
        let filteredProducts = allProducts;
        if (statusFilter && ['Active', 'Inactive', 'Incomplete'].includes(statusFilter)) {
            filteredProducts = allProducts.filter(p => p.status === statusFilter);
        }
        
        // IMPORTANT: Sort products consistently before pagination to ensure stable pagination
        // Sort by ASIN (ascending) to ensure the same products appear on the same page
        // This prevents pagination issues where the same page returns different products
        filteredProducts.sort((a, b) => {
            const asinA = (a.asin || '').toUpperCase();
            const asinB = (b.asin || '').toUpperCase();
            return asinA.localeCompare(asinB);
        });
        
        const filteredTotal = filteredProducts.length;

        // If only summary is requested, return early without processing all product details
        if (summaryOnly) {
            // Get A+ content count (quick aggregation)
            let productsWithAPlus = 0;
            let aPlusContent = await APlusContent.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).select('ApiContentDetails');

            if (!aPlusContent) {
                aPlusContent = await APlusContent.findOne({
                    User: userId
                }).sort({ createdAt: -1 }).select('ApiContentDetails');
            }

            if (aPlusContent && aPlusContent.ApiContentDetails) {
                // Create a set of product ASINs for quick lookup
                const productAsinSet = new Set(allProducts.map(p => p.asin?.toUpperCase()));
                
                aPlusContent.ApiContentDetails.forEach(item => {
                    const asinKey = item.Asins?.toUpperCase() || '';
                    if (productAsinSet.has(asinKey) && aplusStateOf(item.status) === 'present') {
                        productsWithAPlus++;
                    }
                });
            }
            
            // Check if any active product has brand story
            let hasBrandStory = false;
            const [productReviewsWithRegion, productReviewsWithoutRegion] = await Promise.all([
                NumberOfProductReviews.findOne({
                    User: userId,
                    region: Region,
                    country: Country
                }).sort({ createdAt: -1 }).lean(),
                NumberOfProductReviews.findOne({
                    User: userId
                }).sort({ createdAt: -1 }).lean()
            ]);
            
            const productReviews = productReviewsWithRegion || productReviewsWithoutRegion;
            if (productReviews && productReviews.Products) {
                // Create a set of active product ASINs for quick lookup
                const activeProductAsinSet = new Set(
                    allProducts
                        .filter(p => p.status === 'Active')
                        .map(p => (p.asin || '').toUpperCase())
                );
                
                // Check if any active product has brand story
                for (const product of productReviews.Products) {
                    const asinKey = (product.asin || '').toUpperCase();
                    if (activeProductAsinSet.has(asinKey) && product.has_brandstory === true) {
                        hasBrandStory = true;
                        break; // Found one, no need to check further
                    }
                }
            }

            return res.status(200).json(
                new ApiResponse(200, {
                    products: [], // Empty array for summary only
                    summary: {
                        totalProducts,
                        activeProducts,
                        inactiveProducts,
                        incompleteProducts,
                        productsWithAPlus,
                        productsWithoutAPlus: totalProducts - productsWithAPlus,
                        hasBrandStory: hasBrandStory
                    },
                    pagination: {
                        page,
                        limit,
                        totalItems: totalProducts,
                        totalPages: Math.ceil(totalProducts / limit),
                        hasMore: false
                    },
                    country: Country,
                    region: Region
                }, "Your Products summary retrieved successfully")
            );
        }

        // Apply pagination to FILTERED products (not all products)
        const startIndex = (page - 1) * limit;
        const endIndex = startIndex + limit;
        const paginatedProducts = filteredProducts.slice(startIndex, endIndex);
        
        // Debug logging for pagination
        logger.info(`[getYourProductsData] Pagination details:`, {
            page,
            limit,
            filteredTotal,
            startIndex,
            endIndex,
            paginatedCount: paginatedProducts.length,
            firstAsin: paginatedProducts[0]?.asin,
            lastAsin: paginatedProducts[paginatedProducts.length - 1]?.asin,
            statusFilter: statusFilter || 'all'
        });

        // Get product reviews data - OPTIMIZATION: Run both queries in parallel with fallback
        const [productReviewsWithRegion, productReviewsWithoutRegion, aPlusContentWithRegion, aPlusContentWithoutRegion, sponsoredAdsData] = await Promise.all([
            NumberOfProductReviews.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).lean(),
            NumberOfProductReviews.findOne({
                User: userId
            }).sort({ createdAt: -1 }).lean(),
            APlusContent.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).lean(),
            APlusContent.findOne({
                User: userId
            }).sort({ createdAt: -1 }).lean(),
            // Get ProductWiseSponsoredAds to determine which ASINs are targeted in ads
            getProductWiseSponsoredAdsData(userId, Country, Region).catch(err => {
                logger.warn('Could not fetch sponsored ads data for YourProducts:', err.message);
                return null;
            })
        ]);

        // Use the one with region/country if available, otherwise fallback
        const productReviews = productReviewsWithRegion || productReviewsWithoutRegion;
        const aPlusContent = aPlusContentWithRegion || aPlusContentWithoutRegion;

        // Create a map for quick lookup of reviews by ASIN
        const reviewsMap = new Map();
        if (productReviews && productReviews.Products) {
            productReviews.Products.forEach(product => {
                const asinKey = product.asin?.toUpperCase() || '';
                const videoUrls = product.video_url || [];
                reviewsMap.set(asinKey, {
                    numRatings: product.product_num_ratings || '0',
                    starRatings: product.product_star_ratings || '0',
                    title: product.product_title || '',
                    photos: product.product_photos || [],
                    hasVideo: Array.isArray(videoUrls) && videoUrls.length > 0
                });
            });
        }
        
        // Check if any active product has brand story
        let hasBrandStory = false;
        if (productReviews && productReviews.Products) {
            // Create a set of active product ASINs for quick lookup
            const activeProductAsinSet = new Set(
                allProducts
                    .filter(p => p.status === 'Active')
                    .map(p => (p.asin || '').toUpperCase())
            );
            
            // Check if any active product has brand story
            for (const product of productReviews.Products) {
                const asinKey = (product.asin || '').toUpperCase();
                if (activeProductAsinSet.has(asinKey) && product.has_brandstory === true) {
                    hasBrandStory = true;
                    break; // Found one, no need to check further
                }
            }
        }

        // Create a map for A+ content status by ASIN
        const aPlusMap = new Map();
        let productsWithAPlus = 0;
        if (aPlusContent && aPlusContent.ApiContentDetails) {
            // Create a set of all product ASINs for quick lookup
            const productAsinSet = new Set(allProducts.map(p => p.asin?.toUpperCase()));
            
            aPlusContent.ApiContentDetails.forEach(item => {
                const asinKey = item.Asins?.toUpperCase() || '';
                aPlusMap.set(asinKey, item.status);
                
                // Count products with A+ (only count if ASIN is in our products)
                if (productAsinSet.has(asinKey) && aplusStateOf(item.status) === 'present') {
                    productsWithAPlus++;
                }
            });
        }

        // Create a Set of ASINs that are targeted in ads (have any ad spend or activity)
        const asinsTargetedInAds = new Set();
        if (sponsoredAdsData && sponsoredAdsData.sponsoredAds && Array.isArray(sponsoredAdsData.sponsoredAds)) {
            sponsoredAdsData.sponsoredAds.forEach(adItem => {
                const asin = adItem.asin || adItem.ASIN;
                if (asin) {
                    // Add ASIN to Set (uppercase for consistent comparison)
                    asinsTargetedInAds.add(asin.toUpperCase());
                }
            });
            logger.info(`[getYourProductsData] Found ${asinsTargetedInAds.size} ASINs targeted in ads`);
        }

        // Enrich only paginated products
        const enrichedProducts = paginatedProducts.map(product => {
            const asinKey = product.asin?.toUpperCase() || '';
            const reviewData = reviewsMap.get(asinKey) || {};
            const aPlusStatus = aPlusMap.get(asinKey);
            
            const hasAPlusContent = aplusStateOf(aPlusStatus) === 'present';
            
            // Check if this ASIN is targeted in ads
            const isTargetedInAds = asinsTargetedInAds.has(asinKey);
            
            return {
                asin: product.asin,
                sku: product.sku,
                title: product.itemName || reviewData.title || '',
                price: product.price || '0',
                status: product.status || 'Unknown',
                quantity: product.quantity !== undefined && product.quantity !== null ? product.quantity : 0,
                numRatings: reviewData.numRatings || '0',
                starRatings: reviewData.starRatings || '0',
                hasAPlus: hasAPlusContent,
                aPlusStatus: aPlusStatus || 'Not Available',
                hasVideo: reviewData.hasVideo || false,
                image: reviewData.photos && reviewData.photos.length > 0 ? reviewData.photos[0] : null,
                updatedAt: product.updatedAt || null,
                issues: product.issues || [], // Include issues from seller model for inactive/incomplete products
                has_b2b_pricing: product.has_b2b_pricing || false, // Include B2B pricing status
                isTargetedInAds: isTargetedInAds // Whether this product has ads targeting
            };
        });

        // Calculate pagination based on FILTERED products, not all products
        const totalPages = Math.ceil(filteredTotal / limit);
        const hasMore = page < totalPages;

        // Get issues data for frontend calculation (same as IssuesByProduct page)
        // OPTIMIZATION: Only load issues data for Active products (not needed for inactive/incomplete)
        // Also make it optional via query parameter to allow skipping for faster loads
        let issuesData = null;
        const includeIssues = req.query.includeIssues !== 'false' && statusFilter === 'Active';
        
        if (includeIssues) {
            try {
                logger.info('[getYourProductsData] Fetching issues data for Active products...');
                const analyseResult = await AnalyseService.Analyse(userId, Country, Region, null);
                logger.info('[getYourProductsData] AnalyseService result status:', analyseResult?.status);
                
                if (analyseResult && analyseResult.status === 200 && analyseResult.message) {
                    const calculatedData = await analyseData(analyseResult.message, userId);
                    logger.info('[getYourProductsData] calculatedData exists:', !!calculatedData);
                    logger.info('[getYourProductsData] dashboardData exists:', !!calculatedData?.dashboardData);
                    
                    if (calculatedData && calculatedData.dashboardData) {
                        const dashboardData = calculatedData.dashboardData;
                        issuesData = {
                            rankingProductWiseErrors: dashboardData.rankingProductWiseErrors || [],
                            TotalProduct: dashboardData.TotalProduct || [],
                            buyBoxData: dashboardData.buyBoxData || {}
                        };
                        logger.info('[getYourProductsData] issuesData populated:', {
                            rankingCount: issuesData.rankingProductWiseErrors.length,
                            totalProductCount: issuesData.TotalProduct.length,
                            hasBuyBoxData: !!issuesData.buyBoxData?.asinBuyBoxData
                        });
                    }
                }
            } catch (issueError) {
                logger.warn('Could not fetch issues data for YourProducts:', issueError.message);
            }
        } else {
            logger.info('[getYourProductsData] Skipping issues data (not needed for inactive/incomplete products or explicitly disabled)');
        }

        return res.status(200).json(
            new ApiResponse(200, {
                products: enrichedProducts,
                summary: {
                    // Two values, one definition (shared/productCounts.js): products = distinct ASINs,
                    // listings = rows (SKUs). `totalProducts` is the listing count, as before.
                    products: counts.products,
                    listings: counts.listings,
                    sellableProducts: counts.sellableProducts,
                    otherProducts,
                    totalProducts,
                    activeProducts,
                    inactiveProducts,
                    incompleteProducts,
                    productsWithAPlus,
                    productsWithoutAPlus: totalProducts - productsWithAPlus,
                    hasBrandStory: hasBrandStory
                },
                pagination: {
                    page,
                    limit,
                    totalItems: filteredTotal, // Use filtered total for pagination
                    totalPages,
                    hasMore
                },
                country: Country,
                region: Region,
                issuesData: issuesData
            }, "Your Products data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getYourProductsData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Your Products data: ${error.message}`)
        );
    }
});

/**
 * Get navbar data - minimal data for top navigation bar
 * This endpoint is called on initial app load instead of full dashboard data
 * Returns only: user info, all seller accounts, brand name, account health
 */
const getNavbarData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        logger.info(`Getting navbar data for user ${userId}, region ${Region}, country ${Country}`);

        // Get user data
        // `name`, `selectedPlan` and `isSuperAdminSession` are not fields on this schema,
        // so selecting them yielded undefined for all three.
        const user = await User.findById(userId).select('firstName lastName email profilePic packageType accessType preferredMarketplace').lean();
        
        if (!user) {
            return res.status(404).json(
                new ApiError(404, 'User not found')
            );
        }

        // Get seller data with all accounts
        // Project only what the navbar needs. Without this projection .lean() pulls the
        // entire Seller document on every navbar fetch - including
        // sellerAccount[].products[] (every ASIN, each with its issues array) and
        // TotatProducts[], which for a large catalogue is megabytes of dead weight.
        const seller = await Seller.findOne({ User: userId })
            .select('brand sellerAccount.country sellerAccount.region sellerAccount.selling_partner_id sellerAccount.spiRefreshToken')
            .lean();
        
        let allSellerAccounts = [];
        let brandName = '';
        let accountHealthPercentage = null;

        if (seller) {
            // Brand is stored at root level of seller document
            brandName = seller.brand || '';
            
            if (seller.sellerAccount) {
                // Get all seller accounts for account switcher
                allSellerAccounts = seller.sellerAccount.map(acc => ({
                    // TopNav reads userId/country/region/brand off these entries.
                    userId,
                    sellerId: acc.selling_partner_id,
                    region: acc.region,
                    country: acc.country || acc.region,
                    // Derived from whether SP-API is linked. `acc.isConnected` is not a
                    // schema field, so this used to be hardcoded false for everyone.
                    // marketplaceId is likewise not on the schema; it was always
                    // undefined and therefore dropped by JSON, so it is gone here.
                    isConnected: Boolean(acc.spiRefreshToken && acc.spiRefreshToken.trim()),
                    brand: seller.brand || '' // Include brand in each account for display
                }));
            }
        }

        // Account health: the same { Percentage, status } the dashboard and Issues
        // pages show (IssuesDataChunks metadata, one small doc). It used to read
        // EconomicsMetrics, which has no such field, so the navbar always sent 0.
        // null = not computed yet.
        try {
            const IssuesDataChunks = require('../../models/system/IssuesDataChunksModel.js');
            const metadata = await IssuesDataChunks.getMetadata(userId, Country, Region);
            accountHealthPercentage = metadata?.accountHealthPercentage || null;
        } catch (healthError) {
            logger.warn('Could not fetch account health for navbar:', healthError.message);
        }

        return res.status(200).json(
            new ApiResponse(200, {
                user: {
                    _id: user._id,
                    // The schema has firstName/lastName - there is no `name` field, so
                    // this was undefined for every user. Compose it, and pass the parts.
                    name: [user.firstName, user.lastName].filter(Boolean).join(' '),
                    firstName: user.firstName,
                    lastName: user.lastName,
                    email: user.email,
                    // The plan field is `packageType`; `selectedPlan` does not exist.
                    // Kept as an alias so the response shape stays backwards compatible.
                    selectedPlan: user.packageType,
                    packageType: user.packageType,
                    accessType: user.accessType,
                    // Set by the auth middleware on the request, never stored on the doc.
                    isSuperAdminSession: req.isSuperAdminSession || false
                },
                AllSellerAccounts: allSellerAccounts,
                Brand: brandName,
                accountHealthPercentage,
                Country,
                Region,
                // The page switchers' saved default, and where Country/Region came from
                // (explicit header, cookie, saved preference or primary — see getLocation).
                PreferredMarketplace: user?.preferredMarketplace?.country ? user.preferredMarketplace : null,
                MarketplaceSource: req.marketplaceSource || null
            }, "Navbar data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getNavbarData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting navbar data: ${error.message}`)
        );
    }
});

/**
 * Get Account History data
 * Returns historical account metrics over time
 */
const getAccountHistoryData = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Country = req.country;
    const Region = req.region;

    try {
        logger.info(`Getting account history data for user ${userId}, country ${Country}, region ${Region}`);

        if (!userId || !Country || !Region) {
            return res.status(400).json(
                new ApiError(400, 'User ID, country and region are required')
            );
        }

        const accountHistory = await AccountHistory.findOne({
            User: userId,
            country: Country,
            region: Region
        }).lean();

        if (!accountHistory) {
            return res.status(200).json(
                new ApiResponse(200, { accountHistory: [] }, "No account history found")
            );
        }

        return res.status(200).json(
            new ApiResponse(200, {
                accountHistory: accountHistory.accountHistory || []
            }, "Account history data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getAccountHistoryData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting account history data: ${error.message}`)
        );
    }
});

/**
 * Get historical performance data for a specific product (ASIN)
 * Returns sessions, sales, conversion over time for trend graphs
 * 
 * Query params:
 * - limit: Max data points (default 30)
 * - granularity: 'daily' | 'weekly' | 'monthly' (default: 'daily')
 *   - 'weekly': Labels as "Week 1", "Week 2", etc. (for WoW comparison)
 *   - 'monthly': Labels as "Jan 2024", "Feb 2024", etc. (for MoM comparison)
 */
const getProductHistory = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const limit = parseInt(req.query.limit) || 30;
    const granularity = req.query.granularity || 'daily';

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        logger.info(`Getting product history for ASIN ${asin}, user ${userId}, granularity: ${granularity}`);

        const { getProductHistory: fetchHistory } = require('../../Services/Calculations/ProductHistoryService.js');
        
        const historyData = await fetchHistory({
            userId,
            region: Region,
            country: Country,
            asin,
            limit,
            granularity
        });

        return res.status(200).json(
            new ApiResponse(200, historyData, "Product history retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProductHistory:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting product history: ${error.message}`)
        );
    }
});

// ============================================================================
// PER-ASIN PRODUCT DETAILS ENDPOINTS
// These endpoints fetch data for a single ASIN when not present in cached data
// ============================================================================

/**
 * Get basic product info for a single ASIN
 * Returns: name, SKU, price, image, sales, profit, ratings
 */
const getProductBasicInfo = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        logger.info(`[getProductBasicInfo] Fetching info for ASIN ${asin}, user ${userId}`);

        const { getProductBasicInfo: fetchBasicInfo } = require('../../Services/Calculations/ProductBasicInfoService.js');
        
        const result = await fetchBasicInfo({
            userId,
            region: Region,
            country: Country,
            asin
        });

        if (!result.success) {
            return res.status(404).json(
                new ApiError(404, result.error || 'Product info not found')
            );
        }

        return res.status(200).json(
            new ApiResponse(200, result.data, "Product basic info retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductBasicInfo] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting product basic info: ${error.message}`)
        );
    }
});

/**
 * Get performance metrics for a single ASIN with optional comparison
 * Query params: comparison (none | wow | mom)
 */
const getProductPerformance = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const comparison = req.query.comparison || 'none';

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        logger.info(`[getProductPerformance] Fetching performance for ASIN ${asin}, user ${userId}, comparison: ${comparison}`);

        const { getProductPerformanceByAsin } = require('../../Services/Calculations/ProductPerformanceService.js');
        
        const result = await getProductPerformanceByAsin({
            userId,
            region: Region,
            country: Country,
            asin,
            comparison
        });

        if (!result.success) {
            return res.status(404).json(
                new ApiError(404, result.error || 'Product performance not found')
            );
        }

        return res.status(200).json(
            new ApiResponse(200, result.data, "Product performance retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductPerformance] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting product performance: ${error.message}`)
        );
    }
});

/**
 * Get full issues for a single ASIN (ranking, conversion, inventory)
 * Returns the complete structure needed by ProductDetails page
 */
const getProductIssues = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        logger.info(`[getProductIssues] Fetching issues for ASIN ${asin}, user ${userId}`);

        const { getFullAsinIssues } = require('../../Services/AI/QMateProductsService.js');
        
        const result = await getFullAsinIssues(userId, Country, Region, asin);

        if (!result.success) {
            return res.status(404).json(
                new ApiError(404, result.error || 'Product issues not found')
            );
        }

        return res.status(200).json(
            new ApiResponse(200, result.data, "Product issues retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductIssues] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting product issues: ${error.message}`)
        );
    }
});

/**
 * GET /product/:asin/ppc-issues
 * 
 * Returns PPC-related issues for a specific ASIN including:
 * - Ad performance metrics (spend, sales, ACOS, CTR, etc.)
 * - Detected issues (high ACOS, low impressions, wasted spend, etc.)
 * - Keywords targeting this product's ad groups
 * - Ad group breakdown with performance
 * 
 * This endpoint joins:
 * - ProductWiseSponsoredAdsItem (ASIN-level PPC performance)
 * - Keyword model (keywords per ad group)
 * - adsKeywordsPerformance model (keyword performance metrics)
 */
const getProductPPCIssues = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const { startDate, endDate } = req.query;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        logger.info(`[getProductPPCIssues] Fetching PPC issues for ASIN ${asin}, user ${userId}`);

        const { getProductPPCIssues: fetchProductPPCIssues } = require('../../Services/Calculations/ProductPPCIssuesService.js');
        
        const result = await fetchProductPPCIssues({
            userId,
            region: Region,
            country: Country,
            asin,
            startDate,
            endDate
        });

        if (!result.success) {
            return res.status(404).json(
                new ApiError(404, result.error || 'Product PPC issues not found')
            );
        }

        return res.status(200).json(
            new ApiResponse(200, result.data, "Product PPC issues retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductPPCIssues] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting product PPC issues: ${error.message}`)
        );
    }
});

/**
 * Get wasted spend keywords for a product (paginated)
 */
const getProductWastedSpendKeywords = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const { startDate, endDate } = req.query;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        const { getProductWastedSpendKeywords: fetchWastedSpend } = require('../../Services/Calculations/ProductPPCIssuesService.js');
        
        const result = await fetchWastedSpend({
            userId,
            region: Region,
            country: Country,
            asin,
            page,
            limit,
            startDate,
            endDate
        });

        return res.status(200).json(
            new ApiResponse(200, result, "Wasted spend keywords retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductWastedSpendKeywords] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting wasted spend keywords: ${error.message}`)
        );
    }
});

/**
 * Get top performing keywords for a product (paginated)
 */
const getProductTopPerformingKeywords = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const { startDate, endDate } = req.query;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        const { getProductTopPerformingKeywords: fetchTopKeywords } = require('../../Services/Calculations/ProductPPCIssuesService.js');
        
        const result = await fetchTopKeywords({
            userId,
            region: Region,
            country: Country,
            asin,
            page,
            limit,
            startDate,
            endDate
        });

        return res.status(200).json(
            new ApiResponse(200, result, "Top performing keywords retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductTopPerformingKeywords] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting top performing keywords: ${error.message}`)
        );
    }
});

/**
 * Get search terms with zero sales for a product (paginated)
 */
const getProductSearchTermsZeroSales = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const { startDate, endDate } = req.query;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        const { getProductSearchTermsZeroSales: fetchSearchTerms } = require('../../Services/Calculations/ProductPPCIssuesService.js');
        
        const result = await fetchSearchTerms({
            userId,
            region: Region,
            country: Country,
            asin,
            page,
            limit,
            startDate,
            endDate
        });

        return res.status(200).json(
            new ApiResponse(200, result, "Search terms with zero sales retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductSearchTermsZeroSales] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting search terms with zero sales: ${error.message}`)
        );
    }
});

/**
 * Get tab counts for product PPC keyword tables
 */
const getProductPPCKeywordTabCounts = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const { asin } = req.params;
    const { startDate, endDate } = req.query;

    try {
        if (!asin) {
            return res.status(400).json(
                new ApiError(400, "ASIN parameter is required")
            );
        }

        const { getProductPPCKeywordTabCounts: fetchTabCounts } = require('../../Services/Calculations/ProductPPCIssuesService.js');
        
        const result = await fetchTabCounts({
            userId,
            region: Region,
            country: Country,
            asin,
            startDate,
            endDate
        });

        return res.status(200).json(
            new ApiResponse(200, result, "Tab counts retrieved successfully")
        );

    } catch (error) {
        logger.error("[getProductPPCKeywordTabCounts] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting tab counts: ${error.message}`)
        );
    }
});

/**
 * Get dashboard summary data (lightweight, fast endpoint)
 * 
 * This endpoint is optimized for first-load performance:
 * - Only loads data needed for dashboard quick stats, account health, total sales
 * - Uses projections to avoid loading large arrays
 * - Uses .lean() for all queries
 * - Runs all queries in parallel
 * 
 * For full dashboard data (Product Checker, etc.), use /dashboard endpoint
 */
const getDashboardSummary = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        logger.error('Missing required parameters for dashboard summary');
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }

    try {
        logger.info(`[PERF] Getting dashboard summary for user ${userId}, region ${Region}, country ${Country}`);

        const { getDashboardSummary: fetchDashboardSummary } = require('../../Services/Calculations/DashboardSummaryService.js');
        
        const result = await fetchDashboardSummary(userId, Country, Region);
        
        if (!result.success) {
            return res.status(500).json(
                new ApiError(500, result.error || 'Failed to get dashboard summary')
            );
        }

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Dashboard summary total processing time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, {
                dashboardData: result.data
            }, "Dashboard summary retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getDashboardSummary:", {
            message: error.message,
            stack: error.stack
        });
        return res.status(500).json(
            new ApiError(500, `Error getting dashboard summary: ${error.message}`)
        );
    }
});

/**
 * Get Product Checker data (Phase 2 for progressive loading)
 * 
 * This endpoint provides the error analysis for Product Checker component.
 * Call this after getDashboardSummary for full dashboard experience.
 */
const getProductCheckerData = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }

    try {
        logger.info(`[PERF] Getting Product Checker data for user ${userId}`);

        // Use the existing Analyse + analyseData flow for full error analysis
        const { AnalyseService } = require('../../Services/main/Analyse.js');
        const { analyseData } = require('../../Services/Calculations/DashboardCalculation.js');
        
        const analyseResult = await AnalyseService.Analyse(userId, Country, Region, null);
        
        if (!analyseResult || analyseResult.status !== 200) {
            return res.status(analyseResult?.status || 500).json(
                new ApiError(analyseResult?.status || 500, analyseResult?.message || 'Analysis failed')
            );
        }

        const calculatedData = await analyseData(analyseResult.message, userId);
        const dashboardData = calculatedData.dashboardData;

        // Extract only Product Checker specific data
        const productCheckerData = {
            // Error counts
            totalProfitabilityErrors: dashboardData.totalProfitabilityErrors || 0,
            totalSponsoredAdsErrors: dashboardData.totalSponsoredAdsErrors || 0,
            totalInventoryErrors: dashboardData.totalInventoryErrors || 0,
            TotalRankingerrors: dashboardData.TotalRankingerrors || 0,
            totalErrorInConversion: dashboardData.totalErrorInConversion || 0,
            totalErrorInAccount: dashboardData.totalErrorInAccount || 0,
            
            // Error details
            profitabilityErrorDetails: dashboardData.profitabilityErrorDetails || [],
            sponsoredAdsErrorDetails: dashboardData.sponsoredAdsErrorDetails || [],
            
            // Top error products
            first: dashboardData.first,
            second: dashboardData.second,
            third: dashboardData.third,
            fourth: dashboardData.fourth,
            
            // Product-wise errors
            productWiseError: dashboardData.productWiseError || [],
            rankingProductWiseErrors: dashboardData.rankingProductWiseErrors || [],
            conversionProductWiseErrors: dashboardData.conversionProductWiseErrors || [],
            inventoryProductWiseErrors: dashboardData.inventoryProductWiseErrors || []
        };

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Product Checker data total time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, productCheckerData, "Product Checker data retrieved successfully")
        );

    } catch (error) {
        logger.error("Error in getProductCheckerData:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Product Checker data: ${error.message}`)
        );
    }
});

/**
 * OPTIMIZED Phase 2: Get top 4 products for dashboard
 * 
 * This is a lightweight endpoint specifically for the main dashboard's Phase 2.
 * It ONLY returns the top 4 products (by sales with issues), nothing else.
 * 
 * Benefits over the full getProductCheckerData:
 * - Does NOT run full Analyse service (no loading 20+ collections)
 * - Does NOT run full analyseData calculation
 * - Single optimized MongoDB aggregation + single Seller query
 * - Returns minimal payload (~4 products vs 100KB+ payload)
 * 
 * Expected response time: 50-200ms vs 2-5 seconds for full endpoint
 */
const getTop4ProductsOptimized = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, Country, and Region are required')
        );
    }

    try {
        logger.info(`[PERF] Starting getTop4ProductsOptimized for user ${userId}`);

        const { getProductCheckerOptimized } = require('../../Services/Calculations/DashboardSummaryService.js');
        
        const result = await getProductCheckerOptimized(userId, Country, Region);

        if (!result.success) {
            logger.warn('getTop4ProductsOptimized returned unsuccessful result', { error: result.error });
            return res.status(200).json(
                new ApiResponse(200, {
                    first: null,
                    second: null,
                    third: null,
                    fourth: null
                }, 'No data available')
            );
        }

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] getTop4ProductsOptimized completed in ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, result.data, 'Top 4 products fetched successfully')
        );

    } catch (error) {
        logger.error('Error in getTop4ProductsOptimized:', {
            message: error.message,
            stack: error.stack
        });
        
        return res.status(500).json(
            new ApiError(500, `Error getting top 4 products: ${error.message}`)
        );
    }
});

/**
 * Get top-priority products to fix:
 * - must have issues
 * - sorted by highest sales desc (tie-breaker handled in service)
 * - limited to top 4
 */
const getTopPriorityProductsToFix = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const region = req.region;
    const country = req.country;

    if (!userId || !country || !region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, Country, and Region are required')
        );
    }

    try {
        const { getTop4ProductsBySalesWithIssuesOptimized } = require('../../Services/Calculations/DashboardCalculation.js');
        const products = await getTop4ProductsBySalesWithIssuesOptimized(userId, region, country);

        return res.status(200).json(
            new ApiResponse(
                200,
                {
                    total: products.length,
                    products
                },
                'Top priority products fetched successfully'
            )
        );
    } catch (error) {
        logger.error('Error in getTopPriorityProductsToFix:', {
            message: error.message,
            stack: error.stack
        });

        return res.status(500).json(
            new ApiError(500, `Error getting top priority products: ${error.message}`)
        );
    }
});

/**
 * Get the top 5-6 money-recovery actions for the account.
 *
 * Reads the pre-computed result written weekly by the scheduled pipeline
 * (TopOpportunitiesService). If nothing is stored yet, falls back to the
 * DETERMINISTIC ranking only — we never make an OpenAI call inside a request,
 * so page loads can't be slowed down or cost tokens.
 */
const getTopOpportunities = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const region = req.region;
    const country = req.country;

    if (!userId || !country || !region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, Country, and Region are required')
        );
    }

    try {
        const { getTopOpportunitiesForMarketplace } = require('../../Services/Calculations/TopOpportunitiesResolver.js');
        const { data, message } = await getTopOpportunitiesForMarketplace(userId, country, region);
        return res.status(200).json(new ApiResponse(200, data, message));

    } catch (error) {
        logger.error('Error in getTopOpportunities:', {
            message: error.message,
            stack: error.stack
        });

        return res.status(500).json(
            new ApiError(500, `Error getting top opportunities: ${error.message}`)
        );
    }
});

/**
 * Get the top products worth fixing, ranked by recoverable money.
 *
 * The product-level counterpart to getTopOpportunities: same TaskItem source,
 * same money-first ordering, grouped by ASIN instead of by issue type. Serves the
 * stored AI-narrated result, falling back to the deterministic rollup so a page
 * load never triggers (or pays for) an OpenAI call.
 */
const getTopProducts = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const region = req.region;
    const country = req.country;

    if (!userId || !country || !region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, Country, and Region are required')
        );
    }

    try {
        // Always today's rollup, with wording written from each product's real issue types
        // (the stored AI record can be days old). See TopProductsResolver.
        const { getTopProductsForMarketplace } = require('../../Services/Calculations/TopProductsResolver.js');
        const { data, message } = await getTopProductsForMarketplace(userId, country, region);
        return res.status(200).json(new ApiResponse(200, data, message));

    } catch (error) {
        logger.error('Error in getTopProducts:', {
            message: error.message,
            stack: error.stack
        });

        return res.status(500).json(
            new ApiError(500, `Error getting top products: ${error.message}`)
        );
    }
});

/**
 * =====================================================================
 * OPTIMIZED YOUR PRODUCTS ENDPOINTS (v2)
 * =====================================================================
 * Single optimized endpoint for first load, lazy load for other tabs.
 * Uses MongoDB aggregation - does NOT load full Seller document.
 * Uses pre-calculated issueCount from Seller model.
 */

/**
 * Get Your Products Initial Load (v2 - Optimized)
 * 
 * SINGLE ENDPOINT for first page load - returns everything needed:
 * 1. Summary counts (totalProducts, activeProducts, inactiveProducts, incompleteProducts)
 * 2. First 20 Active products (paginated, enriched)
 * 3. Count of products without A+ and not targeted in ads
 * 
 * This is the ONLY call needed on first render. Other tabs fetch on demand.
 */
const getYourProductsInitialV2 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));

    try {
        logger.info(`[v2-initial] Getting Your Products Initial for user ${userId}, region ${Region}`);

        const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);

        // Single aggregation pipeline that returns:
        // 1. Counts by status
        // 2. First 20 Active products (sorted by ASIN)
        const pipeline = [
            { $match: { User: userObjectId } },
            { $unwind: '$sellerAccount' },
            { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
            { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
            { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
            {
                $facet: {
                    // Count by status
                    counts: [
                        {
                            $group: {
                                _id: '$sellerAccount.products.status',
                                count: { $sum: 1 }
                            }
                        }
                    ],
                    // Total count
                    total: [{ $count: 'count' }],
                    // First 20 Active products
                    activeProducts: [
                        { $match: { 'sellerAccount.products.status': 'Active' } },
                        { $sort: { 'sellerAccount.products.asin': 1 } },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                asin: '$sellerAccount.products.asin',
                                sku: '$sellerAccount.products.sku',
                                itemName: '$sellerAccount.products.itemName',
                                price: '$sellerAccount.products.price',
                                status: '$sellerAccount.products.status',
                                quantity: '$sellerAccount.products.quantity',
                                issues: '$sellerAccount.products.issues',
                                issueCount: '$sellerAccount.products.issueCount',
                                has_b2b_pricing: '$sellerAccount.products.has_b2b_pricing',
                                updatedAt: '$sellerAccount.products.updatedAt'
                            }
                        }
                    ],
                    // Active products count (for pagination)
                    activeCount: [
                        { $match: { 'sellerAccount.products.status': 'Active' } },
                        { $count: 'count' }
                    ]
                }
            }
        ];

        const [result] = await Seller.aggregate(pipeline);

        if (!result) {
            return res.status(200).json(
                new ApiResponse(200, {
                    summary: {
                        totalProducts: 0,
                        activeProducts: 0,
                        inactiveProducts: 0,
                        incompleteProducts: 0,
                        productsWithAPlus: 0,
                        productsWithoutAPlus: 0,
                        productsNotTargetedInAds: 0
                    },
                    products: [],
                    pagination: { page: 1, limit, totalItems: 0, totalPages: 0, hasMore: false },
                    country: Country,
                    region: Region
                }, "Your Products Initial retrieved (no products)")
            );
        }

        // Parse counts
        const countsMap = {};
        (result.counts || []).forEach(c => { countsMap[c._id] = c.count; });
        
        const totalProducts = result.total[0]?.count || 0;
        const activeProductsCount = countsMap['Active'] || 0;
        const inactiveProductsCount = countsMap['Inactive'] || 0;
        const incompleteProductsCount = countsMap['Incomplete'] || 0;
        const activeProducts = result.activeProducts || [];
        const activeTotalForPagination = result.activeCount[0]?.count || 0;

        // If no active products, return early with just counts
        if (activeProducts.length === 0) {
            const elapsed = Date.now() - startTime;
            logger.info(`[v2-initial] Completed in ${elapsed}ms - no active products`);

            return res.status(200).json(
                new ApiResponse(200, {
                    summary: {
                        totalProducts,
                        activeProducts: activeProductsCount,
                        inactiveProducts: inactiveProductsCount,
                        incompleteProducts: incompleteProductsCount,
                        productsWithAPlus: 0,
                        productsWithoutAPlus: 0,
                        productsNotTargetedInAds: 0
                    },
                    products: [],
                    pagination: { page: 1, limit, totalItems: 0, totalPages: 0, hasMore: false },
                    country: Country,
                    region: Region
                }, "Your Products Initial retrieved")
            );
        }

        // Collect ASINs from active products for enrichment
        const pageAsins = activeProducts.map(p => p.asin?.toUpperCase()).filter(Boolean);
        const pageAsinSet = new Set(pageAsins);

        // Fetch enrichment data in parallel (minimal fields only)
        const [productReviews, aPlusContent, sponsoredAdsData] = await Promise.all([
            NumberOfProductReviews.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).select('Products.asin Products.product_num_ratings Products.product_star_ratings Products.product_title Products.product_photos Products.video_url').lean(),
            APlusContent.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).select('ApiContentDetails.Asins ApiContentDetails.status').lean(),
            getProductWiseSponsoredAdsData(userId, Country, Region).catch(err => {
                logger.warn('[v2-initial] Could not fetch sponsored ads data:', err.message);
                return null;
            })
        ]);

        // Build reviews map
        const reviewsMap = new Map();
        if (productReviews?.Products) {
            productReviews.Products.forEach(product => {
                const asinKey = product.asin?.toUpperCase() || '';
                if (pageAsinSet.has(asinKey)) {
                    const videoUrls = product.video_url || [];
                    reviewsMap.set(asinKey, {
                        numRatings: product.product_num_ratings || '0',
                        starRatings: product.product_star_ratings || '0',
                        title: product.product_title || '',
                        photos: product.product_photos || [],
                        hasVideo: Array.isArray(videoUrls) && videoUrls.length > 0
                    });
                }
            });
        }

        // Build A+ map and count for ALL products (not just current page)
        const aPlusMap = new Map();
        let productsWithAPlus = 0;
        if (aPlusContent?.ApiContentDetails) {
            aPlusContent.ApiContentDetails.forEach(item => {
                const asinKey = item.Asins?.toUpperCase() || '';
                const hasAPlus = aplusStateOf(item.status) === 'present';
                aPlusMap.set(asinKey, item.status);
                if (hasAPlus) productsWithAPlus++;
            });
        }

        // Build targeted-in-ads set and count products NOT targeted
        const asinsTargetedInAds = new Set();
        if (sponsoredAdsData?.sponsoredAds && Array.isArray(sponsoredAdsData.sponsoredAds)) {
            sponsoredAdsData.sponsoredAds.forEach(adItem => {
                const asin = (adItem.asin || adItem.ASIN || '').toUpperCase();
                if (asin) asinsTargetedInAds.add(asin);
            });
        }
        const productsNotTargetedInAds = activeProductsCount - asinsTargetedInAds.size;

        // Enrich products (use issueCount from DB - pre-calculated)
        const enrichedProducts = activeProducts.map(product => {
            const asinKey = product.asin?.toUpperCase() || '';
            const reviewData = reviewsMap.get(asinKey) || {};
            const aPlusStatus = aPlusMap.get(asinKey);

            const hasAPlusContent = aplusStateOf(aPlusStatus) === 'present';
            const isTargetedInAds = asinsTargetedInAds.has(asinKey);

            return {
                asin: product.asin,
                sku: product.sku,
                title: product.itemName || reviewData.title || '',
                price: product.price || '0',
                status: product.status || 'Active',
                quantity: product.quantity ?? 0,
                numRatings: reviewData.numRatings || '0',
                starRatings: reviewData.starRatings || '0',
                hasAPlus: hasAPlusContent,
                aPlusStatus: aPlusStatus || 'Not Available',
                hasVideo: reviewData.hasVideo || false,
                image: reviewData.photos?.[0] || null,
                updatedAt: product.updatedAt || null,
                issues: product.issues || [],
                issueCount: product.issueCount || 0, // Pre-calculated in Seller model
                has_b2b_pricing: product.has_b2b_pricing || false,
                isTargetedInAds
            };
        });

        const totalPages = Math.ceil(activeTotalForPagination / limit);
        const hasMore = activeTotalForPagination > limit;

        const elapsed = Date.now() - startTime;
        logger.info(`[v2-initial] Completed in ${elapsed}ms - ${enrichedProducts.length} products`);

        return res.status(200).json(
            new ApiResponse(200, {
                summary: {
                    totalProducts,
                    activeProducts: activeProductsCount,
                    inactiveProducts: inactiveProductsCount,
                    incompleteProducts: incompleteProductsCount,
                    productsWithAPlus,
                    productsWithoutAPlus: activeProductsCount - productsWithAPlus,
                    productsNotTargetedInAds: Math.max(0, productsNotTargetedInAds)
                },
                products: enrichedProducts,
                pagination: {
                    page: 1,
                    limit,
                    totalItems: activeTotalForPagination,
                    totalPages,
                    hasMore
                },
                country: Country,
                region: Region
            }, "Your Products Initial retrieved successfully")
        );

    } catch (error) {
        logger.error("[v2-initial] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Your Products Initial: ${error.message}`)
        );
    }
});

/**
 * Get Your Products by Status (v2 - Optimized)
 * Called when switching to Inactive/Incomplete tabs, or for Load More on any tab.
 * Uses MongoDB aggregation - paginated at DB level.
 * Uses pre-calculated issueCount from Seller model.
 * 
 * Query params:
 * - status: 'Active' | 'Inactive' | 'Incomplete' (required)
 * - page: Page number (default: 1)
 * - limit: Items per page (default: 20, max: 100)
 */
const getYourProductsByStatusV2 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    const status = req.query.status;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));

    if (!status || !['Active', 'Inactive', 'Incomplete'].includes(status)) {
        return res.status(400).json(
            new ApiError(400, 'status query parameter is required and must be Active, Inactive, or Incomplete')
        );
    }

    try {
        logger.info(`[v2] Getting Your Products (status: ${status}) for user ${userId}, page ${page}`);

        const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);

        // Single aggregation with $facet for count + paginated products
        const pipeline = [
            { $match: { User: userObjectId } },
            { $unwind: '$sellerAccount' },
            { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
            { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
            { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
            { $match: { 'sellerAccount.products.status': status } },
            {
                $facet: {
                    count: [{ $count: 'total' }],
                    products: [
                        { $sort: { 'sellerAccount.products.asin': 1 } },
                        { $skip: (page - 1) * limit },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                asin: '$sellerAccount.products.asin',
                                sku: '$sellerAccount.products.sku',
                                itemName: '$sellerAccount.products.itemName',
                                price: '$sellerAccount.products.price',
                                status: '$sellerAccount.products.status',
                                quantity: '$sellerAccount.products.quantity',
                                issues: '$sellerAccount.products.issues',
                                issueCount: '$sellerAccount.products.issueCount',
                                has_b2b_pricing: '$sellerAccount.products.has_b2b_pricing',
                                updatedAt: '$sellerAccount.products.updatedAt'
                            }
                        }
                    ]
                }
            }
        ];

        const [result] = await Seller.aggregate(pipeline);
        const totalItems = result?.count[0]?.total || 0;
        const rawProducts = result?.products || [];

        if (rawProducts.length === 0) {
            return res.status(200).json(
                new ApiResponse(200, {
                    products: [],
                    pagination: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit), hasMore: false },
                    country: Country,
                    region: Region,
                    status
                }, "Your Products retrieved")
            );
        }

        // Collect ASINs for enrichment
        const pageAsins = rawProducts.map(p => p.asin?.toUpperCase()).filter(Boolean);
        const pageAsinSet = new Set(pageAsins);

        // Fetch enrichment data in parallel
        const [productReviews, aPlusContent, sponsoredAdsData] = await Promise.all([
            NumberOfProductReviews.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).select('Products.asin Products.product_num_ratings Products.product_star_ratings Products.product_title Products.product_photos Products.video_url').lean(),
            APlusContent.findOne({
                User: userId,
                region: Region,
                country: Country
            }).sort({ createdAt: -1 }).select('ApiContentDetails.Asins ApiContentDetails.status').lean(),
            getProductWiseSponsoredAdsData(userId, Country, Region).catch(() => null)
        ]);

        // Build maps
        const reviewsMap = new Map();
        if (productReviews?.Products) {
            productReviews.Products.forEach(p => {
                const key = p.asin?.toUpperCase() || '';
                if (pageAsinSet.has(key)) {
                    reviewsMap.set(key, {
                        numRatings: p.product_num_ratings || '0',
                        starRatings: p.product_star_ratings || '0',
                        title: p.product_title || '',
                        photos: p.product_photos || [],
                        hasVideo: Array.isArray(p.video_url) && p.video_url.length > 0
                    });
                }
            });
        }

        const aPlusMap = new Map();
        if (aPlusContent?.ApiContentDetails) {
            aPlusContent.ApiContentDetails.forEach(item => {
                const key = item.Asins?.toUpperCase() || '';
                if (pageAsinSet.has(key)) aPlusMap.set(key, item.status);
            });
        }

        const asinsTargetedInAds = new Set();
        if (sponsoredAdsData?.sponsoredAds) {
            sponsoredAdsData.sponsoredAds.forEach(ad => {
                const asin = (ad.asin || ad.ASIN || '').toUpperCase();
                if (asin) asinsTargetedInAds.add(asin);
            });
        }

        // Enrich products
        const enrichedProducts = rawProducts.map(product => {
            const key = product.asin?.toUpperCase() || '';
            const reviewData = reviewsMap.get(key) || {};
            const aPlusStatus = aPlusMap.get(key);
            const hasAPlus = aplusStateOf(aPlusStatus) === 'present';

            return {
                asin: product.asin,
                sku: product.sku,
                title: product.itemName || reviewData.title || '',
                price: product.price || '0',
                status: product.status || status,
                quantity: product.quantity ?? 0,
                numRatings: reviewData.numRatings || '0',
                starRatings: reviewData.starRatings || '0',
                hasAPlus,
                aPlusStatus: aPlusStatus || 'Not Available',
                hasVideo: reviewData.hasVideo || false,
                image: reviewData.photos?.[0] || null,
                updatedAt: product.updatedAt || null,
                issues: product.issues || [],
                issueCount: product.issueCount || 0,
                has_b2b_pricing: product.has_b2b_pricing || false,
                isTargetedInAds: asinsTargetedInAds.has(key)
            };
        });

        const totalPages = Math.ceil(totalItems / limit);
        const elapsed = Date.now() - startTime;
        logger.info(`[v2] ${status} products completed in ${elapsed}ms`);

        return res.status(200).json(
            new ApiResponse(200, {
                products: enrichedProducts,
                pagination: { page, limit, totalItems, totalPages, hasMore: page < totalPages },
                country: Country,
                region: Region,
                status
            }, "Your Products retrieved")
        );

    } catch (error) {
        logger.error("[v2] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Your Products: ${error.message}`)
        );
    }
});

/**
 * =====================================================================
 * YOUR PRODUCTS V3 - HIGHLY OPTIMIZED ENDPOINTS
 * =====================================================================
 * Separate endpoints for each use case - minimal DB queries, no unnecessary data.
 * 
 * Endpoints:
 * - /your-products-v3/summary - Counts only (for summary boxes)
 * - /your-products-v3/active - Paginated Active products (no A+/Ads columns)
 * - /your-products-v3/inactive - Paginated Inactive products
 * - /your-products-v3/incomplete - Paginated Incomplete products
 * - /your-products-v3/without-aplus - ASINs without A+ content
 * - /your-products-v3/not-targeted-in-ads - ASINs not targeted in ads
 */

const ProductWiseSponsoredAdsItem = require('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js');

/**
 * V3 Summary Endpoint - COUNTS ONLY
 * Returns: totalProducts, activeProducts, inactiveProducts, incompleteProducts, 
 *          productsWithoutAPlus, hasBrandStory
 * 
 * Uses efficient aggregation on Seller + count queries on APlusContent and NumberOfProductReviews
 */
const getYourProductsSummaryV3 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    try {
        logger.info(`[v3-summary] Getting summary for user ${userId}, region ${Region}`);

        const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);

        // Run all count queries in parallel for maximum speed
        const [
            productCounts,
            aPlusData,
            brandStoryData,
            latestAdsItem
        ] = await Promise.all([
            // 1. The marketplace's product rows (asin, status, quantity). Everything below is counted from
            //    them with the one shared definition (shared/productCounts.js), so these boxes can never
            //    disagree with the Dashboard, the sidebar or the reports.
            Seller.aggregate([
                { $match: { User: userObjectId } },
                { $unwind: '$sellerAccount' },
                { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
                { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
                { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
                { $project: { _id: 0, asin: '$sellerAccount.products.asin', status: '$sellerAccount.products.status', quantity: '$sellerAccount.products.quantity' } }
            ]),

            // 2. Get A+ content count - count ASINs with APPROVED/PUBLISHED status
            APlusContent.findOne({
                User: userObjectId,
                country: Country,
                region: Region
            }).sort({ createdAt: -1 }).select('ApiContentDetails').lean(),
            
            // 3. Check if any product has brand story
            NumberOfProductReviews.findOne({
                User: userObjectId,
                country: Country,
                region: Region
            }).sort({ createdAt: -1 }).select('Products.has_brandstory').lean(),
            
            // 5. Get latest ads batch for targeted ASINs
            ProductWiseSponsoredAdsItem.findOne({
                userId: userObjectId,
                country: Country,
                region: Region
            }).sort({ createdAt: -1 }).select('batchId').lean()
        ]);

        // Counts by the one shared definition. The tile numbers below are LISTINGS (their tabs list one
        // row per listing); `products` is the number of distinct products (ASINs).
        const counts = summarizeProducts(productCounts);
        const totalProducts = counts.listings;
        const activeProducts = counts.sellableListings;            // Active with stock ("Sellable")
        const zeroAvailabilityProducts = counts.zeroStockListings; // Active, no stock
        const inactiveProducts = counts.byStatus.inactive;
        const incompleteProducts = counts.byStatus.incomplete;
        const otherProducts = counts.byStatus.other;
        // Sellable PRODUCTS: distinct ASINs with at least one sellable listing.
        const activeProductAsins = [...new Set((productCounts || [])
            .filter((p) => String(p?.status || '').trim().toLowerCase() === 'active' && Number(p?.quantity ?? 0) > 0)
            .map((p) => normalizeAsin(p.asin))
            .filter(Boolean))].map((asin) => ({ asin }));
        const catalogueAsins = new Set((productCounts || []).map((p) => normalizeAsin(p.asin)).filter(Boolean));

        // Count products with A+ (APPROVED or PUBLISHED) - used for summary and for "active without A+" count
        const asinsWithAPlusSet = new Set();
        if (aPlusData?.ApiContentDetails) {
            aPlusData.ApiContentDetails.forEach(item => {
                if (aplusStateOf(item.status) === 'present' && item.Asins) {
                    const key = normalizeAsin(item.Asins);
                    // Only this marketplace's own products (an A+ row for an ASIN not in the catalogue is not one of them).
                    if (catalogueAsins.has(key)) asinsWithAPlusSet.add(key);
                }
            });
        }
        const productsWithAPlus = asinsWithAPlusSet.size;
        // Without A+ count: sellable (Active with qty>0) products only
        const activeAsinsList = (activeProductAsins || []).map(p => (p.asin || '').toUpperCase()).filter(Boolean);
        const productsWithoutAPlus = activeAsinsList.filter(asin => !asinsWithAPlusSet.has(asin)).length;

        // Check if any product has brand story
        let hasBrandStory = false;
        if (brandStoryData?.Products) {
            hasBrandStory = brandStoryData.Products.some(p => p.has_brandstory === true);
        }

        // Calculate "Not Targeted to Ads" count
        let productsNotTargetedInAds = 0;
        const activeAsinsSet = new Set((activeProductAsins || []).map(p => p.asin));
        
        if (latestAdsItem?.batchId && activeAsinsSet.size > 0) {
            // Get distinct ASINs targeted in ads for this batch
            const distinctTargetedAsins = await ProductWiseSponsoredAdsItem.aggregate([
                { $match: { batchId: latestAdsItem.batchId } },
                { $group: { _id: { $toUpper: '$asin' } } },
                { $project: { _id: 0, asin: '$_id' } }
            ]);
            const targetedAsinsSet = new Set(distinctTargetedAsins.map(item => item.asin).filter(Boolean));
            
            // Count active products NOT in targeted set
            productsNotTargetedInAds = [...activeAsinsSet].filter(asin => !targetedAsinsSet.has(asin)).length;
        } else {
            // No ads data - all active products are "not targeted"
            productsNotTargetedInAds = activeAsinsSet.size;
        }

        // Products that SOLD in the marketplace's own data window (the Dashboard's default window), counted
        // as the Dashboard counts them. Left out on any failure: the page then says nothing about sold
        // rather than a wrong 0.
        let soldFields = {};
        try {
            const win = await resolveDefaultDataWindow(userId, Country, Region);
            const soldAsins = await require('../../Services/Finance/FinanceDashboardReadService.js')
                .getSoldAsins({ userId: userObjectId, country: Country, region: Region, startDate: win.startDate, endDate: win.endDate });
            soldFields = {
                soldProducts: soldAsins.length,
                soldNotInListings: soldAsins.filter((a) => !catalogueAsins.has(a)).length,
                soldWindow: { startDate: win.startDate, endDate: win.endDate },
            };
        } catch (soldError) {
            logger.warn('[v3-summary] sold-products count failed; leaving it out', { error: soldError.message });
        }

        const elapsed = Date.now() - startTime;
        logger.info(`[v3-summary] Completed in ${elapsed}ms`);

        return res.status(200).json(
            new ApiResponse(200, {
                summary: {
                    ...soldFields,
                    // Two values, one definition (shared/productCounts.js): products = distinct ASINs,
                    // listings = rows (SKUs). The tile/tab counts below are LISTINGS.
                    products: counts.products,
                    listings: counts.listings,
                    sellableProducts: counts.sellableProducts,
                    otherProducts,
                    totalProducts,
                    activeProducts,
                    inactiveProducts,
                    incompleteProducts,
                    zeroAvailabilityProducts,
                    productsWithAPlus,
                    productsWithoutAPlus,
                    hasBrandStory,
                    productsNotTargetedInAds
                },
                country: Country,
                region: Region
            }, "Summary retrieved successfully")
        );

    } catch (error) {
        logger.error("[v3-summary] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting summary: ${error.message}`)
        );
    }
});

/**
 * Per-ASIN sales for the Your Products v3 tabs, over the same ~30-day window the
 * rest of the page reports on.
 *
 * SOURCE PRECEDENCE, and why it is in this order:
 *
 *  1. DailySkuFinance — the live per-SKU finance collection, summed over the
 *     window. This is the only source that is both current and window-correct,
 *     and it is what the Profitability page reports from, so the two agree.
 *     (EconomicsMetrics used to fill gaps here; it stopped being written in
 *     March 2026, so a gap-fill from it was a months-old figure shown as current.)
 *  2. BuyBoxData — last resort. IMPORTANT: a BuyBox snapshot covers a SINGLE
 *     DAY, so a figure from here is not comparable to the 30-day figures above.
 *     It is returned tagged (see `windowDays`) so the caller can label it rather
 *     than silently mixing a one-day number into a monthly column, which is what
 *     this function used to do.
 *
 * ASINs present in NO source are deliberately left out, so callers still render
 * "—" for genuinely unknown rather than a misleading $0.00.
 *
 * @returns {Promise<Map<string, {amount: number, windowDays: number|null, source: string}>>}
 */
async function buildAsinSalesMap(userId, Region, Country) {
    const salesMap = new Map();
    const set = (asin, amount, source, windowDays) => {
        const key = (asin || '').trim().toUpperCase();
        if (!key || salesMap.has(key)) return false;
        salesMap.set(key, { amount: Number(amount) || 0, source, windowDays });
        return true;
    };

    // 1. Live finance, window-correct.
    let fromFinance = 0;
    try {
        const { getAsinFinanceForWindow, DEFAULT_WINDOW_DAYS } = require('../../Services/Finance/AsinFinanceWindowService.js');
        // The marketplace's own data window (what the Dashboard's default window and the Product Details
        // page use), so one product shows the same sales on every page: Services/Finance/defaultDataWindow.js.
        // No data fetch on record = the default 30 days.
        const dataWindow = await resolveDefaultDataWindow(userId, Country, Region);
        const winStart = dataWindow.tracked ? dataWindow.startDate : null;
        const winEnd = dataWindow.tracked ? dataWindow.endDate : null;
        const windowDays = winStart && winEnd
            ? Math.max(1, Math.round((Date.parse(String(winEnd).slice(0, 10)) - Date.parse(String(winStart).slice(0, 10))) / 86400000) + 1)
            : DEFAULT_WINDOW_DAYS;
        const finance = await getAsinFinanceForWindow(userId, Country, Region, winStart, winEnd);
        Object.entries(finance).forEach(([asin, row]) => {
            if (set(asin, row.sales, 'dailySkuFinance', windowDays)) fromFinance++;
        });
    } catch (financeError) {
        logger.warn('[v3-sales] live finance source failed; falling back', {
            userId, country: Country, region: Region, error: financeError.message
        });
    }

    // 2. BuyBox — single-day, so tagged as such rather than passed off as monthly.
    try {
        const BuyBoxData = require('../../models/MCP/BuyBoxDataModel.js');
        const buyBoxDoc = await BuyBoxData
            .findOne({ User: userId, region: Region, country: Country })
            .sort({ createdAt: -1 })
            .select('asinBuyBoxData')
            .lean();

        let fromBuyBox = 0;
        (buyBoxDoc?.asinBuyBoxData || []).forEach(item => {
            const asin = item.childAsin || item.parentAsin;
            // windowDays 1: a BuyBox snapshot is one day, not the 30 the column implies.
            if (set(asin, item.sales?.amount, 'buyBox', 1)) fromBuyBox++;
        });

        logger.info('[v3-sales] per-ASIN sales sources', {
            userId, country: Country, region: Region,
            fromFinance, fromBuyBox, total: salesMap.size
        });
    } catch (buyBoxError) {
        // Sales is one column — never fail the whole product list over it.
        logger.warn('[v3-sales] BuyBox sales fallback failed; sales may show as "—"', {
            userId, country: Country, region: Region, error: buyBoxError.message
        });
    }

    return salesMap;
}

/**
 * Page tail of a Your Products tab pipeline.
 *  - paged: a $facet holding the total and ONE page (what the tab endpoints have always returned).
 *  - all:   just sort + project, so one pass returns every row. ($facet's output is a single document, capped
 *           at 16 MB, so it cannot carry a 26,000-row account.) `allSort` adds sku as a tiebreaker: several SKUs
 *           can share an ASIN and the paged order is not stable across page boundaries.
 */
const tabTail = ({ all, page, limit, sort, allSort, project, extraFacets = {} }) => (all
    ? [{ $sort: allSort || sort }, { $project: project }]
    : [{
        $facet: {
            count: [{ $count: 'total' }],
            ...extraFacets,
            products: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }, { $project: project }]
        }
    }]);

/** Runs a tab pipeline built with tabTail and returns { totalItems, products, result }. */
const runTabPipeline = async (pipeline, all) => {
    if (all) {
        const rows = await Seller.aggregate(pipeline).allowDiskUse(true);
        return { totalItems: rows.length, products: rows, result: null };
    }
    const [result] = await Seller.aggregate(pipeline);
    return { totalItems: result?.count[0]?.total || 0, products: result?.products || [], result };
};

/** enrichProductsWithFbaInventory over a long list in slices, so one $in never carries tens of thousands of SKUs. */
const enrichFbaInChunks = async (products, opts, size = 1000) => {
    if (products.length <= size) return enrichProductsWithFbaInventory(products, opts);
    const out = [];
    for (let i = 0; i < products.length; i += size) {
        out.push(...await enrichProductsWithFbaInventory(products.slice(i, i + size), opts));
    }
    return out;
};

/**
 * V3 Active Products Endpoint
 * Returns: Paginated Active products with ratings (NO A+ or Ads columns)
 *
 * Query params: page (default 1), limit (default 20)
 */
const buildActiveProductRows = async ({ userId, region: Region, country: Country, page = 1, limit = 20, search = '', all = false }) => {
    const startTime = Date.now();
    const rawSearch = (search || '').toString().trim();
    let effLimit = limit; // an `all` build is one page holding every row
    logger.info(`[v3-active] Getting Active products for user ${userId}, page ${page}`);

    const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = rawSearch ? new RegExp(escapeRegex(rawSearch), 'i') : null;

    // Sellable only: Active with quantity > 0
    const pipeline = [
        { $match: { User: userObjectId } },
        { $unwind: '$sellerAccount' },
        { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
        { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
        { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
        { $match: { 'sellerAccount.products.status': 'Active', $expr: { $gt: [{ $ifNull: ['$sellerAccount.products.quantity', 0] }, 0] } } },
        ...(searchRegex ? [{
            $match: {
                $or: [
                    { 'sellerAccount.products.asin': { $regex: searchRegex } },
                    { 'sellerAccount.products.sku': { $regex: searchRegex } },
                    { 'sellerAccount.products.itemName': { $regex: searchRegex } }
                ]
            }
        }] : []),
        ...tabTail({
            all, page, limit,
            sort: { 'sellerAccount.products.asin': 1 },
            allSort: { 'sellerAccount.products.asin': 1, 'sellerAccount.products.sku': 1 },
            project: {
                _id: 0,
                asin: '$sellerAccount.products.asin',
                sku: '$sellerAccount.products.sku',
                itemName: '$sellerAccount.products.itemName',
                price: '$sellerAccount.products.price',
                status: '$sellerAccount.products.status',
                quantity: '$sellerAccount.products.quantity',
                issueCount: '$sellerAccount.products.issueCount',
                issues: { $ifNull: ['$sellerAccount.products.issues', []] },
                has_b2b_pricing: '$sellerAccount.products.has_b2b_pricing'
            }
        })
    ];

    const { totalItems, products: rawProducts } = await runTabPipeline(pipeline, all);
    if (all) effLimit = Math.max(totalItems, 1);

    if (rawProducts.length === 0) {
        return {
                products: [],
                pagination: { page, limit: effLimit, totalItems, totalPages: 0, hasMore: false },
                country: Country,
                region: Region
            };
    }

    // Collect ASINs for enrichment (ratings only - no A+ or Ads)
    const pageAsins = rawProducts.map(p => p.asin?.toUpperCase()).filter(Boolean);
    const pageAsinSet = new Set(pageAsins);

    // Fetch only ratings data (minimal)
    const productReviews = await NumberOfProductReviews.findOne({
        User: userObjectId,
        country: Country,
        region: Region
    }).sort({ createdAt: -1 }).select('Products.asin Products.product_num_ratings Products.product_star_ratings Products.product_title Products.product_photos').lean();

    // Build reviews map
    const reviewsMap = new Map();
    if (productReviews?.Products) {
        productReviews.Products.forEach(p => {
            const key = p.asin?.toUpperCase() || '';
            if (pageAsinSet.has(key)) {
                reviewsMap.set(key, {
                    numRatings: p.product_num_ratings || '0',
                    starRatings: p.product_star_ratings || '0',
                    title: p.product_title || '',
                    image: p.product_photos?.[0] || null
                });
            }
        });
    }

    // Real sales data: live finance, then a tagged one-day BuyBox figure
    // (see buildAsinSalesMap).
    const salesMap = await buildAsinSalesMap(userId, Region, Country);

    // Fetch precomputed short issue labels (cheap chunked read, not a live recompute -
    // Active products never get real text in sellerAccount.products.issues, only Inactive/
    // Incomplete do, so this is the only real source of short issue detail for this tab)
    const IssuesDataChunks = require('../../models/system/IssuesDataChunksModel.js');
    const { getShortIssueLabels } = require('../../Services/Calculations/RecommendationService.js');
    const productWiseErrorList = await IssuesDataChunks.getFieldData(userId, Country, Region, 'productWiseError');
    const issueDetailMap = new Map();
    productWiseErrorList.forEach(p => {
        const k = (p.asin || '').toUpperCase();
        if (k && pageAsinSet.has(k)) issueDetailMap.set(k, p);
    });

    // Enrich products (NO A+, NO Ads)
    let enrichedProducts = rawProducts.map(product => {
        const key = product.asin?.toUpperCase() || '';
        const reviewData = reviewsMap.get(key) || {};
        const rawIssues = Array.isArray(product.issues) ? product.issues : [];

        return {
        asin: product.asin,
        sku: product.sku,
        title: product.itemName || reviewData.title || '',
        price: product.price || '0',
        status: 'Active',
        quantity: product.quantity ?? 0,
        numRatings: reviewData.numRatings || '0',
        starRatings: reviewData.starRatings || '0',
        image: reviewData.image || null,
        sales: salesMap.has(key) ? salesMap.get(key).amount : null,
        // 1 when the only source was a single-day BuyBox snapshot, so the UI
        // can say so instead of implying a 30-day figure. null = unknown.
        salesWindowDays: salesMap.has(key) ? salesMap.get(key).windowDays : null,
        issues: rawIssues.length > 0 ? rawIssues : getShortIssueLabels(issueDetailMap.get(key)),
        issueCount: product.issueCount || 0,
        has_b2b_pricing: product.has_b2b_pricing || false
    };
    });

    enrichedProducts = await enrichFbaInChunks(enrichedProducts, {
        userId: userObjectId,
        country: Country,
        region: Region,
    });

    const totalPages = Math.ceil(totalItems / effLimit);
    const elapsed = Date.now() - startTime;
    logger.info(`[v3-active] Completed in ${elapsed}ms - ${enrichedProducts.length} products`);

    return {
        products: enrichedProducts,
        pagination: { page, limit: effLimit, totalItems, totalPages, hasMore: page < totalPages },
        country: Country,
        region: Region
    };

};

const getYourProductsActiveV3 = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const rawSearch = (req.query.search || '').toString().trim();

    try {
        const data = await buildActiveProductRows({ userId, region: Region, country: Country, page, limit, search: rawSearch });
        return res.status(200).json(new ApiResponse(200, data, data.products.length === 0 ? "Sellable products retrieved" : "Active products retrieved"));
    } catch (error) {
        logger.error("[v3-active] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Active products: ${error.message}`)
        );
    }
});

/**
 * V3 Inactive Products Endpoint
 * Returns: Paginated Inactive products with issues (from Seller model only)
 */
const getYourProductsInactiveV3 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));

    try {
        logger.info(`[v3-inactive] Getting Inactive products for user ${userId}, page ${page}`);

        const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);

        // Single aggregation with $facet
        const pipeline = [
            { $match: { User: userObjectId } },
            { $unwind: '$sellerAccount' },
            { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
            { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
            { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
            { $match: { 'sellerAccount.products.status': { $regex: /^inactive$/i } } },
            {
                $facet: {
                    count: [{ $count: 'total' }],
                    products: [
                        { $sort: { 'sellerAccount.products.asin': 1 } },
                        { $skip: (page - 1) * limit },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                asin: '$sellerAccount.products.asin',
                                sku: '$sellerAccount.products.sku',
                                itemName: '$sellerAccount.products.itemName',
                                price: '$sellerAccount.products.price',
                                status: '$sellerAccount.products.status',
                                quantity: '$sellerAccount.products.quantity',
                                issues: { $ifNull: ['$sellerAccount.products.issues', []] },
                                has_b2b_pricing: '$sellerAccount.products.has_b2b_pricing'
                            }
                        }
                    ]
                }
            }
        ];

        const [result] = await Seller.aggregate(pipeline);
        const totalItems = result?.count[0]?.total || 0;
        const products = result?.products || [];

        // Map products to response format (no enrichment needed - all data from Seller)
        const responseProducts = products.map(p => ({
            asin: p.asin,
            sku: p.sku,
            title: p.itemName || '',
            price: p.price || '0',
            status: 'Inactive',
            quantity: p.quantity ?? 0,
            issues: Array.isArray(p.issues) ? p.issues : [],
            has_b2b_pricing: p.has_b2b_pricing || false
        }));

        const totalPages = Math.ceil(totalItems / limit);
        const elapsed = Date.now() - startTime;
        logger.info(`[v3-inactive] Completed in ${elapsed}ms - ${responseProducts.length} products`);

        return res.status(200).json(
            new ApiResponse(200, {
                products: responseProducts,
                pagination: { page, limit, totalItems, totalPages, hasMore: page < totalPages },
                country: Country,
                region: Region
            }, "Inactive products retrieved")
        );

    } catch (error) {
        logger.error("[v3-inactive] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Inactive products: ${error.message}`)
        );
    }
});

/**
 * V3 Incomplete Products Endpoint
 * Returns: Paginated Incomplete products with issues (from Seller model only)
 */
const getYourProductsIncompleteV3 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));

    try {
        logger.info(`[v3-incomplete] Getting Incomplete products for user ${userId}, page ${page}`);

        const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);

        // Single aggregation with $facet
        const pipeline = [
            { $match: { User: userObjectId } },
            { $unwind: '$sellerAccount' },
            { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
            { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
            { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
            { $match: { 'sellerAccount.products.status': { $regex: /^incomplete$/i } } },
            {
                $facet: {
                    count: [{ $count: 'total' }],
                    products: [
                        { $sort: { 'sellerAccount.products.asin': 1 } },
                        { $skip: (page - 1) * limit },
                        { $limit: limit },
                        {
                            $project: {
                                _id: 0,
                                asin: '$sellerAccount.products.asin',
                                sku: '$sellerAccount.products.sku',
                                itemName: '$sellerAccount.products.itemName',
                                price: '$sellerAccount.products.price',
                                status: '$sellerAccount.products.status',
                                quantity: '$sellerAccount.products.quantity',
                                issues: { $ifNull: ['$sellerAccount.products.issues', []] },
                                has_b2b_pricing: '$sellerAccount.products.has_b2b_pricing'
                            }
                        }
                    ]
                }
            }
        ];

        const [result] = await Seller.aggregate(pipeline);
        const totalItems = result?.count[0]?.total || 0;
        const products = result?.products || [];

        // Map products to response format
        const responseProducts = products.map(p => ({
            asin: p.asin,
            sku: p.sku,
            title: p.itemName || '',
            price: p.price || '0',
            status: 'Incomplete',
            quantity: p.quantity ?? 0,
            issues: Array.isArray(p.issues) ? p.issues : [],
            has_b2b_pricing: p.has_b2b_pricing || false
        }));

        const totalPages = Math.ceil(totalItems / limit);
        const elapsed = Date.now() - startTime;
        logger.info(`[v3-incomplete] Completed in ${elapsed}ms - ${responseProducts.length} products`);

        return res.status(200).json(
            new ApiResponse(200, {
                products: responseProducts,
                pagination: { page, limit, totalItems, totalPages, hasMore: page < totalPages },
                country: Country,
                region: Region
            }, "Incomplete products retrieved")
        );

    } catch (error) {
        logger.error("[v3-incomplete] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Incomplete products: ${error.message}`)
        );
    }
});

/**
 * V3 Non-Sellable (Inactive + Incomplete) Combined Endpoint
 * Returns: Paginated products that are either Inactive OR Incomplete (combined)
 * Uses single aggregation with $facet for efficiency
 * Note: B2B pricing is NOT fetched for non-sellable products
 */
const buildNonSellableProductRows = async ({ userId, region: Region, country: Country, page = 1, limit = 20, search = '', all = false }) => {
    const startTime = Date.now();
    const rawSearch = (search || '').toString().trim();
    let effLimit = limit; // an `all` build is one page holding every row
    logger.info(`[v3-non-sellable] Getting Non-Sellable (Inactive+Incomplete) products for user ${userId}, page ${page}`);

    const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = rawSearch ? new RegExp(escapeRegex(rawSearch), 'i') : null;

    // Non-sellable: Inactive, Incomplete, or Active with quantity 0 (0 availability)
    const pipeline = [
        { $match: { User: userObjectId } },
        { $unwind: '$sellerAccount' },
        { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
        { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
        { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
        {
            $match: {
                $or: [
                    { 'sellerAccount.products.status': { $regex: /^(inactive|incomplete)$/i } },
                    { 'sellerAccount.products.status': { $regex: /^active$/i }, $expr: { $lte: [{ $ifNull: ['$sellerAccount.products.quantity', 0] }, 0] } }
                ]
            }
        },
        ...(searchRegex ? [{
            $match: {
                $or: [
                    { 'sellerAccount.products.asin': { $regex: searchRegex } },
                    { 'sellerAccount.products.sku': { $regex: searchRegex } },
                    { 'sellerAccount.products.itemName': { $regex: searchRegex } }
                ]
            }
        }] : []),
        ...tabTail({
            all, page, limit,
            sort: { 'sellerAccount.products.status': 1, 'sellerAccount.products.asin': 1 },
            allSort: { 'sellerAccount.products.status': 1, 'sellerAccount.products.asin': 1, 'sellerAccount.products.sku': 1 },
            extraFacets: {
                inactiveCount: [
                    { $match: { 'sellerAccount.products.status': { $regex: /^inactive$/i } } },
                    { $count: 'total' }
                ],
                incompleteCount: [
                    { $match: { 'sellerAccount.products.status': { $regex: /^incomplete$/i } } },
                    { $count: 'total' }
                ],
                zeroAvailabilityCount: [
                    { $match: { 'sellerAccount.products.status': { $regex: /^active$/i }, $expr: { $lte: [{ $ifNull: ['$sellerAccount.products.quantity', 0] }, 0] } } },
                    { $count: 'total' }
                ]
            },
            project: {
                _id: 0,
                asin: '$sellerAccount.products.asin',
                sku: '$sellerAccount.products.sku',
                itemName: '$sellerAccount.products.itemName',
                price: '$sellerAccount.products.price',
                status: '$sellerAccount.products.status',
                quantity: '$sellerAccount.products.quantity',
                issues: { $ifNull: ['$sellerAccount.products.issues', []] }
            }
        })
    ];

    const { totalItems, products, result } = await runTabPipeline(pipeline, all);
    if (all) effLimit = Math.max(totalItems, 1);
    const isZeroAvailabilityRow = (p) => /^active$/i.test(p.status || '') && (p.quantity ?? 0) <= 0;
    const inactiveTotal = all ? products.filter(p => /^inactive$/i.test(p.status || '')).length : (result?.inactiveCount[0]?.total || 0);
    const incompleteTotal = all ? products.filter(p => /^incomplete$/i.test(p.status || '')).length : (result?.incompleteCount[0]?.total || 0);
    const zeroAvailabilityTotal = all ? products.filter(isZeroAvailabilityRow).length : (result?.zeroAvailabilityCount[0]?.total || 0);

    // Fetch real product photos for this page (same pattern as getYourProductsActiveV3)
    const pageAsinSet = new Set(products.map(p => p.asin?.toUpperCase()).filter(Boolean));
    const productReviews = pageAsinSet.size > 0 ? await NumberOfProductReviews.findOne({
        User: userObjectId,
        country: Country,
        region: Region
    }).sort({ createdAt: -1 }).select('Products.asin Products.product_photos').lean() : null;

    const reviewsMap = new Map();
    if (productReviews?.Products) {
        productReviews.Products.forEach(p => {
            const key = p.asin?.toUpperCase() || '';
            if (pageAsinSet.has(key)) {
                reviewsMap.set(key, { image: p.product_photos?.[0] || null });
            }
        });
    }

    // Map products to response format; for Active with qty 0, keep status Active and set issue to "0 availability"
    let responseProducts = products.map(p => {
        const statusLower = (p.status || '').toLowerCase();
        const qty = p.quantity ?? 0;
        const isZeroAvailability = statusLower === 'active' && qty <= 0;
        const issues = isZeroAvailability ? ['This product has 0 availability (out of stock).'] : (Array.isArray(p.issues) ? p.issues : []);
        const reviewData = reviewsMap.get(p.asin?.toUpperCase()) || {};
        return {
        asin: p.asin,
        sku: p.sku,
        title: p.itemName || '',
        price: p.price || '0',
        status: statusLower === 'inactive' ? 'Inactive' : statusLower === 'incomplete' ? 'Incomplete' : 'Active',
        quantity: qty,
        image: reviewData.image || null,
        issues
    };
    });

    responseProducts = await enrichFbaInChunks(responseProducts, {
        userId: userObjectId,
        country: Country,
        region: Region,
    });

    const totalPages = Math.ceil(totalItems / effLimit);
    const elapsed = Date.now() - startTime;
    logger.info(`[v3-non-sellable] Completed in ${elapsed}ms - ${responseProducts.length} products (${inactiveTotal} inactive, ${incompleteTotal} incomplete, ${zeroAvailabilityTotal} 0 availability)`);

    return {
        products: responseProducts,
        pagination: { page, limit: effLimit, totalItems, totalPages, hasMore: page < totalPages },
        counts: { inactive: inactiveTotal, incomplete: incompleteTotal, zeroAvailability: zeroAvailabilityTotal },
        country: Country,
        region: Region
    };

};

const getYourProductsNonSellableV3 = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const rawSearch = (req.query.search || '').toString().trim();

    try {
        const data = await buildNonSellableProductRows({ userId, region: Region, country: Country, page, limit, search: rawSearch });
        return res.status(200).json(new ApiResponse(200, data, "Non-Sellable products retrieved"));
    } catch (error) {
        logger.error("[v3-non-sellable] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting Non-Sellable products: ${error.message}`)
        );
    }
});

/**
 * V3 Without A+ Content Endpoint
 * Returns: Paginated Active products that DON'T have A+ content (APPROVED/PUBLISHED)
 * 
 * Logic: Get Active products from Seller, exclude ASINs with A+ from APlusContent.
 */
const buildWithoutAPlusProductRows = async ({ userId, region: Region, country: Country, page = 1, limit = 20, search = '', all = false }) => {
    const startTime = Date.now();
    const rawSearch = (search || '').toString().trim();
    let effLimit = limit; // an `all` build is one page holding every row
    logger.info(`[v3-without-aplus] Getting products without A+ for user ${userId}, page ${page}`);

    const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = rawSearch ? new RegExp(escapeRegex(rawSearch), 'i') : null;

    // Get all ASINs with A+ (APPROVED or PUBLISHED)
    const aPlusDoc = await APlusContent.findOne({
        User: userObjectId,
        country: Country,
        region: Region
    }).sort({ createdAt: -1 }).select('ApiContentDetails').lean();

    const asinsWithAPlus = new Set();
    if (aPlusDoc?.ApiContentDetails) {
        aPlusDoc.ApiContentDetails.forEach(item => {
            if (aplusStateOf(item.status) === 'present') {
                asinsWithAPlus.add(item.Asins?.toUpperCase() || '');
            }
        });
    }

    // Get products that are NOT in the A+ set
    // We use aggregation to filter products whose ASIN is NOT in the A+ set
    const asinsWithAPlusList = Array.from(asinsWithAPlus);

    const pipeline = [
        { $match: { User: userObjectId } },
        { $unwind: '$sellerAccount' },
        { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
        { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
        { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
        // Sellable listings only (Active, with stock): the same population as the summary's
        // "without A+" / "not targeted" product counts (shared/productCounts.js).
        { $match: { 'sellerAccount.products.status': { $regex: /^active$/i }, $expr: { $gt: [{ $ifNull: ['$sellerAccount.products.quantity', 0] }, 0] } } },
        // Filter out products with A+ content
        {
            $match: {
                $expr: {
                    $not: {
                        $in: [{ $toUpper: '$sellerAccount.products.asin' }, asinsWithAPlusList]
                    }
                }
            }
        },
        ...(searchRegex ? [{
            $match: {
                $or: [
                    { 'sellerAccount.products.asin': { $regex: searchRegex } },
                    { 'sellerAccount.products.sku': { $regex: searchRegex } },
                    { 'sellerAccount.products.itemName': { $regex: searchRegex } }
                ]
            }
        }] : []),
        // One row per PRODUCT (ASIN): A+ content and ad targeting belong to the product, not to a
        // listing, so the rows, the tab count and the summary all count the same distinct products.
        {
            $group: {
                _id: { $toUpper: '$sellerAccount.products.asin' },
                asin: { $first: '$sellerAccount.products.asin' },
                sku: { $first: '$sellerAccount.products.sku' },
                skus: { $push: '$sellerAccount.products.sku' },
                itemName: { $first: '$sellerAccount.products.itemName' },
                price: { $first: '$sellerAccount.products.price' },
                status: { $first: '$sellerAccount.products.status' },
                quantity: { $sum: { $ifNull: ['$sellerAccount.products.quantity', 0] } },
                issueCount: { $first: '$sellerAccount.products.issueCount' },
                issues: { $first: { $ifNull: ['$sellerAccount.products.issues', []] } }
            }
        },
        ...tabTail({ all, page, limit, sort: { _id: 1 }, project: { _id: 0, asin: 1, sku: 1, skus: 1, itemName: 1, price: 1, status: 1, quantity: 1, issueCount: 1, issues: 1 } })
    ];

    const { totalItems, products } = await runTabPipeline(pipeline, all);
    if (all) effLimit = Math.max(totalItems, 1);

    // Fetch real product photos for this page (same pattern as getYourProductsActiveV3)
    const pageAsinSet = new Set(products.map(p => p.asin?.toUpperCase()).filter(Boolean));
    const productReviews = pageAsinSet.size > 0 ? await NumberOfProductReviews.findOne({
        User: userObjectId,
        country: Country,
        region: Region
    }).sort({ createdAt: -1 }).select('Products.asin Products.product_photos').lean() : null;

    const reviewsMap = new Map();
    if (productReviews?.Products) {
        productReviews.Products.forEach(p => {
            const key = p.asin?.toUpperCase() || '';
            if (pageAsinSet.has(key)) {
                reviewsMap.set(key, { image: p.product_photos?.[0] || null });
            }
        });
    }

    // Real sales data: live finance, then a tagged one-day BuyBox figure
    // (see buildAsinSalesMap).
    const salesMap = await buildAsinSalesMap(userId, Region, Country);

    // Fetch precomputed short issue labels (cheap chunked read, not a live recompute -
    // these are Active products, so sellerAccount.products.issues is never populated for
    // them; the precomputed productWiseError snapshot is the only real source of detail)
    const IssuesDataChunks = require('../../models/system/IssuesDataChunksModel.js');
    const { getShortIssueLabels } = require('../../Services/Calculations/RecommendationService.js');
    const productWiseErrorList = await IssuesDataChunks.getFieldData(userId, Country, Region, 'productWiseError');
    const issueDetailMap = new Map();
    productWiseErrorList.forEach(p => {
        const k = (p.asin || '').toUpperCase();
        if (k && pageAsinSet.has(k)) issueDetailMap.set(k, p);
    });

    // Map to response format
    const responseProducts = products.map(p => {
        const key = p.asin?.toUpperCase() || '';
        const rawIssues = Array.isArray(p.issues) ? p.issues : [];
        return {
        asin: p.asin,
        sku: p.sku,
        title: p.itemName || '',
        price: p.price || '0',
        status: p.status || 'Active',
        quantity: p.quantity ?? 0,
        image: reviewsMap.get(key)?.image || null,
        sales: salesMap.has(key) ? salesMap.get(key).amount : null,
        // 1 when the only source was a single-day BuyBox snapshot, so the UI
        // can say so instead of implying a 30-day figure. null = unknown.
        salesWindowDays: salesMap.has(key) ? salesMap.get(key).windowDays : null,
        issues: rawIssues.length > 0 ? rawIssues : getShortIssueLabels(issueDetailMap.get(key)),
        issueCount: p.issueCount || 0,
        hasAPlus: false
    };
    });

    const totalPages = Math.ceil(totalItems / effLimit);
    const elapsed = Date.now() - startTime;
    logger.info(`[v3-without-aplus] Completed in ${elapsed}ms - ${responseProducts.length} products`);

    return {
        products: responseProducts,
        pagination: { page, limit: effLimit, totalItems, totalPages, hasMore: page < totalPages },
        country: Country,
        region: Region
    };

};

const getYourProductsWithoutAPlusV3 = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const rawSearch = (req.query.search || '').toString().trim();

    try {
        const data = await buildWithoutAPlusProductRows({ userId, region: Region, country: Country, page, limit, search: rawSearch });
        return res.status(200).json(new ApiResponse(200, data, "Products without A+ retrieved"));
    } catch (error) {
        logger.error("[v3-without-aplus] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting products without A+: ${error.message}`)
        );
    }
});

/**
 * V3 Not Targeted In Ads Endpoint
 * Returns: Paginated products that are NOT targeted in any ads campaign
 * 
 * Logic: Get distinct ASINs from ProductWiseSponsoredAdsItem, subtract from all products
 */
const buildNotTargetedProductRows = async ({ userId, region: Region, country: Country, page = 1, limit = 20, search = '', all = false }) => {
    const startTime = Date.now();
    const rawSearch = (search || '').toString().trim();
    let effLimit = limit; // an `all` build is one page holding every row
    logger.info(`[v3-not-targeted] Getting products not targeted in ads for user ${userId}, page ${page}`);

    const userObjectId = require('mongoose').Types.ObjectId.createFromHexString(userId);
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = rawSearch ? new RegExp(escapeRegex(rawSearch), 'i') : null;

    // Get distinct ASINs targeted in ads (latest batch only)
    // First find latest batchId
    const latestItem = await ProductWiseSponsoredAdsItem.findOne({
        userId: userObjectId,
        country: Country,
        region: Region
    }).sort({ createdAt: -1 }).select('batchId').lean();

    const asinsTargetedInAds = new Set();
    if (latestItem?.batchId) {
        // Get distinct ASINs for this batch using aggregation
        const distinctAsins = await ProductWiseSponsoredAdsItem.aggregate([
            { $match: { batchId: latestItem.batchId } },
            { $group: { _id: { $toUpper: '$asin' } } },
            { $project: { _id: 0, asin: '$_id' } }
        ]);
        distinctAsins.forEach(item => {
            if (item.asin) asinsTargetedInAds.add(item.asin);
        });
    }

    const asinsTargetedList = Array.from(asinsTargetedInAds);

    // Get products that are NOT targeted in ads
    const pipeline = [
        { $match: { User: userObjectId } },
        { $unwind: '$sellerAccount' },
        { $match: { 'sellerAccount.region': Region, 'sellerAccount.country': Country } },
        { $limit: 1 }, // one account per marketplace (some sellers hold a duplicate entry): the first, as everywhere else
        { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
        // Sellable listings only (Active, with stock): the same population as the summary's
        // "without A+" / "not targeted" product counts (shared/productCounts.js).
        { $match: { 'sellerAccount.products.status': { $regex: /^active$/i }, $expr: { $gt: [{ $ifNull: ['$sellerAccount.products.quantity', 0] }, 0] } } },
        // Filter out products that ARE targeted
        {
            $match: {
                $expr: {
                    $not: {
                        $in: [{ $toUpper: '$sellerAccount.products.asin' }, asinsTargetedList]
                    }
                }
            }
        },
        ...(searchRegex ? [{
            $match: {
                $or: [
                    { 'sellerAccount.products.asin': { $regex: searchRegex } },
                    { 'sellerAccount.products.sku': { $regex: searchRegex } },
                    { 'sellerAccount.products.itemName': { $regex: searchRegex } }
                ]
            }
        }] : []),
        // One row per PRODUCT (ASIN): A+ content and ad targeting belong to the product, not to a
        // listing, so the rows, the tab count and the summary all count the same distinct products.
        {
            $group: {
                _id: { $toUpper: '$sellerAccount.products.asin' },
                asin: { $first: '$sellerAccount.products.asin' },
                sku: { $first: '$sellerAccount.products.sku' },
                skus: { $push: '$sellerAccount.products.sku' },
                itemName: { $first: '$sellerAccount.products.itemName' },
                price: { $first: '$sellerAccount.products.price' },
                status: { $first: '$sellerAccount.products.status' },
                quantity: { $sum: { $ifNull: ['$sellerAccount.products.quantity', 0] } },
                issueCount: { $first: '$sellerAccount.products.issueCount' },
                issues: { $first: { $ifNull: ['$sellerAccount.products.issues', []] } }
            }
        },
        ...tabTail({ all, page, limit, sort: { _id: 1 }, project: { _id: 0, asin: 1, sku: 1, skus: 1, itemName: 1, price: 1, status: 1, quantity: 1, issueCount: 1, issues: 1 } })
    ];

    const { totalItems, products } = await runTabPipeline(pipeline, all);
    if (all) effLimit = Math.max(totalItems, 1);

    // Fetch real product photos for this page (same pattern as getYourProductsActiveV3)
    const pageAsinSet = new Set(products.map(p => p.asin?.toUpperCase()).filter(Boolean));
    const productReviews = pageAsinSet.size > 0 ? await NumberOfProductReviews.findOne({
        User: userObjectId,
        country: Country,
        region: Region
    }).sort({ createdAt: -1 }).select('Products.asin Products.product_photos').lean() : null;

    const reviewsMap = new Map();
    if (productReviews?.Products) {
        productReviews.Products.forEach(p => {
            const key = p.asin?.toUpperCase() || '';
            if (pageAsinSet.has(key)) {
                reviewsMap.set(key, { image: p.product_photos?.[0] || null });
            }
        });
    }

    // Real sales data: live finance, then a tagged one-day BuyBox figure
    // (see buildAsinSalesMap).
    const salesMap = await buildAsinSalesMap(userId, Region, Country);

    // Fetch precomputed short issue labels (cheap chunked read, not a live recompute -
    // these are Active products, so sellerAccount.products.issues is never populated for
    // them; the precomputed productWiseError snapshot is the only real source of detail)
    const IssuesDataChunks = require('../../models/system/IssuesDataChunksModel.js');
    const { getShortIssueLabels } = require('../../Services/Calculations/RecommendationService.js');
    const productWiseErrorList = await IssuesDataChunks.getFieldData(userId, Country, Region, 'productWiseError');
    const issueDetailMap = new Map();
    productWiseErrorList.forEach(p => {
        const k = (p.asin || '').toUpperCase();
        if (k && pageAsinSet.has(k)) issueDetailMap.set(k, p);
    });

    // Map to response format
    const responseProducts = products.map(p => {
        const key = p.asin?.toUpperCase() || '';
        const rawIssues = Array.isArray(p.issues) ? p.issues : [];
        return {
        asin: p.asin,
        sku: p.sku,
        title: p.itemName || '',
        price: p.price || '0',
        status: p.status || 'Active',
        quantity: p.quantity ?? 0,
        image: reviewsMap.get(key)?.image || null,
        sales: salesMap.has(key) ? salesMap.get(key).amount : null,
        // 1 when the only source was a single-day BuyBox snapshot, so the UI
        // can say so instead of implying a 30-day figure. null = unknown.
        salesWindowDays: salesMap.has(key) ? salesMap.get(key).windowDays : null,
        issues: rawIssues.length > 0 ? rawIssues : getShortIssueLabels(issueDetailMap.get(key)),
        issueCount: p.issueCount || 0,
        isTargetedInAds: false
    };
    });

    const totalPages = Math.ceil(totalItems / effLimit);
    const elapsed = Date.now() - startTime;
    logger.info(`[v3-not-targeted] Completed in ${elapsed}ms - ${responseProducts.length} products`);

    return {
        products: responseProducts,
        pagination: { page, limit: effLimit, totalItems, totalPages, hasMore: page < totalPages },
        country: Country,
        region: Region
    };

};

const getYourProductsNotTargetedInAdsV3 = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const rawSearch = (req.query.search || '').toString().trim();

    try {
        const data = await buildNotTargetedProductRows({ userId, region: Region, country: Country, page, limit, search: rawSearch });
        return res.status(200).json(new ApiResponse(200, data, "Products not targeted in ads retrieved"));
    } catch (error) {
        logger.error("[v3-not-targeted] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting products not targeted in ads: ${error.message}`)
        );
    }
});

/**
 * V3 Optimization Products Endpoint - SELF-CONTAINED
 * 
 * Uses OptimizationService which is completely self-contained:
 * - Fetches ALL active products + performance/profitability data in parallel
 * - Generates recommendations in the backend (no frontend dependency)
 * - Paginates after enrichment for consistent results
 * 
 * Performance: ~90% faster than issues-by-product endpoint
 */
const getOptimizationProductsV3 = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const search = (req.query.search || '').toString().trim();

    try {
        const { getOptimizationProducts } = require('../../Services/Calculations/OptimizationService.js');
        
        const result = await getOptimizationProducts(userId, Region, Country, { page, limit, search });

        return res.status(200).json(
            new ApiResponse(200, result, "Optimization products retrieved")
        );

    } catch (error) {
        logger.error("[v3-optimization] Error:", error);
        return res.status(500).json(
            new ApiError(500, `Error getting optimization products: ${error.message}`)
        );
    }
});

/**
 * PHASE 1: Instant data - precomputed counts (~50ms)
 * Returns: error counts, product counts, date range
 */
const getDashboardPhase1 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }

    try {
        const { getDashboardPhase1: fetchPhase1 } = require('../../Services/Calculations/DashboardSummaryService.js');
        const result = await fetchPhase1(userId, Country, Region);
        
        if (!result.success) {
            return res.status(500).json(
                new ApiError(500, result.error || 'Failed to get dashboard phase 1')
            );
        }

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Dashboard Phase 1 total time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, { dashboardData: result.data }, "Dashboard phase 1 retrieved")
        );
    } catch (error) {
        logger.error("Error in getDashboardPhase1:", { message: error.message, stack: error.stack });
        return res.status(500).json(
            new ApiError(500, `Error getting dashboard phase 1: ${error.message}`)
        );
    }
});

/**
 * PHASE 2: Core metrics (~150ms)
 * Returns: sales totals, account health, finance summary, PPC summary
 */
const getDashboardPhase2 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }

    try {
        const { getDashboardPhase2: fetchPhase2 } = require('../../Services/Calculations/DashboardSummaryService.js');
        const result = await fetchPhase2(userId, Country, Region);
        
        if (!result.success) {
            return res.status(500).json(
                new ApiError(500, result.error || 'Failed to get dashboard phase 2')
            );
        }

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Dashboard Phase 2 total time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, { dashboardData: result.data }, "Dashboard phase 2 retrieved")
        );
    } catch (error) {
        logger.error("Error in getDashboardPhase2:", { message: error.message, stack: error.stack });
        return res.status(500).json(
            new ApiError(500, `Error getting dashboard phase 2: ${error.message}`)
        );
    }
});

/**
 * The account's products as a light list (asin, sku, name, status, brand, price) for name
 * lookups on Tasks and Profitability. Replaces the full product array phase 3 used to send.
 */
const getProductCatalog = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }

    try {
        const { getProductCatalog: loadCatalog } = require('../../Services/Calculations/ProductCatalogService.js');
        const products = await loadCatalog(userId, Country, Region);
        return res.status(200).json(
            new ApiResponse(200, { products }, "Product catalog retrieved")
        );
    } catch (error) {
        logger.error("Error in getProductCatalog:", { message: error.message, stack: error.stack });
        return res.status(500).json(
            new ApiError(500, `Error getting product catalog: ${error.message}`)
        );
    }
});

/**
 * Names/SKUs for the given ASINs only (body: { asins: [...] }, up to 1000), so a page loads names
 * for the rows it shows instead of every product.
 */
const lookupProductCatalog = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    const asins = req.body?.asins;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }
    if (!Array.isArray(asins)) {
        return res.status(400).json(new ApiError(400, 'asins must be an array'));
    }

    try {
        const { getProductCatalog: loadCatalog } = require('../../Services/Calculations/ProductCatalogService.js');
        const products = await loadCatalog(userId, Country, Region, { asins });
        return res.status(200).json(
            new ApiResponse(200, { products }, "Product names retrieved")
        );
    } catch (error) {
        logger.error("Error in lookupProductCatalog:", { message: error.message, stack: error.stack });
        return res.status(500).json(
            new ApiError(500, `Error looking up products: ${error.message}`)
        );
    }
});

/**
 * PHASE 3: Charts (date-wise sales and PPC cost series only)
 */
const getDashboardPhase3 = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;

    if (!userId || !Country || !Region) {
        return res.status(400).json(
            new ApiError(400, 'User ID, country, and region are required')
        );
    }

    try {
        const { getDashboardPhase3: fetchPhase3 } = require('../../Services/Calculations/DashboardSummaryService.js');
        const result = await fetchPhase3(userId, Country, Region);
        
        if (!result.success) {
            return res.status(500).json(
                new ApiError(500, result.error || 'Failed to get dashboard phase 3')
            );
        }

        const totalTime = Date.now() - startTime;
        logger.info(`[PERF] Dashboard Phase 3 total time: ${totalTime}ms`);

        return res.status(200).json(
            new ApiResponse(200, { dashboardData: result.data }, "Dashboard phase 3 retrieved")
        );
    } catch (error) {
        logger.error("Error in getDashboardPhase3:", { message: error.message, stack: error.stack });
        return res.status(500).json(
            new ApiError(500, `Error getting dashboard phase 3: ${error.message}`)
        );
    }
});

/**
 * The PPC Dashboard's keyword performance rows (moved out of dashboard phase 3, unchanged).
 * GET /api/pagewise/ads-keywords-performance → { adsKeywordsPerformanceData: [...] }
 */
const getAdsKeywordsPerformance = asyncHandler(async (req, res) => {
    const startTime = Date.now();
    const userId = req.userId;
    const Region = req.region;
    const Country = req.country;
    if (!userId || !Country || !Region) {
        return res.status(400).json(new ApiError(400, 'User ID, country, and region are required'));
    }
    try {
        const { getAdsKeywordsPerformance: fetchKeywords } = require('../../Services/Calculations/DashboardSummaryService.js');
        const rows = await fetchKeywords(userId, Country, Region);
        logger.info(`[PERF] Ads keywords performance: ${rows.length} rows in ${Date.now() - startTime}ms`);
        return res.status(200).json(
            new ApiResponse(200, { adsKeywordsPerformanceData: rows }, 'Ads keywords performance retrieved')
        );
    } catch (error) {
        logger.error('Error in getAdsKeywordsPerformance:', { message: error.message, stack: error.stack });
        return res.status(500).json(new ApiError(500, `Error getting keyword performance: ${error.message}`));
    }
});

module.exports = {
    getAdsKeywordsPerformance,
    getFeesAtRisk,
    getLeadTime,
    setLeadTime,
    confirmListingChanges,
    approveTaskActions,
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
    buildActiveProductRows,
    buildNonSellableProductRows,
    buildWithoutAPlusProductRows,
    buildNotTargetedProductRows,
    getYourProductsActiveV3,
    // Exported for tests: the sales-source precedence is the thing worth pinning down.
    buildAsinSalesMap,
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
    // Phased profitability endpoints (parallel loading)
    getProfitabilityMetrics,
    getProfitabilityChart,
    getProfitabilityTable,
    // Profitability issues endpoints
    getProfitabilityIssues,
    getProfitabilityIssuesSummary
};
