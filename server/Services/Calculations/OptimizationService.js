/**
 * OptimizationService.js
 *
 * Self-contained service for the Optimization tab.
 * Fetches all required data, computes WoW comparison for trend scenarios,
 * and generates scenario-based recommendations via ScenarioRecommendationService.
 *
 * Data sources:
 * - Seller model: Active products (asin, sku, name)
 * - BuyBoxData: Sessions, pageViews, conversionRate
 * - EconomicsMetrics: Sales, grossProfit, fees
 * - ProductWiseSponsoredAds: PPC spend, ACOS
 * - ProductPerformanceComparisonService: WoW trend data
 */

const logger = require('../../utils/Logger.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const mongoose = require('mongoose');
const { aggregateProductPerformance, enrichProductsWithPerformance } = require('./ProductPerformanceService.js');
const { resolveAsinFinance } = require('../Finance/AsinFinanceWindowService.js');
const { evaluateScenarios, buildMetrics } = require('./ScenarioRecommendationService.js');
const { fetchAndEnrichWithComparison } = require('./ProductPerformanceComparisonService.js');

/**
 * Build profitability map from Economics data.
 * Handles both standard accounts (embedded asinWiseSales) and big accounts (separate collection).
 *
 * @param {Object} economicsData - Economics metrics document
 * @returns {Promise<Map>} Map of ASIN -> profitability metrics
 */
const buildProfitabilityMap = async (economicsData) => {
    const profitabilityMap = new Map();
    
    const isBigAccount = economicsData?.isBig === true;
    
    if (isBigAccount && economicsData?._id) {
        // Big accounts: Use optimized DB aggregation
        const AsinWiseSalesForBigAccounts = require('../../models/MCP/AsinWiseSalesForBigAccountsModel.js');
        return await AsinWiseSalesForBigAccounts.getProfitabilityMapByMetricsId(economicsData._id);
    }
    
    // Standard accounts: use embedded asinWiseSales
    const asinWiseSales = economicsData?.asinWiseSales || [];
    asinWiseSales.forEach(item => {
        const asin = (item.asin || '').trim();
        if (!asin) return;
        
        // Aggregate values for same ASIN across dates
        const existing = profitabilityMap.get(asin);
        if (existing) {
            existing.sales += item.sales?.amount || 0;
            existing.grossProfit += item.grossProfit?.amount || 0;
            existing.ads += item.ppcSpent?.amount || 0;
            existing.amzFee += item.amazonFees?.amount || 0;
            existing.fbaFees += item.fbaFees?.amount || 0;
            existing.storageFees += item.storageFees?.amount || 0;
            existing.totalFees += item.totalFees?.amount || 0;
            existing.unitsSold += item.unitsSold || 0;
            existing.refunds += item.refunds?.amount || 0;
        } else {
            profitabilityMap.set(asin, {
                asin,
                sales: item.sales?.amount || 0,
                grossProfit: item.grossProfit?.amount || 0,
                ads: item.ppcSpent?.amount || 0,
                amzFee: item.amazonFees?.amount || 0,
                fbaFees: item.fbaFees?.amount || 0,
                storageFees: item.storageFees?.amount || 0,
                totalFees: item.totalFees?.amount || 0,
                unitsSold: item.unitsSold || 0,
                refunds: item.refunds?.amount || 0
            });
        }
    });
    
    return profitabilityMap;
};

/**
 * Profitability map (same keys as buildProfitabilityMap) from a resolved per-ASIN
 * finance map (resolveAsinFinance, DailySkuFinance source).
 *
 * `ads` is deliberately ABSENT: DailySkuFinance has no per-ASIN ad spend, and
 * ScenarioRecommendationService.buildMetrics reads `profitability.ads ?? performance.ppcSpend`,
 * so leaving it out makes the scenarios use Ads API spend instead of a fake $0.
 *
 * @param {Object} asinPpcSales - { asin: { sales, unitsSold, totalFees, amazonFees, fbaFees, storageFees, grossProfit } }
 * @returns {Map}
 */
const buildProfitabilityMapFromFinance = (asinPpcSales) => {
    const profitabilityMap = new Map();
    Object.entries(asinPpcSales || {}).forEach(([rawAsin, d]) => {
        const asin = (rawAsin || '').trim();
        if (!asin || !d) return;
        profitabilityMap.set(asin, {
            asin,
            sales: d.sales || 0,
            grossProfit: d.grossProfit || 0,
            amzFee: d.amazonFees || 0,
            fbaFees: d.fbaFees || 0,
            storageFees: d.storageFees || 0,
            totalFees: d.totalFees || 0,
            unitsSold: d.unitsSold || 0,
            refunds: 0
        });
    });
    return profitabilityMap;
};

/**
 * Get all optimization products with recommendations
 * Self-contained: fetches all required data and computes recommendations
 * 
 * @param {string} userId - User ID
 * @param {string} region - Region code
 * @param {string} country - Country code
 * @param {Object} options - Options { page, limit, search }
 * @returns {Promise<Object>} { products, pagination, currency }
 */
const getOptimizationProducts = async (userId, region, country, options = {}) => {
    const startTime = Date.now();
    // options.all: one pass returning every row (the background export). The paged calls recompute the whole
    // enrichment for each page and keep 100 rows, which is what made a full export take ~35 minutes.
    const all = options.all === true;
    const page = all ? 1 : Math.max(1, parseInt(options.page) || 1);
    const limit = all ? Number.MAX_SAFE_INTEGER : Math.min(100, Math.max(1, parseInt(options.limit) || 20));
    const rawSearch = (options.search || '').toString().trim();
    
    logger.info(`[OptimizationService] Starting for user ${userId}, ${all ? 'all rows' : `page ${page}, limit ${limit}`}`);
    
    const userObjectId = mongoose.Types.ObjectId.createFromHexString(userId);
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = rawSearch ? new RegExp(escapeRegex(rawSearch), 'i') : null;
    
    // Import required models and services
    const BuyBoxData = require('../../models/MCP/BuyBoxDataModel.js');
    const EconomicsMetrics = require('../../models/MCP/EconomicsMetricsModel.js');
    const { getProductWiseSponsoredAdsData } = require('../../Services/amazon-ads/ProductWiseSponsoredAdsService.js');
    
    // Step 1: Fetch all data in parallel
    const [allProductsResult, buyBoxData, economicsData, sponsoredAdsData] = await Promise.all([
        // Get ALL active products (no pagination at DB level - we paginate after enrichment)
        Seller.aggregate([
            { $match: { User: userObjectId } },
            { $unwind: '$sellerAccount' },
            // This marketplace only: country AND region (US and CA share a region).
            { $match: { 'sellerAccount.region': region, 'sellerAccount.country': country } },
            { $limit: 1 }, // one account per marketplace (duplicate entries exist): the first, as everywhere else
            { $unwind: { path: '$sellerAccount.products', preserveNullAndEmptyArrays: false } },
            { $match: { 'sellerAccount.products.status': { $regex: /^active$/i } } },
            ...(searchRegex ? [{
                $match: {
                    $or: [
                        { 'sellerAccount.products.asin': { $regex: searchRegex } },
                        { 'sellerAccount.products.sku': { $regex: searchRegex } },
                        { 'sellerAccount.products.itemName': { $regex: searchRegex } }
                    ]
                }
            }] : []),
            { $sort: { 'sellerAccount.products.asin': 1 } },
            {
                $project: {
                    _id: 0,
                    asin: '$sellerAccount.products.asin',
                    sku: '$sellerAccount.products.sku',
                    name: '$sellerAccount.products.itemName',
                    status: '$sellerAccount.products.status'
                }
            }
        ]),
        BuyBoxData.findLatest(userId, region, country),
        EconomicsMetrics.findLatest(userId, region, country),
        getProductWiseSponsoredAdsData(userId, country, region)
    ]);
    
    const allProducts = allProductsResult || [];
    const totalItems = allProducts.length;
    
    logger.info(`[OptimizationService] Fetched ${totalItems} active products`);
    
    // Step 2: Extract sponsored ads array (handle different response formats)
    let sponsoredAdsArray = [];
    if (sponsoredAdsData?.sponsoredAds && Array.isArray(sponsoredAdsData.sponsoredAds)) {
        sponsoredAdsArray = sponsoredAdsData.sponsoredAds;
    } else if (sponsoredAdsData?.Items && Array.isArray(sponsoredAdsData.Items)) {
        sponsoredAdsArray = sponsoredAdsData.Items;
    } else if (Array.isArray(sponsoredAdsData)) {
        sponsoredAdsArray = sponsoredAdsData;
    }
    
    // Step 3: ASIN-wise sales/units via the shared rule (resolveAsinFinance): a stale
    // EconomicsMetrics map is dropped and live DailySkuFinance takes over, so the
    // scenarios are judged on current sales, the same figures the dashboard uses.
    const resolvedFinance = await resolveAsinFinance({ economicsMetrics: economicsData, userId, country, region });
    const economicsAsinSalesOverride = resolvedFinance.asinPpcSales;

    // Step 3b: Use ProductPerformanceService for consistent performance data format
    // Pass economics override so sales/units match profitability (including big accounts).
    const performanceMap = aggregateProductPerformance({
        productList: allProducts,
        buyBoxData: buyBoxData,
        productWiseSponsoredAds: sponsoredAdsArray,
        economicsMetrics: economicsData,
        economicsAsinSalesOverride
    });
    
    // Step 4: Build profitability map (for detailed profitability metrics beyond basic sales)
    // Only a FRESH EconomicsMetrics doc is read directly; otherwise the map comes from
    // the resolved live finance (buildProfitabilityMap would re-read the stale doc).
    const profitabilityMap = resolvedFinance.source === 'economicsMetrics'
        ? await buildProfitabilityMap(economicsData)
        : buildProfitabilityMapFromFinance(resolvedFinance.asinPpcSales);
    
    logger.info(`[OptimizationService] Built maps - performance: ${performanceMap.size} ASINs, profitability: ${profitabilityMap.size} ASINs`);
    
    // Step 5: Determine currency from economics data
    const currency = economicsData?.asinWiseSales?.[0]?.sales?.currencyCode || 
                     economicsData?.currency || 
                     '$';
    
    // Step 6: Enrich products with performance using the existing service
    const productsWithPerformance = enrichProductsWithPerformance(allProducts, performanceMap);

    // Step 6b: Fetch WoW comparison data for trend-based scenarios
    let productsWithComparison = productsWithPerformance;
    try {
        const compResult = await fetchAndEnrichWithComparison({
            userId,
            region,
            country,
            comparisonType: 'wow',
            currentBuyBoxData: buyBoxData,
            currentEconomicsData: economicsData,
            products: productsWithPerformance,
        });
        productsWithComparison = compResult.products;
        logger.info(`[OptimizationService] Comparison enrichment done — ${compResult.comparisonMeta?.hasComparison ? 'with' : 'without'} trend data`);
    } catch (compErr) {
        logger.warn(`[OptimizationService] Comparison fetch failed, continuing without trend data: ${compErr.message}`);
    }

    // Step 7: Evaluate scenario-based recommendations for each product
    const enrichedProducts = productsWithComparison.map(product => {
        const asin = (product.asin || '').trim();
        const profitability = profitabilityMap.get(asin) || null;
        const performance = product.performance || {};
        const comparison = product.comparison || null;

        const metrics = buildMetrics({ performance, profitability });
        const recommendations = evaluateScenarios(metrics, comparison);

        return {
            asin: product.asin,
            sku: product.sku,
            name: product.name || '',
            title: product.name || '',
            status: product.status || 'Active',
            performance,
            profitability,
            recommendations,
            primaryRecommendation: recommendations.length > 0 ? recommendations[0] : null,
        };
    });
    
    // Step 8: Paginate the enriched products
    const startIndex = (page - 1) * limit;
    const paginatedProducts = enrichedProducts.slice(startIndex, startIndex + limit);
    const totalPages = Math.ceil(totalItems / limit);

    // Step 8b: Attach real product photos for this page only (same pattern as getYourProductsActiveV3)
    const pageAsinSet = new Set(paginatedProducts.map(p => (p.asin || '').toUpperCase()).filter(Boolean));
    if (pageAsinSet.size > 0) {
        const NumberOfProductReviews = require('../../models/seller-performance/NumberOfProductReviewsModel.js');
        const productReviews = await NumberOfProductReviews.findOne({
            User: userObjectId,
            country,
            region
        }).sort({ createdAt: -1 }).select('Products.asin Products.product_photos').lean();

        const imageMap = new Map();
        if (productReviews?.Products) {
            productReviews.Products.forEach(p => {
                const key = (p.asin || '').toUpperCase();
                if (pageAsinSet.has(key)) {
                    imageMap.set(key, p.product_photos?.[0] || null);
                }
            });
        }
        paginatedProducts.forEach(p => {
            p.image = imageMap.get((p.asin || '').toUpperCase()) || null;
        });
    }

    const elapsed = Date.now() - startTime;
    logger.info(`[OptimizationService] Completed in ${elapsed}ms - returning ${paginatedProducts.length} of ${totalItems} products (page ${page}/${totalPages})`);
    
    return {
        products: paginatedProducts,
        pagination: {
            page,
            limit: all ? totalItems : limit,
            totalItems,
            totalPages,
            hasMore: page < totalPages
        },
        currency,
        country,
        region
    };
};

module.exports = {
    getOptimizationProducts,
    buildProfitabilityMap,
    buildProfitabilityMapFromFinance,
};
