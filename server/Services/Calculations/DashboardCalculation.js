/**
 * Dashboard Calculation Service
 * 
 * This service handles all dashboard calculations that were previously done
 * in the separate calculation server. All calculations are now performed
 * in the IBEX backend.
 * 
 * Note: Sales and PPC data are now fetched from EconomicsMetrics model
 * for accurate ACOS/TACOS calculations.
 */

const Profitability = require('./ProfitabilityCalculation.js');
const { calculateSponsoredAdsMetrics, calculateNegativeKeywordsMetrics } = require('./SponsoredAdsCalculation.js');
const { createDefaultDashboardData, mergeWithDefaults } = require('./DefaultDataStructure.js');
const CreateTaskService = require('./CreateTasksService.js');
const { runKpiDetectors } = require('./kpi/index.js');
const withoutKey = (obj, key) => { const { [key]: _omit, ...rest } = obj; return rest; };
const { priorityLevelFor, blocksAmazonReady } = require('./TaskPriorityLevels.js');
const logger = require('../../utils/Logger.js');
const AsinWiseSalesForBigAccounts = require('../../models/MCP/AsinWiseSalesForBigAccountsModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const mongoose = require('mongoose');
const AsinWiseSalesRun = require('../../models/finance/AsinWiseSalesRunModel.js');
const AsinWiseSalesItem = require('../../models/finance/AsinWiseSalesItemModel.js');
const DailySkuFinance = require('../../models/finance/DailySkuFinanceModel.js');
const DataFetchTracking = require('../../models/system/DataFetchTrackingModel.js');
const { resolveAsinFinance } = require('../Finance/AsinFinanceWindowService.js');
const { isStoredEconomicsDoc } = require('../Finance/LiveEconomicsService.js');
const { sumEconomicsSales } = require('../Finance/EconomicsFinanceFormat.js');
const { computeProfitabilityAmount, classifyProfitabilityRow, computeSponsoredAdsAmount, computeBuyBoxBenchmark, computeBuyBoxLostRevenueAmount, computeBuyBoxProfitImpact, buyBoxJudgedAsinSetOf } = require('./RecoverableAmountUtils.js');
const {
    TARGET_ACOS_PERCENT,
    SEARCH_TERM_MIN_CLICKS,
    AUTO_MIGRATION_MIN_SALES
} = require('./TaskRules.js');
const {
    rowDay,
    newestRowDay,
    settleCutoffDay,
    isAdsDataStale,
    isWastedKeyword,
    buildNegatedIndex,
    isNegated,
    spSalesSevenDay
} = require('./AdsSignals.js');

// Chunk size for yielding to event loop during large data processing
const YIELD_CHUNK_SIZE = 500;

/**
 * Yield to event loop to allow timers (like lock extension) to fire.
 * Critical for preventing job stalling during large data processing.
 * @returns {Promise<void>}
 */
async function yieldToEventLoop() {
    return new Promise(resolve => setImmediate(resolve));
}

/**
 * Get PPC sales from EconomicsMetrics for ACOS/TACOS calculations
 * 
 * IMPORTANT: To ensure consistency with custom date range filters,
 * totalSales is calculated by summing datewiseSales instead of using
 * the stored pre-aggregated value. This guarantees that:
 * - Page load totalSales === Custom filter totalSales (for same dates)
 * 
 * NOTE: For big accounts (isBig=true), asinWiseSales is fetched from separate collection
 * to avoid memory issues. The data is aggregated to asinPpcSales (smaller object).
 * 
 * @param {Object} economicsMetrics - EconomicsMetrics data
 * @returns {Promise<Object>} PPC sales data with total and per-ASIN breakdown
 */
const getPpcSalesFromEconomics = async (economicsMetrics) => {
    if (!economicsMetrics) {
        // No fresh doc and no live DailySkuFinance rows: "no data", not $0.
        return { totalPpcSales: 0, asinPpcSales: {}, totalSales: null, totalGrossProfit: null };
    }
    
    // Get total PPC spent from economics (this is used for ACOS/TACOS)
    const totalPpcSpent = economicsMetrics.ppcSpent?.amount || 0;
    
    // CRITICAL: Calculate totalSales by summing datewiseSales for consistency
    // This ensures page load shows same value as custom filter for same dates.
    // Shared with the lightweight dashboard endpoints so both show one number.
    const { totalSales, totalGrossProfit } = sumEconomicsSales(economicsMetrics);
    
    // Get ASIN-wise PPC data
    // For big accounts, aggregate from separate collection to avoid loading full array into memory
    const asinPpcSales = {};
    
    // Debug: Log what we're receiving
    logger.debug('getPpcSalesFromEconomics - ASIN data check', {
        isBig: economicsMetrics.isBig,
        hasAsinWiseSales: !!economicsMetrics.asinWiseSales,
        isArray: Array.isArray(economicsMetrics.asinWiseSales),
        asinWiseSalesLength: economicsMetrics.asinWiseSales?.length || 0,
        totalSales: economicsMetrics.totalSales?.amount || 0,
        metricsId: economicsMetrics._id?.toString()
    });
    
    // Check if this is a big account with data in separate collection
    // Also handle legacy data: if totalSales > 5000 but no asinWiseSales, try fetching from separate collection
    const isBigAccount = economicsMetrics.isBig === true;
    const hasEmptyAsinData = !economicsMetrics.asinWiseSales || economicsMetrics.asinWiseSales.length === 0;
    const isLegacyBigAccount = hasEmptyAsinData && (economicsMetrics.totalSales?.amount > 5000);
    
    // Only a stored EconomicsMetrics doc has big-account rows keyed by its _id; a doc
    // built from DailySkuFinance carries its per-ASIN rows inline.
    if ((isBigAccount || isLegacyBigAccount) && hasEmptyAsinData && isStoredEconomicsDoc(economicsMetrics)) {
        try {
            // OPTIMIZED: Use MongoDB aggregation pipeline to aggregate ASIN data directly in the database
            // This prevents loading all date documents (potentially 163k+ ASIN records) into Node.js memory
            // The aggregation performs the same sum operations as the previous JS loop:
            //   - Groups by ASIN
            //   - Sums: sales, ppcSpent, grossProfit, fbaFees, storageFees, totalFees, amazonFees, unitsSold
            // Result is identical to the previous implementation, just computed in MongoDB
            const profitabilityMap = await AsinWiseSalesForBigAccounts.getProfitabilityMapByMetricsId(economicsMetrics._id);
            
            if (profitabilityMap && profitabilityMap.size > 0) {
                // Convert the Map to the asinPpcSales object format expected by the rest of the code
                // The aggregation returns: sales, grossProfit, ads (ppcSpent), amzFee (amazonFees), 
                //                          fbaFees, storageFees, totalFees, unitsSold
                for (const [asin, data] of profitabilityMap) {
                    asinPpcSales[asin] = {
                        sales: data.sales || 0,
                        ppcSpent: data.ads || 0,  // aggregation returns as 'ads'
                        grossProfit: data.grossProfit || 0,
                        fbaFees: data.fbaFees || 0,
                        storageFees: data.storageFees || 0,
                        totalFees: data.totalFees || 0,
                        amazonFees: data.amzFee || 0,  // aggregation returns as 'amzFee'
                        unitsSold: data.unitsSold || 0
                    };
                }
                logger.debug('Aggregated ASIN PPC sales for big account using MongoDB aggregation', {
                    metricsId: economicsMetrics._id,
                    uniqueAsins: Object.keys(asinPpcSales).length
                });
            }
        } catch (error) {
            logger.error('Error fetching ASIN data for big account in DashboardCalculation', {
                metricsId: economicsMetrics._id,
                error: error.message
            });
        }
    } else if (Array.isArray(economicsMetrics.asinWiseSales)) {
        // Normal account - process from main document
        const asinSalesArray = economicsMetrics.asinWiseSales;
        for (let i = 0; i < asinSalesArray.length; i++) {
            const item = asinSalesArray[i];
            if (item.asin) {
                const asin = item.asin;
                const fbaFees = item.fbaFees?.amount || 0;
                const storageFees = item.storageFees?.amount || 0;
                const totalFees = item.totalFees?.amount || 0;
                const amazonFees = item.amazonFees?.amount || totalFees;
                
                // Aggregate values for same ASIN across dates
                if (asinPpcSales[asin]) {
                    asinPpcSales[asin].sales += item.sales?.amount || 0;
                    asinPpcSales[asin].ppcSpent += item.ppcSpent?.amount || 0;
                    asinPpcSales[asin].grossProfit += item.grossProfit?.amount || 0;
                    asinPpcSales[asin].fbaFees += fbaFees;
                    asinPpcSales[asin].storageFees += storageFees;
                    asinPpcSales[asin].totalFees += totalFees;
                    asinPpcSales[asin].amazonFees += amazonFees;
                    asinPpcSales[asin].unitsSold += item.unitsSold || 0;
                } else {
                    asinPpcSales[asin] = {
                        sales: item.sales?.amount || 0,
                        ppcSpent: item.ppcSpent?.amount || 0,
                        grossProfit: item.grossProfit?.amount || 0,
                        fbaFees: fbaFees,
                        storageFees: storageFees,
                        totalFees: totalFees,
                        amazonFees: amazonFees,
                        unitsSold: item.unitsSold || 0
                    };
                }
            }
            // Yield to event loop periodically to prevent blocking
            if ((i + 1) % YIELD_CHUNK_SIZE === 0) {
                await yieldToEventLoop();
            }
        }
    }
    
    return { 
        totalPpcSpent, 
        totalSales,
        totalGrossProfit,
        asinPpcSales 
    };
};

/**
 * OPTIMIZED: Get top 4 products sorted by highest issues (legacy behavior).
 *
 * Data source:
 * - Seller.sellerAccount[].products
 *
 * @param {string} userId - User ID
 * @param {string} region - Region (NA, EU, FE)
 * @param {string} country - Country code
 * @returns {Promise<Object>} Top 4 products { first, second, third, fourth }
 */
const getTop4ProductsByIssuesOptimized = async (userId, region, country) => {
    const startTime = Date.now();
    
    try {
        const sellerData = await Seller.findOne(
            { User: userId },
            {
                sellerAccount: {
                    $elemMatch: { region, country }
                }
            }
        ).lean();

        const sellerProducts = sellerData?.sellerAccount?.[0]?.products || [];
        if (!sellerProducts.length) {
            logger.debug('No seller products found for top 4 calculation', { userId, region, country });
            return { first: null, second: null, third: null, fourth: null };
        }

        const productsWithIssues = sellerProducts
            .filter((p) => p?.status === 'Active' && Number(p?.issueCount || 0) > 0)
            .sort((a, b) => Number(b?.issueCount || 0) - Number(a?.issueCount || 0))
            .slice(0, 4)
            .map((p) => {
                const normalizedAsin = (p?.asin || '').trim().toUpperCase();
                return {
                    asin: normalizedAsin,
                    name: p?.itemName || 'N/A',
                    errors: Number(p?.issueCount || 0),
                    issues: Array.isArray(p?.issues) ? p.issues : []
                };
            });

        const elapsed = Date.now() - startTime;
        logger.info('getTop4ProductsByIssuesOptimized completed', {
            userId,
            region,
            country,
            totalSellerProducts: sellerProducts.length,
            productsWithIssues: productsWithIssues.length,
            elapsedMs: elapsed
        });

        return {
            first: productsWithIssues[0] || null,
            second: productsWithIssues[1] || null,
            third: productsWithIssues[2] || null,
            fourth: productsWithIssues[3] || null
        };

    } catch (error) {
        logger.error('Error in getTop4ProductsByIssuesOptimized', {
            userId,
            region,
            country,
            error: error.message,
            stack: error.stack
        });
        return { first: null, second: null, third: null, fourth: null };
    }
};

/**
 * OPTIMIZED: Get top 4 products to fix by highest sales with issues.
 *
 * Data sources:
 * - Sales: DailySkuFinance (new unified finance flow)
 * - Issues: Seller.sellerAccount[].products
 */
const getTop4ProductsBySalesWithIssuesOptimized = async (userId, region, country) => {
    const startTime = Date.now();

    try {
        const normalizeAsin = (value) => {
            const raw = String(value || '').trim().toUpperCase();
            if (!raw) return '';
            const compact = raw.replace(/[^A-Z0-9]/g, '');
            const asinMatch = compact.match(/[A-Z0-9]{10}/);
            return asinMatch ? asinMatch[0] : compact;
        };

        const { getSyncStatus } = require('../Finance/FinanceDashboardReadService.js');
        const [syncStatus, sellerData] = await Promise.all([
            getSyncStatus({ userId, country, region }),
            Seller.findOne(
                { User: userId },
                { sellerAccount: 1 }
            ).lean()
        ]);

        const sellerAccounts = Array.isArray(sellerData?.sellerAccount) ? sellerData.sellerAccount : [];
        const matchedAccount =
            sellerAccounts.find((acc) => acc?.country === country && acc?.region === region) ||
            sellerAccounts.find((acc) => acc?.country === country) ||
            sellerAccounts.find((acc) => acc?.region === region) ||
            sellerAccounts[0];
        const sellerProducts = Array.isArray(matchedAccount?.products) ? matchedAccount.products : [];
        if (!sellerProducts.length) {
            return [];
        }

        const issueByAsin = new Map();
        for (const product of sellerProducts) {
            const asin = normalizeAsin(product?.asin);
            if (!asin) continue;
            const issueCount = Number(product?.issueCount || 0);
            const issuesArr = Array.isArray(product?.issues) ? product.issues : [];
            const effectiveIssueCount = issueCount > 0 ? issueCount : issuesArr.length;
            if (effectiveIssueCount <= 0) continue;

            issueByAsin.set(asin, {
                errors: effectiveIssueCount,
                issues: issuesArr,
                name: product?.itemName || 'N/A'
            });
        }

        if (issueByAsin.size === 0) {
            return [];
        }

        // Determine date range from the new finance flow
        const endDate = syncStatus?.latestDate || new Date().toISOString().slice(0, 10);
        const start = new Date(endDate);
        start.setDate(start.getDate() - 29);
        const startDate = syncStatus?.earliestDate
            ? (start.toISOString().slice(0, 10) < syncStatus.earliestDate
                ? syncStatus.earliestDate
                : start.toISOString().slice(0, 10))
            : start.toISOString().slice(0, 10);

        const userObjId = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

        const salesRows = await DailySkuFinance.aggregate([
            {
                $match: {
                    User: userObjId,
                    country,
                    region,
                    date: { $gte: startDate, $lte: endDate },
                },
            },
            {
                $group: {
                    _id: '$asin',
                    sales: { $sum: '$productSales' },
                    quantity: { $sum: '$units' },
                },
            },
        ]);

        const salesByAsin = new Map();
        for (const row of salesRows) {
            const asin = normalizeAsin(row._id);
            if (!asin) continue;
            salesByAsin.set(asin, {
                sales: Math.round((row.sales || 0) * 100) / 100,
                quantity: Number(row.quantity || 0),
            });
        }

        const products = Array.from(issueByAsin.entries())
            .map(([asin, issueMeta]) => {
                const salesMeta = salesByAsin.get(asin) || { sales: 0, quantity: 0 };
                return {
                    asin,
                    name: issueMeta.name,
                    errors: issueMeta.errors,
                    issues: issueMeta.issues,
                    sales: Number(salesMeta.sales || 0),
                    quantity: Number(salesMeta.quantity || 0)
                };
            })
            .sort((a, b) => {
                const salesDiff = Number(b?.sales || 0) - Number(a?.sales || 0);
                if (salesDiff !== 0) return salesDiff;
                return Number(b?.errors || 0) - Number(a?.errors || 0);
            })
            .slice(0, 4);

        logger.info('getTop4ProductsBySalesWithIssuesOptimized completed', {
            userId,
            region,
            country,
            financeRows: salesRows.length,
            issueCandidates: issueByAsin.size,
            salesMatchedCandidates: Array.from(issueByAsin.keys()).filter((asin) => salesByAsin.has(asin)).length,
            productsWithIssues: products.length,
            dateRange: `${startDate} → ${endDate}`,
            elapsedMs: Date.now() - startTime
        });

        return products;
    } catch (error) {
        logger.error('Error in getTop4ProductsBySalesWithIssuesOptimized', {
            userId,
            region,
            country,
            error: error.message,
            stack: error.stack
        });
        return [];
    }
};

/**
 * Calculate ACOS (Advertising Cost of Sales) using EconomicsMetrics PPC data
 * ACOS = (Ad Spend / Ad Sales) * 100
 * @param {number} adSpend - Total advertising spend
 * @param {number} adSales - Total sales from advertising (PPC sales)
 * @returns {number} ACOS percentage
 */
const calculateAcos = (adSpend, adSales) => {
    if (!adSales || adSales === 0) return 0;
    return Math.round((adSpend / adSales) * 100 * 100) / 100; // Round to 2 decimal places
};

/**
 * Calculate TACOS (Total Advertising Cost of Sales) using EconomicsMetrics data
 * TACOS = (Ad Spend / Total Sales) * 100
 * @param {number} adSpend - Total advertising spend
 * @param {number} totalSales - Total sales (all sales, not just from ads)
 * @returns {number} TACOS percentage
 */
const calculateTacos = (adSpend, totalSales) => {
    if (!totalSales || totalSales === 0) return 0;
    return Math.round((adSpend / totalSales) * 100 * 100) / 100; // Round to 2 decimal places
};

/**
 * Calculate date-wise total costs from PPC spend data
 * @param {Array} dateWisePPCData - Array of PPC spend data
 * @returns {Array} Date-wise costs array
 */
const calculateDateWiseTotalCosts = (dateWisePPCData) => {
    if (!Array.isArray(dateWisePPCData)) {
        return [];
    }
    
    const dateWiseCosts = {};
    
    dateWisePPCData.forEach((item) => {
        if (!item || !item.date) {
            return; // Skip invalid items
        }
        
        // Handle different date formats
        let dateStr;
        if (item.date instanceof Date) {
            // If it's a Date object, convert to YYYY-MM-DD string
            dateStr = item.date.toISOString().split('T')[0];
        } else if (typeof item.date === 'string') {
            // If it's a string, extract date part (handles ISO format or YYYY-MM-DD)
            dateStr = item.date.split('T')[0].split(' ')[0]; // Handle both ISO and space-separated formats
        } else {
            // Skip if date is not a valid format
            logger.warn('Invalid date format in calculateDateWiseTotalCosts:', item.date);
            return;
        }
        
        // Validate cost is a number (can be string or number)
        const cost = typeof item.cost === 'number' ? item.cost : parseFloat(String(item.cost)) || 0;
        
        if (!dateWiseCosts[dateStr]) {
            dateWiseCosts[dateStr] = { cost: 0, sales: 0 };
        }
        
        dateWiseCosts[dateStr].cost += cost;
        // 7-day attribution, like the Dashboard cards and Amazon's console (see AdsSignals.spSalesSevenDay)
        dateWiseCosts[dateStr].sales += spSalesSevenDay(item);
    });
    
    // Convert to array format and sort by date
    return Object.entries(dateWiseCosts).map(([date, { cost, sales }]) => ({
        date,
        totalCost: Math.round(cost * 100) / 100, // Round to 2 decimal places
        sales: Math.round(sales * 100) / 100 // Round to 2 decimal places
    })).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
};

/**
 * Calculate campaign-wise total sales and cost from PPC spend data
 * @param {Array} dateWisePPCData - Array of PPC spend data
 * @returns {Array} Campaign-wise sales and cost array
 */
const calculateCampaignWiseTotalSalesAndCost = (dateWisePPCData) => {
    if (!Array.isArray(dateWisePPCData)) {
        return [];
    }
    
    const campaignWiseData = {};
    
    dateWisePPCData.forEach((item) => {
        if (item && item.campaignId) {
            const campaignId = item.campaignId;
            
            if (!campaignWiseData[campaignId]) {
                campaignWiseData[campaignId] = {
                    campaignName: item.campaignName || 'Unknown Campaign',
                    spend: 0,
                    sales: 0
                };
            }
            
            campaignWiseData[campaignId].spend += parseFloat(String(item.cost)) || 0;
            // 7-day attribution, like the Dashboard cards and Amazon's console (see AdsSignals.spSalesSevenDay)
            campaignWiseData[campaignId].sales += spSalesSevenDay(item);
        }
    });
    
    // Convert to array format and sort by totalSpend (descending)
    return Object.entries(campaignWiseData).map(([campaignId, { campaignName, spend, sales }]) => ({
        campaignId,
        campaignName,
        totalSpend: Math.round(spend * 100) / 100, // Round to 2 decimal places
        totalSales: Math.round(sales * 100) / 100 // Round to 2 decimal places
    })).sort((a, b) => b.totalSpend - a.totalSpend);
};

/**
 * Calculate profitability errors
 * @param {Array} profitibilityData - Array of profitability data
 * @param {Array} totalProducts - Array of all products with names
 * @returns {Object} Total errors and error details
 */
const calculateProfitabilityErrors = (profitibilityData, totalProducts = [], { financeFresh = true, cogsMap = null } = {}) => {
    let totalErrors = 0;
    let totalAmount = 0;
    const errorDetails = [];

    // Create a map of ASIN to product name for quick lookup
    const productNameMap = new Map();
    if (Array.isArray(totalProducts)) {
        totalProducts.forEach(product => {
            if (product.asin) {
                productNameMap.set(product.asin, product.itemName || product.title || product.productName || null);
            }
        });
    }

    profitibilityData.forEach((item) => {
        // COGS is 0 until the seller enters it. The rule itself is shared with the
        // Profitability pages (RecoverableAmountUtils.classifyProfitabilityRow).
        const verdict = classifyProfitabilityRow(item, { financeFresh, cogsMap });
        if (!verdict) return;
        totalErrors++;
        totalAmount += verdict.amount;
        errorDetails.push({
            asin: item.asin,
            productName: productNameMap.get(item.asin) || null,
            sales: item.sales,
            ads: item.ads || 0,
            netProfit: verdict.netProfit,
            profitMargin: verdict.profitMargin,
            // Units only when the loss was judged with COGS, so the task can say "per unit".
            units: cogsMap && Number(cogsMap[item.asin]) > 0 ? (Number(item.quantity) || 0) : undefined,
            errorType: verdict.errorType,
            amount: verdict.amount
        });
    });

    return { totalErrors, errorDetails, totalAmount };
};

/**
 * Calculate sponsored ads errors
 * @param {Array} productWiseSponsoredAds - Array of sponsored ads data
 * @param {Array} negativeKeywordsMetrics - Array of negative keywords metrics
 * @returns {Object} Total errors and error details
 */
/**
 * Calculate sponsored ads errors based on campaign/keyword-level analysis
 * This matches the PPC Dashboard Campaign Analysis logic
 * @param {Array} campaignWiseTotalSalesAndCost - Campaign-level spend and sales data
 * @param {Array} adsKeywordsPerformanceData - Keyword performance data
 * @param {Array} searchTerms - Search terms data
 * @param {Array} campaignData - Campaign metadata
 * @param {Array} keywords - Keywords data for manual campaign lookup
 * @returns {Object} { totalErrors, errorDetails }
 */
// Median price of the account's active products, 0 when none has a price.
const medianActivePrice = (products) => {
    const prices = (Array.isArray(products) ? products : [])
        .filter((p) => p && p.status === 'Active')
        .map((p) => Number(p.price) || 0)
        .filter((n) => n > 0)
        .sort((a, b) => a - b);
    if (prices.length === 0) return 0;
    const mid = Math.floor(prices.length / 2);
    return prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
};

const calculateSponsoredAdsErrors = (
    campaignWiseTotalSalesAndCost = [],
    adsKeywordsPerformanceData = [],
    searchTerms = [],
    campaignData = [],
    keywords = [],
    { negativeKeywords = [], country = null, now = new Date(), referencePrice = 0 } = {}
) => {
    let totalErrors = 0;
    let totalAmount = 0;
    const errorDetails = [];

    // Keyword and search-term rows are judged only when they describe the account
    // now (see AdsSignals.isAdsDataStale). A stale window produces no keyword or
    // search-term issues rather than re-issuing the last stored 30 days as current.
    const keywordNewestDay = newestRowDay(adsKeywordsPerformanceData);
    const searchTermNewestDay = newestRowDay(searchTerms);
    const keywordsStale = Array.isArray(adsKeywordsPerformanceData) && adsKeywordsPerformanceData.length > 0
        && isAdsDataStale(keywordNewestDay, country, now);
    const searchTermsStale = Array.isArray(searchTerms) && searchTerms.length > 0
        && isAdsDataStale(searchTermNewestDay, country, now);
    if (keywordsStale || searchTermsStale) {
        logger.warn('Ads keyword/search-term data is stale; not judging it', {
            country, keywordNewestDay, searchTermNewestDay, keywordsStale, searchTermsStale
        });
    }
    const keywordSettleCutoff = settleCutoffDay(country, now);

    // 1. High ACOS Campaigns (ACOS > 40% and sales > 0)
    if (Array.isArray(campaignWiseTotalSalesAndCost)) {
        campaignWiseTotalSalesAndCost.forEach((campaign) => {
            const spend = parseFloat(String(campaign.totalSpend)) || 0;
            const sales = parseFloat(String(campaign.totalSales)) || 0;
            const acos = sales > 0 ? (spend / sales) * 100 : 0;

            // Count as error if ACOS > 40% and has sales
            if (acos > TARGET_ACOS_PERCENT && sales > 0) {
                totalErrors++;
                const amount = computeSponsoredAdsAmount({ errorType: 'high_acos_campaign', spend, sales });
                totalAmount += amount;
                errorDetails.push({
                    campaignId: campaign.campaignId,
                    campaignName: campaign.campaignName || 'Unknown Campaign',
                    spend: spend,
                    sales: sales,
                    acos: acos,
                    errorType: 'high_acos_campaign',
                    source: 'campaign',
                    amount
                });
            }
        });
    }
    
    // 2. Wasted Spend Keywords (cost > 0 and sales < 0.01)
    // Aggregate keywords by keyword+campaign+adGroup to avoid duplicates
    const aggregatedKeywordsMap = new Map();
    
    if (Array.isArray(adsKeywordsPerformanceData)) {
        adsKeywordsPerformanceData.forEach((keyword) => {
            const uniqueKey = `${keyword.keyword || ''}|${keyword.campaignId || ''}|${keyword.adGroupId || keyword.adGroupName || ''}`;
            
            const day = rowDay(keyword);
            const cost = parseFloat(keyword.cost) || 0;
            const settled = keywordSettleCutoff && day && day < keywordSettleCutoff ? cost : 0;
            if (aggregatedKeywordsMap.has(uniqueKey)) {
                const existing = aggregatedKeywordsMap.get(uniqueKey);
                existing.settledSpend += settled;
                // Latest status wins: a keyword paused today is not wasting money now.
                if (keyword.adKeywordStatus && (!existing.statusDay || (day && day >= existing.statusDay))) {
                    existing.status = keyword.adKeywordStatus;
                    existing.statusDay = day;
                }
                existing.cost += parseFloat(keyword.cost) || 0;
                existing.attributedSales30d += parseFloat(keyword.attributedSales30d) || 0;
                // clicks/impressions are aggregated too, so the task text can state
                // the real click count instead of a hardcoded-looking 0.
                existing.clicks += parseInt(keyword.clicks, 10) || 0;
                existing.impressions += parseInt(keyword.impressions, 10) || 0;
            } else {
                aggregatedKeywordsMap.set(uniqueKey, {
                    keyword: keyword.keyword,
                    keywordId: keyword.keywordId,
                    campaignName: keyword.campaignName,
                    campaignId: keyword.campaignId,
                    adGroupName: keyword.adGroupName,
                    adGroupId: keyword.adGroupId,
                    cost,
                    settledSpend: settled,
                    status: keyword.adKeywordStatus || null,
                    statusDay: day,
                    attributedSales30d: parseFloat(keyword.attributedSales30d) || 0,
                    clicks: parseInt(keyword.clicks, 10) || 0,
                    impressions: parseInt(keyword.impressions, 10) || 0
                });
            }
        });
    }
    
    const aggregatedKeywords = keywordsStale ? [] : Array.from(aggregatedKeywordsMap.values());
    // Keywords flagged as wasted, so a zero-sale search term under one of them does not
    // count the same spend twice in recoverable $.
    const wastedKeywordKeys = new Set();
    
    aggregatedKeywords.forEach((keyword) => {
        // Shared with the PPC page's wasted-spend tab (AdsSignals.isWastedKeyword).
        if (isWastedKeyword({
            clicks: keyword.clicks,
            sales: keyword.attributedSales30d,
            settledSpend: keyword.settledSpend,
            status: keyword.status
        })) {
            wastedKeywordKeys.add(`${String(keyword.keyword || '').toLowerCase()}|${keyword.campaignId || ''}|${keyword.adGroupId || keyword.adGroupName || ''}`);
            totalErrors++;
            const amount = computeSponsoredAdsAmount({ errorType: 'wasted_spend_keyword', spend: keyword.cost, sales: keyword.attributedSales30d });
            totalAmount += amount;
            errorDetails.push({
                keyword: keyword.keyword,
                keywordId: keyword.keywordId,
                campaignName: keyword.campaignName || 'Unknown Campaign',
                campaignId: keyword.campaignId,
                adGroupName: keyword.adGroupName,
                adGroupId: keyword.adGroupId,
                spend: keyword.cost,
                sales: keyword.attributedSales30d,
                clicks: keyword.clicks,
                impressions: keyword.impressions,
                errorType: 'wasted_spend_keyword',
                source: 'keyword',
                amount
            });
        }
    });
    
    // 3. Search Terms with Zero Sales (TaskRules.SEARCH_TERM_MIN_CLICKS, no sales,
    // spend over the reference product price when one is known)
    // Aggregate search terms by searchTerm+campaign+adGroup to avoid duplicates
    const aggregatedSearchTermsMap = new Map();
    
    if (Array.isArray(searchTerms)) {
        searchTerms.forEach((term) => {
            const uniqueKey = `${term.searchTerm || ''}|${term.campaignId || ''}|${term.adGroupId || term.adGroupName || ''}`;
            
            if (aggregatedSearchTermsMap.has(uniqueKey)) {
                const existing = aggregatedSearchTermsMap.get(uniqueKey);
                existing.sales += parseFloat(term.sales) || 0;
                existing.spend += parseFloat(term.spend) || 0;
                existing.clicks += parseFloat(term.clicks) || 0;
            } else {
                aggregatedSearchTermsMap.set(uniqueKey, {
                    searchTerm: term.searchTerm,
                    keyword: term.keyword,
                    campaignName: term.campaignName,
                    campaignId: term.campaignId,
                    adGroupName: term.adGroupName,
                    adGroupId: term.adGroupId,
                    sales: parseFloat(term.sales) || 0,
                    spend: parseFloat(term.spend) || 0,
                    clicks: parseFloat(term.clicks) || 0
                });
            }
        });
    }
    
    const aggregatedSearchTerms = searchTermsStale ? [] : Array.from(aggregatedSearchTermsMap.values());
    // A term the seller already added as a negative is fixed, even though its past
    // clicks stay in the 30-day window. Negatives were loaded but never used.
    const negatedIndex = buildNegatedIndex(negativeKeywords);
    
    aggregatedSearchTerms.forEach((term) => {
        const spendOverPrice = !(referencePrice > 0) || term.spend > referencePrice;
        if (term.clicks >= SEARCH_TERM_MIN_CLICKS && term.sales < 0.01 && spendOverPrice && !isNegated(negatedIndex, term)) {
            // Its spend is already inside its keyword's amount when that keyword is itself
            // flagged as wasted, and fixing the keyword fixes the term: report it once, as the
            // keyword. (It used to stay on the list as a second issue worth $0.)
            const underWastedKeyword = wastedKeywordKeys.has(
                `${String(term.keyword || '').toLowerCase()}|${term.campaignId || ''}|${term.adGroupId || term.adGroupName || ''}`
            );
            if (underWastedKeyword) return;
            totalErrors++;
            const amount = computeSponsoredAdsAmount({ errorType: 'search_term_zero_sales', spend: term.spend, sales: term.sales });
            totalAmount += amount;
            errorDetails.push({
                searchTerm: term.searchTerm,
                keyword: term.keyword,
                campaignName: term.campaignName || 'Unknown Campaign',
                campaignId: term.campaignId,
                adGroupName: term.adGroupName,
                adGroupId: term.adGroupId,
                clicks: term.clicks,
                spend: term.spend,
                sales: term.sales,
                errorType: 'search_term_zero_sales',
                source: 'search_term',
                amount
            });
        }
    });
    
    // 4. Auto Campaign Insights - Only count those that need migration
    // Get auto campaigns
    const autoCampaigns = Array.isArray(campaignData) 
        ? campaignData.filter(campaign => (campaign.targetingTypeLower || campaign.targetingType || '').toLowerCase() === 'auto')
        : [];
    const autoCampaignIds = autoCampaigns.map(campaign => campaign.campaignId);
    
    // Get manual campaigns for checking if keywords exist there
    const manualCampaigns = Array.isArray(campaignData)
        ? campaignData.filter(campaign => (campaign.targetingTypeLower || campaign.targetingType || '').toLowerCase() === 'manual')
        : [];
    const manualCampaignIds = manualCampaigns.map(campaign => campaign.campaignId);
    
    // EXACT keywords in manual campaigns. The task advises adding the term "as an
    // exact match keyword", so a broad/phrase keyword does not count as migrated.
    const manualKeywords = Array.isArray(keywords)
        ? keywords
            .filter(keyword => manualCampaignIds.includes(keyword.campaignId))
            .filter(keyword => !keyword.matchType || String(keyword.matchType).toUpperCase() === 'EXACT')
            .map(keyword => keyword.keywordText?.toLowerCase() || '')
        : [];
    
    // Filter aggregated search terms for auto campaigns with sales > 30
    aggregatedSearchTerms.forEach((term) => {
        // Check if sales > 30 and belongs to an auto campaign
        if (term.sales > AUTO_MIGRATION_MIN_SALES && 
            term.campaignId && 
            autoCampaignIds.includes(term.campaignId)) {
            
            // Check if this search term exists as a keyword in manual campaigns
            const existsInManual = manualKeywords.includes((term.searchTerm || '').toLowerCase());
            
            // Only count as error if it needs migration (doesn't exist in manual campaigns)
            if (!existsInManual) {
                totalErrors++;
                const acos = term.sales > 0 ? (term.spend / term.sales) * 100 : 0;
                // Not a loss (sales already > $30) — a scaling opportunity, so amount is 0.
                const amount = computeSponsoredAdsAmount({ errorType: 'auto_campaign_migration_needed', spend: term.spend, sales: term.sales });
                totalAmount += amount;
                errorDetails.push({
                    searchTerm: term.searchTerm,
                    keyword: term.keyword || '',
                    campaignName: term.campaignName || 'Unknown Campaign',
                    campaignId: term.campaignId,
                    adGroupName: term.adGroupName,
                    sales: term.sales,
                    spend: term.spend,
                    clicks: term.clicks,
                    acos: acos,
                    errorType: 'auto_campaign_migration_needed',
                    source: 'auto_campaign_insight',
                    amount
                });
            }
        }
    });

    return { totalErrors, errorDetails, totalAmount };
};

const nonEmpty = (a) => Array.isArray(a) && a.length > 0;

/**
 * Which task data sources actually arrived this run, keyed as
 * TaskReconcilePlanner.coverageSourceFor expects. Task reconcile only resolves a
 * stored task when its source is covered: a missing input produces an empty error
 * list, and treating that as "the seller fixed everything" would silently close
 * real work.
 *
 * `uncoveredProductAsins` are active products the ranking loop never visited.
 * Conversion and inventory tasks are generated inside that loop, so those ASINs'
 * product-level tasks cannot be judged this run either.
 *
 * @param {Object} data - the Analyse() message
 * @param {Object} ctx
 * @returns {Object}
 */
const buildTaskCoverage = (data = {}, {
    activeProductSet = new Set(),
    profitabilityRows = [],
    profitabilityOk = false,
    financeFresh = false,
    campaignRows = [],
    sponsoredAdsOk = false,
    country = null,
    now = new Date()
} = {}) => {
    const rankingRows = data.RankingsData?.RankingResultArray;
    const products = activeProductSet.size > 0 && nonEmpty(rankingRows);
    const conv = data.ConversionData || {};
    // Stale ads rows produce no keyword/search-term verdicts (calculateSponsoredAdsErrors),
    // so they must not count as arrived either, or reconcile would resolve real tasks.
    const keywords = nonEmpty(data.adsKeywordsPerformanceData)
        && !isAdsDataStale(newestRowDay(data.adsKeywordsPerformanceData), country, now);
    const searchTerms = nonEmpty(data.searchTerms)
        && !isAdsDataStale(newestRowDay(data.searchTerms), country, now);
    const campaigns = nonEmpty(campaignRows);
    const accountHealth = data.AccountData?.accountHealth;

    const visited = new Set((rankingRows || []).map(r => r?.asin).filter(Boolean));
    const uncoveredProductAsins = [...activeProductSet].filter(asin => !visited.has(asin));

    return {
        ranking: products,
        'ranking.backend': products && nonEmpty(data.RankingsData?.BackendKeywordResultArray),
        conversion: products && Object.keys(conv).length > 0,
        'conversion.aplus': products && nonEmpty(conv.aPlusResult),
        // "The scrape arrived", not "results exist": checkBrandStory returns nothing
        // for a marketplace where no product shows a Brand Story (36 of 76 in
        // production), and those marketplaces' open tasks must resolve, not linger.
        // Older messages without the flag fall back to the result list.
        'conversion.brandStory': products && (conv.brandStoryScrapePresent === true
            || (conv.brandStoryScrapePresent === undefined && nonEmpty(conv.brandStoryResult))),
        'conversion.images': products && nonEmpty(conv.imageResult),
        'conversion.video': products && nonEmpty(conv.videoResult),
        'conversion.rating': products && nonEmpty(conv.productStarRatingResult),
        // Real Buy Box rows only. With no Buy Box days at all, Analyse still builds an
        // (empty) legacy ProductWithOutBuybox list; "the list exists" must not read as
        // "every Buy Box problem was fixed".
        'conversion.buybox': products && (nonEmpty(data.BuyBoxData?.asinBuyBoxData) || nonEmpty(conv.ProductWithOutBuybox)),
        inventory: products && !!data.InventoryAnalysis && typeof data.InventoryAnalysis === 'object',
        // Rows exist even on stale finance (ads-only / legacy), but no verdict is made on
        // them, so their absence of tasks says nothing about what was fixed.
        profitability: profitabilityOk && financeFresh && nonEmpty(profitabilityRows),
        sponsoredAds: sponsoredAdsOk && (keywords || searchTerms || campaigns),
        'sponsoredAds.campaigns': sponsoredAdsOk && campaigns,
        'sponsoredAds.keywords': sponsoredAdsOk && keywords,
        'sponsoredAds.searchTerms': sponsoredAdsOk && searchTerms,
        'sponsoredAds.autoMigration': sponsoredAdsOk && searchTerms && nonEmpty(data.campaignData),
        account: !!accountHealth && typeof accountHealth === 'object' && Object.keys(accountHealth).length > 0,
        uncoveredProductAsins
    };
};

/**
 * Main analysis function - calculates dashboard data from raw input
 * @param {Object} data - Raw input data from Analyse service
 * @param {string} userId - User ID for task creation
 * @returns {Object} Calculated dashboard data
 */
/**
 * @param {Object} data - the AnalyseService.Analyse() message
 * @param {string|null} userId - needed both to write tasks and to read the
 *   account's live per-ASIN finance. Pass it whenever you have it.
 * @param {Object} [options]
 * @param {boolean} [options.forceTaskReconcile=false] - reconcile tasks even if
 *   this marketplace was reconciled recently (task reconcile mode only).
 * @param {boolean} [options.persistTasks=true] - set false to compute everything
 *   and write nothing. Kept separate from `userId` so a read-only rehearsal still
 *   gets real per-ASIN finance; nulling the userId to avoid writes would silently
 *   compute profitability against zero sales.
 */
const analyseData = async (data, userId = null, options = {}) => {
    const persistTasks = options.persistTasks !== false;
    // Set by the scheduled/integration pipeline. Other callers (page loads, QMate,
    // the issue services) still reconcile, but only when the last reconcile is stale.
    const forceTaskReconcile = options.forceTaskReconcile === true;
    const calcStartTime = Date.now();
    logger.info("[PERF] === DashboardCalculation: Processing data ===");

    // Check if we have any meaningful data
    const hasValidData = data && (
        (Array.isArray(data.TotalProducts) && data.TotalProducts.length > 0) ||
        (data.SalesByProducts && Array.isArray(data.SalesByProducts) && data.SalesByProducts.length > 0) ||
        (data.ProductWiseSponsoredAds && Array.isArray(data.ProductWiseSponsoredAds) && data.ProductWiseSponsoredAds.length > 0) ||
        (data.FinanceData && Object.keys(data.FinanceData).length > 0) ||
        (data.EconomicsMetrics && Object.keys(data.EconomicsMetrics).length > 0)
    );

    // If no meaningful data is available, return default empty data structure
    if (!hasValidData) {
        logger.warn("No valid data found, returning default empty data structure");
        const defaultData = createDefaultDashboardData();
        // Preserve any available country or date information
        if (data?.Country) defaultData.Country = data.Country;
        if (data?.createdAccountDate) defaultData.createdAccountDate = data.createdAccountDate;
        if (data?.startDate) defaultData.startDate = data.startDate;
        if (data?.endDate) defaultData.endDate = data.endDate;
        if (data?.keywordTrackingData) defaultData.keywordTrackingData = data.keywordTrackingData;
        
        return { dashboardData: defaultData };
    }

    logger.info("Valid data found, proceeding with analysis");
    
    // Extract region from AllSellerAccounts based on Country
    const country = data.Country || 'US';
    let region = 'NA'; // Default to NA
    if (Array.isArray(data.AllSellerAccounts)) {
        const matchingAccount = data.AllSellerAccounts.find(acc => acc.country === country);
        if (matchingAccount?.region) {
            region = matchingAccount.region;
        }
    }
    
    // OPTIMIZATION: Start async operations in parallel
    // 1. Get PPC and sales data from EconomicsMetrics
    // 2. Get optimized top 4 products (uses MongoDB aggregation - much faster)
    let stepStart = Date.now();
    const [economicsData, optimizedTop4] = await Promise.all([
        getPpcSalesFromEconomics(data.EconomicsMetrics),
        userId ? getTop4ProductsByIssuesOptimized(userId, region, country) : Promise.resolve(null)
    ]);
    logger.info(`[PERF] getPpcSalesFromEconomics + getTop4ProductsByIssuesOptimized completed in ${Date.now() - stepStart}ms`);

    // Per-ASIN sales/fees: resolved by the shared rule in
    // AsinFinanceWindowService.resolveAsinFinance — the same rule every other
    // per-ASIN reader (product details, Issues-by-Product, Optimization, QMate,
    // legacy profitability) now uses, so they cannot disagree with the dashboard.
    //   - a STALE EconomicsMetrics map (the collection stopped being written in
    //     April 2026, findLatest still returns the last doc) is dropped, loudly;
    //   - an empty map falls back to live DailySkuFinance for this window.
    // Only the per-ASIN map is substituted. Account-level totals (totalSales,
    // totalPpcSpent) keep their existing sources so the dashboard headline figures
    // are not moved by this. The map built above is passed in so it is not rebuilt.
    const resolvedAsinFinance = await resolveAsinFinance({
        economicsMetrics: data.EconomicsMetrics,
        economicsAsinPpcSales: economicsData.asinPpcSales || {},
        // No userId -> no live fallback (unchanged: the old inline block required it too).
        userId,
        country,
        region,
        startDate: data.startDate,
        endDate: data.endDate
    });
    economicsData.asinPpcSales = resolvedAsinFinance.asinPpcSales;
    if (resolvedAsinFinance.source === 'dailySkuFinance') {
        logger.info('Per-ASIN finance sourced from DailySkuFinance (EconomicsMetrics empty or stale)', {
            userId, country, region, asins: Object.keys(economicsData.asinPpcSales).length
        });
    }
    logger.info("EconomicsMetrics data extracted", {
        totalPpcSpent: economicsData.totalPpcSpent,
        totalSales: economicsData.totalSales,
        asinCount: Object.keys(economicsData.asinPpcSales).length
    });

    // Get BuyBox data from MCP BuyBox service
    let productsWithoutBuyBox = 0;
    if (data.BuyBoxData && data.BuyBoxData.productsWithoutBuyBox !== undefined) {
        productsWithoutBuyBox = data.BuyBoxData.productsWithoutBuyBox;
        logger.info("BuyBox data extracted from MCP", {
            totalProducts: data.BuyBoxData.totalProducts,
            productsWithoutBuyBox: productsWithoutBuyBox,
            productsWithBuyBox: data.BuyBoxData.productsWithBuyBox,
            productsWithLowBuyBox: data.BuyBoxData.productsWithLowBuyBox
        });
    } else {
        logger.warn("BuyBox data not available, using legacy calculation");
    }
    
    // Calculate and log date-wise total costs
    const dateWiseTotalCosts = calculateDateWiseTotalCosts(data.GetDateWisePPCspendData || []);
    
    // Calculate and log campaign-wise total sales and cost
    const campaignWiseTotalSalesAndCost = calculateCampaignWiseTotalSalesAndCost(data.GetDateWisePPCspendData || []);
    
    // Safely extract data with fallbacks
    const TotalProducts = data.TotalProducts || [];
    const accountHealthPercentage = data.AccountData?.getAccountHealthPercentge || { Percentage: 0, status: 'UNKNOWN' };
    const accountFinance = data.FinanceData || {};
    const totalErrorInAccount = data.AccountData?.accountHealth?.TotalErrors || 0;
    const amazonReadyProducts = data.ConversionData?.AmazonReadyproducts || [];
    
    // Get active products first - this will be used to filter all analysis
    const activeProducts = [];
    const activeProductSet = new Set();
    
    // Safely process TotalProducts
    if (Array.isArray(TotalProducts)) {
        TotalProducts.forEach((elm) => {
            if (elm && elm.asin && elm.status === "Active") {
                activeProducts.push(elm.asin);
                activeProductSet.add(elm.asin);
            }
        });
    }

    // Filter all input data to only include active products with better error handling
    const activeSalesByProducts = Array.isArray(data.SalesByProducts) ? 
        data.SalesByProducts.filter((product) => product && product.asin && activeProductSet.has(product.asin)) : [];
    const activeProductWiseSponsoredAds = Array.isArray(data.ProductWiseSponsoredAds) ? 
        data.ProductWiseSponsoredAds.filter((product) => product && product.asin && activeProductSet.has(product.asin)) : [];
    const activeProductWiseFBAData = Array.isArray(data.ProductWiseFBAData) ? 
        data.ProductWiseFBAData.filter((product) => product && product.asin && activeProductSet.has(product.asin)) : [];
    const activeFBAFeesData = Array.isArray(data.FBAFeesData) ? 
        data.FBAFeesData.filter((product) => product && product.asin && activeProductSet.has(product.asin)) : [];

    // PERFORMANCE OPTIMIZATION: Create Maps for O(1) lookups instead of O(n) array.find()
    // This significantly improves performance for large datasets
    const salesByAsinMap = new Map();
    activeSalesByProducts.forEach(p => {
        if (p && p.asin) salesByAsinMap.set(p.asin, p);
    });

    const totalProductsByAsinMap = new Map();
    if (Array.isArray(TotalProducts)) {
        TotalProducts.forEach(p => {
            if (p && p.asin) totalProductsByAsinMap.set(p.asin, p);
        });
    }

    // Only calculate profitability for active products with error handling
    let profitibilityData = [];
    let sponsoredAdsMetrics = { totalCost: 0, totalSalesIn30Days: 0, totalProductsPurchased: 0, acos: 0, tacos: 0 };
    let negativeKeywordsMetrics = [];
    
    try {
        // Pass EconomicsMetrics asinWiseSales data to profitability calculation
        profitibilityData = Profitability(
            activeSalesByProducts, 
            activeProductWiseSponsoredAds, 
            activeProductWiseFBAData, 
            activeFBAFeesData,
            economicsData.asinPpcSales // New: Pass economics data for accurate fee calculations
        );
    } catch (error) {
        logger.error("Error calculating profitability data:", error);
        profitibilityData = [];
    }
    
    try {
        sponsoredAdsMetrics = calculateSponsoredAdsMetrics(activeProductWiseSponsoredAds);
        
        // Calculate ACOS and TACOS using Amazon Ads API PPC data as PRIMARY source
        // Use sponsoredAdsMetrics.totalCost from Amazon Ads API (GetPPCProductWise.js)
        const totalPpcSpent = sponsoredAdsMetrics.totalCost || 0;
        const totalSales = economicsData.totalSales || (data.FinanceData?.Total_Sales || 0);
        
        // ACOS = Ad Spend / PPC Sales * 100 (PPC sales = sales attributed to ads)
        sponsoredAdsMetrics.acos = calculateAcos(totalPpcSpent, sponsoredAdsMetrics.totalSalesIn30Days);
        
        // TACOS = Ad Spend / Total Sales * 100 (all sales, not just from ads)
        sponsoredAdsMetrics.tacos = calculateTacos(totalPpcSpent, totalSales);
        
        // Store both for reference (Ads API is primary)
        sponsoredAdsMetrics.adsPpcSpent = totalPpcSpent; // PRIMARY: Amazon Ads API
        sponsoredAdsMetrics.economicsPpcSpent = economicsData.totalPpcSpent; // Reference only
        
        logger.info("ACOS/TACOS calculated from Amazon Ads API", {
            acos: sponsoredAdsMetrics.acos,
            tacos: sponsoredAdsMetrics.tacos,
            totalPpcSpent,
            ppcSales: sponsoredAdsMetrics.totalSalesIn30Days,
            totalSales,
            source: 'Amazon Ads API (GetPPCProductWise)'
        });
    } catch (error) {
        logger.error("Error calculating sponsored ads metrics:", error);
        sponsoredAdsMetrics = { totalCost: 0, totalSalesIn30Days: 0, totalProductsPurchased: 0, acos: 0, tacos: 0 };
    }
    
    try {
        negativeKeywordsMetrics = calculateNegativeKeywordsMetrics(data.negetiveKeywords || [], data.adsKeywordsPerformanceData || []);
    } catch (error) {
        logger.error("Error calculating negative keywords metrics:", error);
        negativeKeywordsMetrics = [];
    }

    // Process inventory analysis data (filter for active products)
    const inventoryAnalysis = data.InventoryAnalysis || {
        inventoryPlanning: [],
        strandedInventory: [],
        inboundNonCompliance: [],
        replenishment: []
    };
    
    // Filter inventory analysis to only include active products
    const activeInventoryAnalysis = {
        inventoryPlanning: inventoryAnalysis.inventoryPlanning ? inventoryAnalysis.inventoryPlanning.filter((item) => item && item.asin && activeProductSet.has(item.asin)) : [],
        strandedInventory: inventoryAnalysis.strandedInventory ? inventoryAnalysis.strandedInventory.filter((item) => item && item.asin && activeProductSet.has(item.asin)) : [],
        inboundNonCompliance: inventoryAnalysis.inboundNonCompliance ? inventoryAnalysis.inboundNonCompliance.filter((item) => item && item.asin && activeProductSet.has(item.asin)) : [],
        replenishment: inventoryAnalysis.replenishment ? inventoryAnalysis.replenishment.filter((item) => item && item.asin && activeProductSet.has(item.asin)) : []
    };
    
    // Initialize error counters (will be calculated by summing actual errors, not products)
    let totalErrorInConversion = 0;
    let totalInventoryErrors = 0;

    const productWiseError = [];
    const rankingProductWiseErrors = [];
    const conversionProductWiseErrors = [];
    const inventoryProductWiseErrors = [];

    const seenAsins = new Set();

    // Conversion error arrays (filter for active products only) with safe data access
    const aplusError = Array.isArray(data.ConversionData?.aPlusResult) ? 
        data.ConversionData.aPlusResult.filter((p) => p && p.data && p.data.status === "Error" && p.asin && activeProductSet.has(p.asin)) : [];
    const imageResultError = Array.isArray(data.ConversionData?.imageResult) ? 
        data.ConversionData.imageResult.filter((p) => p && p.data && p.data.status === "Error" && p.asin && activeProductSet.has(p.asin)) : [];
    const videoResultError = Array.isArray(data.ConversionData?.videoResult) ? 
        data.ConversionData.videoResult.filter((p) => p && p.data && p.data.status === "Error" && p.asin && activeProductSet.has(p.asin)) : [];
    const productStarRatingResultError = Array.isArray(data.ConversionData?.productStarRatingResult) ? 
        data.ConversionData.productStarRatingResult.filter((p) => p && p.data && p.data.status === "Error" && p.asin && activeProductSet.has(p.asin)) : [];
    const brandStoryError = Array.isArray(data.ConversionData?.brandStoryResult) ? 
        data.ConversionData.brandStoryResult.filter((p) => p && p.data && p.data.status === "Error" && p.asin && activeProductSet.has(p.asin)) : [];

    // PERFORMANCE OPTIMIZATION: Create Maps for conversion error lookups (O(1) instead of O(n))
    const aplusErrorMap = new Map(aplusError.map(p => [p.asin, p]));
    const imageResultErrorMap = new Map(imageResultError.map(p => [p.asin, p]));
    const videoResultErrorMap = new Map(videoResultError.map(p => [p.asin, p]));
    const productStarRatingResultErrorMap = new Map(productStarRatingResultError.map(p => [p.asin, p]));
    const brandStoryErrorMap = new Map(brandStoryError.map(p => [p.asin, p]));

    // PERFORMANCE OPTIMIZATION: Create Maps for inventory error lookups
    const inventoryPlanningMap = new Map();
    if (activeInventoryAnalysis.inventoryPlanning) {
        activeInventoryAnalysis.inventoryPlanning.forEach(item => {
            if (item && item.asin) inventoryPlanningMap.set(item.asin, item);
        });
    }
    const strandedInventoryMap = new Map();
    if (activeInventoryAnalysis.strandedInventory) {
        activeInventoryAnalysis.strandedInventory.forEach(item => {
            if (item && item.asin) strandedInventoryMap.set(item.asin, item);
        });
    }

    // Inventory splits into two DIFFERENT quantities, which must not be added:
    //  - LTSF is real storage fees already charged -> a profit cost
    //  - unfulfillable/stranded stock value is capital locked up -> not profit
    // Mixing them let a single ASIN's $7,902 of dead stock outrank every genuine
    // profit issue by 62x. See RecoverableAmountUtils for the full reasoning.
    let totalInventoryRecoverableAmount = 0;
    let totalInventoryCapitalAmount = 0;
    inventoryPlanningMap.forEach(item => {
        totalInventoryRecoverableAmount += item.longTermStorageFees?.amount || 0;
        totalInventoryCapitalAmount += item.unfulfillable?.capitalAmount || 0;
    });
    strandedInventoryMap.forEach(item => {
        totalInventoryCapitalAmount += item.capitalAmount || 0;
    });
    const inboundNonComplianceMap = new Map();
    if (activeInventoryAnalysis.inboundNonCompliance) {
        activeInventoryAnalysis.inboundNonCompliance.forEach(item => {
            if (item && item.asin) inboundNonComplianceMap.set(item.asin, item);
        });
    }
    // Replenishment can have multiple entries per ASIN, so use Map of arrays
    const replenishmentMap = new Map();
    if (activeInventoryAnalysis.replenishment) {
        activeInventoryAnalysis.replenishment.forEach(item => {
            if (item && item.asin && item.status === "Error") {
                if (!replenishmentMap.has(item.asin)) {
                    replenishmentMap.set(item.asin, []);
                }
                replenishmentMap.get(item.asin).push(item);
            }
        });
    }

    // PERFORMANCE OPTIMIZATION: Create Map for image result (for MainImage lookup)
    const imageResultMap = new Map();
    if (Array.isArray(data.ConversionData?.imageResult)) {
        data.ConversionData.imageResult.forEach(item => {
            if (item && item.asin) imageResultMap.set(item.asin, item);
        });
    }

    // PERFORMANCE OPTIMIZATION: Create Map for A+ content lookup
    const aplusResultMap = new Map();
    if (Array.isArray(data.ConversionData?.aPlusResult)) {
        data.ConversionData.aPlusResult.forEach(item => {
            if (item && item.asin) aplusResultMap.set(item.asin, item);
        });
    }

    // Get products without buybox - prioritize MCP BuyBox data, fallback to legacy ConversionData
    let productsWithOutBuyboxError = [];
    if (data.BuyBoxData && Array.isArray(data.BuyBoxData.asinBuyBoxData)) {
        // Seller's own conversion rate + price from ASINs that DO have the Buy Box —
        // used to estimate lost revenue for the ones that don't, without an external benchmark.
        // Rows whose % was carried forward from an earlier day (classifyBuyBoxLoss)
        // are left out: on the newest day they read 0%, so their sessions did not
        // convert like a Buy Box holder's and would drag the benchmark down.
        const { benchmarkCVR, benchmarkPrice } = computeBuyBoxBenchmark(
            data.BuyBoxData.asinBuyBoxData.filter((p) => p && !p.buyBoxPercentageCarriedForward)
        );

        // Per-ASIN margin, so lost REVENUE can be converted into the profit it
        // actually represents. profitibilityData is computed earlier in this same
        // function, so this needs no extra query.
        const marginByAsin = new Map();
        let totalGrossProfit = 0;
        let totalSalesForMargin = 0;
        (Array.isArray(profitibilityData) ? profitibilityData : []).forEach((row) => {
            if (!row || !row.asin) return;
            if (typeof row.profitMargin === 'number') marginByAsin.set(row.asin, row.profitMargin);
            totalGrossProfit += row.grossProfit || 0;
            totalSalesForMargin += row.sales || 0;
        });
        // Fallback for an ASIN with no sales history of its own.
        const accountAverageMargin = totalSalesForMargin > 0
            ? (totalGrossProfit / totalSalesForMargin) * 100
            : 0;

        // The verdict from classifyBuyBoxLoss (under 80% of visits over 7 days on 50+
        // sessions). An ASIN with no stock on any of its listings is left to the
        // out-of-stock task (tasks-logics.xlsx: "otherwise 'Out of stock' owns it").
        const judgedAsins = buyBoxJudgedAsinSetOf(TotalProducts);
        productsWithOutBuyboxError = data.BuyBoxData.asinBuyBoxData
            .filter((p) => p && p.buyBoxLost === true && p.childAsin && judgedAsins.has(p.childAsin))
            .map((p) => {
                // Average day across the observed days when the effective doc
                // carries it; the newest day's figures otherwise (older callers).
                const lostRevenueAmount = computeBuyBoxLostRevenueAmount({
                    sessions: typeof p.avgDailySessions === 'number' ? p.avgDailySessions : p.sessions,
                    actualRevenue: typeof p.avgDailySales === 'number' ? p.avgDailySales : (p.sales?.amount || 0),
                    benchmarkCVR,
                    benchmarkPrice
                });
                const profitMargin = marginByAsin.has(p.childAsin)
                    ? marginByAsin.get(p.childAsin)
                    : accountAverageMargin;

                return {
                    asin: p.childAsin,
                    data: {
                        status: "Error",
                        asin: p.childAsin,
                        buyBoxPercentage: p.buyBoxPercentage,
                        pageViews: p.pageViews,
                        sessions: p.sessions,
                        // Raw revenue kept for display — it's the more intuitive figure
                        // ("you're missing ~$X of sales") even though it is not profit.
                        lostRevenueAmount,
                        profitMarginUsed: profitMargin,
                        // `amount` is profit-equivalent, because that is what gets ranked
                        // against real cash losses elsewhere. Counting full revenue here
                        // overstated Buy Box roughly tenfold.
                        amount: computeBuyBoxProfitImpact({ lostRevenue: lostRevenueAmount, profitMargin }),
                        amountIsEstimated: true,
                        // How many days of Buy Box data the verdict and the estimate
                        // rest on (was a hard-coded single-day snapshot).
                        observedDays: data.BuyBoxData.observedDays || 1,
                        zeroDays: p.zeroDays
                    }
                };
            });
        logger.info("Using MCP BuyBox data for products without buybox", {
            count: productsWithOutBuyboxError.length,
            totalProducts: data.BuyBoxData.totalProducts,
            productsWithoutBuyBox: data.BuyBoxData.productsWithoutBuyBox,
            asinBuyBoxDataLength: data.BuyBoxData.asinBuyBoxData.length,
            activeProductSetSize: activeProductSet.size
        });
    } else {
        // Fallback to legacy ConversionData
        productsWithOutBuyboxError = Array.isArray(data.ConversionData?.ProductWithOutBuybox) ? 
            data.ConversionData.ProductWithOutBuybox
                .filter((p) => p && p.status === "Error" && p.asin && activeProductSet.has(p.asin))
                .map((p) => ({ asin: p.asin, data: p })) : [];
        logger.info("Using legacy ConversionData for products without buybox", {
            count: productsWithOutBuyboxError.length,
            hasBuyBoxData: !!data.BuyBoxData,
            buyBoxDataKeys: data.BuyBoxData ? Object.keys(data.BuyBoxData) : []
        });
    }

    // Sum estimated recoverable $ across Buy Box loss records (0 for the legacy
    // ConversionData fallback path, which carries no sessions/sales data)
    const totalConversionRecoverableAmount = productsWithOutBuyboxError.reduce(
        (sum, p) => sum + (p.data?.amount || 0), 0
    );

    // The count IS the list: one task per entry. The stored productsWithoutBuyBox
    // counted every ASIN in the report (inactive and zero-traffic ones included),
    // so the dashboard showed a different number from the tasks it produced.
    const productsWithoutBuyBoxCount = productsWithOutBuyboxError.length;
    
    logger.info("Final productsWithoutBuyBoxCount", {
        count: productsWithoutBuyBoxCount,
        fromBuyBoxData: data.BuyBoxData?.productsWithoutBuyBox,
        fromFilteredArray: productsWithOutBuyboxError.length
    });

    // PERFORMANCE OPTIMIZATION: Create Map for buybox errors
    const buyboxErrorMap = new Map(productsWithOutBuyboxError.map(p => [p.asin, p]));

    // This is for getting conversion error for each product
    // OPTIMIZED: Uses Maps for O(1) lookups instead of O(n) array.find()
    // tasks-logics.xlsx "A+ Content": P3 for a top-20%-revenue product, P4 otherwise.
    const topRevenue = require('./kpi/Wave1Detectors.js').topRevenueAsins(economicsData.asinPpcSales || {});
    const getConversionErrors = (asin) => {
        let errorCount = 0;
        const convData = { asin };

        // Use Map lookups (O(1)) instead of array.find() (O(n))
        const aplusFound = aplusErrorMap.get(asin);
        if (aplusFound) {
            convData.aplusErrorData = { ...aplusFound.data, topSeller: topRevenue.has(asin) };
            errorCount++;
        }

        const imageFound = imageResultErrorMap.get(asin);
        if (imageFound) {
            convData.imageResultErrorData = imageFound.data;
            errorCount++;
        }

        const videoFound = videoResultErrorMap.get(asin);
        if (videoFound) {
            convData.videoResultErrorData = videoFound.data;
            errorCount++;
        }

        const ratingFound = productStarRatingResultErrorMap.get(asin);
        if (ratingFound) {
            convData.productStarRatingResultErrorData = ratingFound.data;
            errorCount++;
        }

        const buyboxFound = buyboxErrorMap.get(asin);
        if (buyboxFound) {
            convData.productsWithOutBuyboxErrorData = buyboxFound.data;
            errorCount++;
        }

        const brandStoryFound = brandStoryErrorMap.get(asin);
        if (brandStoryFound) {
            convData.brandStoryErrorData = brandStoryFound.data;
            errorCount++;
        }

        return { data: convData, errorCount };
    };

    // This is for getting inventory errors for each product (using filtered active inventory data)
    // OPTIMIZED: Uses Maps for O(1) lookups instead of O(n) array.find()
    const getInventoryErrors = (asin) => {
        let errorCount = 0;
        const invData = { asin };

        // Check inventory planning errors (O(1) Map lookup)
        const planningError = inventoryPlanningMap.get(asin);
        if (planningError) {
            invData.inventoryPlanningErrorData = planningError;
            // Count individual errors within planning data
            if (planningError.longTermStorageFees?.status === "Error") errorCount++;
            if (planningError.unfulfillable?.status === "Error") errorCount++;
        }

        // Check stranded inventory errors (O(1) Map lookup)
        const strandedError = strandedInventoryMap.get(asin);
        if (strandedError) {
            invData.strandedInventoryErrorData = strandedError;
            errorCount++;
        }

        // Check inbound non-compliance errors (O(1) Map lookup)
        const complianceError = inboundNonComplianceMap.get(asin);
        if (complianceError) {
            invData.inboundNonComplianceErrorData = complianceError;
            errorCount++;
        }

        // Check replenishment/restock errors (O(1) Map lookup, pre-filtered for status=Error)
        const replenishmentErrors = replenishmentMap.get(asin) || [];
        if (replenishmentErrors.length > 0) {
            // Store all errors as an array
            invData.replenishmentErrorData = replenishmentErrors.length === 1 ? replenishmentErrors[0] : replenishmentErrors;
            invData.replenishmentErrorCount = replenishmentErrors.length;
            errorCount += replenishmentErrors.length;
        }

        return { data: invData, errorCount };
    };

    let TotalRankingerrors = 0;

    // Helper function to check if A+ content is present for an ASIN
    // OPTIMIZED: Uses Map for O(1) lookup instead of O(n) array.find()
    const hasAplusContent = (asin) => {
        if (!asin) return false;
        const aplusData = aplusResultMap.get(asin);
        return aplusData && aplusData.data && aplusData.data.status === "Success";
    };

    // Helper function to filter description errors if A+ content is present
    const filterDescriptionErrors = (elm, asin) => {
        if (!elm || !elm.data) return elm;
        
        // Check if A+ content is present
        if (hasAplusContent(asin)) {
            // Create a copy of elm to avoid mutating the original
            const filteredElm = JSON.parse(JSON.stringify(elm));
            
            // If Description exists and has errors, mark them as Success
            if (filteredElm.data.Description) {
                const description = filteredElm.data.Description;
                
                // Mark all description error checks as Success if they were Error
                if (description.charLim && description.charLim.status === "Error") {
                    description.charLim = {
                        status: "Success",
                        Message: "A+ Content is present, so description errors are not applicable.",
                        HowTOSolve: ""
                    };
                }
                if (description.RestictedWords && description.RestictedWords.status === "Error") {
                    description.RestictedWords = {
                        status: "Success",
                        Message: "A+ Content is present, so description errors are not applicable.",
                        HowTOSolve: ""
                    };
                }
                if (description.checkSpecialCharacters && description.checkSpecialCharacters.status === "Error") {
                    description.checkSpecialCharacters = {
                        status: "Success",
                        Message: "A+ Content is present, so description errors are not applicable.",
                        HowTOSolve: ""
                    };
                }
                
                // Recalculate NumberOfErrors for Description
                let descriptionErrorCount = 0;
                if (description.charLim?.status === "Error") descriptionErrorCount++;
                if (description.RestictedWords?.status === "Error") descriptionErrorCount++;
                if (description.checkSpecialCharacters?.status === "Error") descriptionErrorCount++;
                description.NumberOfErrors = descriptionErrorCount;
                
                // Recalculate TotalErrors
                const titleErrors = (filteredElm.data.TitleResult?.NumberOfErrors || 0);
                const bulletErrors = (filteredElm.data.BulletPoints?.NumberOfErrors || 0);
                filteredElm.data.TotalErrors = titleErrors + bulletErrors + descriptionErrorCount;
            }
            
            return filteredElm;
        }
        
        // If A+ content is not present, return original elm
        return elm;
    };

    // Process ranking data only for active products with safe data access
    const rankingResultArray = data.RankingsData?.RankingResultArray || [];
    if (Array.isArray(rankingResultArray)) {
        rankingResultArray.forEach((elm) => {
            if (!elm || !elm.asin) return;
            
            const asin = elm.asin;
            
            // Skip if product is not active
            if (!activeProductSet.has(asin)) {
                return;
            }
            
            if (seenAsins.has(asin)) return;
            seenAsins.add(asin);

            // Filter description errors if A+ content is present
            const filteredElm = filterDescriptionErrors(elm, asin);

            const title = filteredElm.data?.Title || "N/A";
            // OPTIMIZED: O(1) Map lookup instead of O(n) array.find()
            const productDetails = salesByAsinMap.get(asin);
            const sales = productDetails?.amount || 0;
            const quantity = productDetails?.quantity || 0;

            const { data: conversionData, errorCount: conversionErrors } = getConversionErrors(asin);
            const { data: inventoryData, errorCount: inventoryErrors } = getInventoryErrors(asin);

            // Accumulate actual error counts (not products)
            totalErrorInConversion += conversionErrors;
            totalInventoryErrors += inventoryErrors;

            // OPTIMIZED: O(1) Map lookup instead of O(n) array.find()
            const totalProduct = totalProductsByAsinMap.get(asin);

            const elmTotalErrors = filteredElm.data?.TotalErrors || 0;
            let productwiseTotalError = elmTotalErrors + conversionErrors + inventoryErrors;
            if (elmTotalErrors > 0) {
                TotalRankingerrors += elmTotalErrors;
            }

            conversionProductWiseErrors.push(conversionData);
            conversionProductWiseErrors[conversionProductWiseErrors.length - 1].Title = elm.data?.Title || "N/A";

            // Add inventory errors to inventoryProductWiseErrors array
            if (inventoryErrors > 0) {
                inventoryProductWiseErrors.push({
                    ...inventoryData,
                    Title: elm.data?.Title || "N/A"
                });
            }

            rankingProductWiseErrors.push(
                elmTotalErrors > 0
                    ? filteredElm
                    : { asin, data: { Title: title } }
            );
            
            // OPTIMIZED: O(1) Map lookup instead of O(n) array.find()
            const imageItem = imageResultMap.get(asin);
            productWiseError.push({
                asin,
                sku: totalProduct?.sku || "N/A",
                name: title,
                price: totalProduct?.price || 0,
                MainImage: imageItem?.data?.MainImage || null,
                errors: productwiseTotalError,
                rankingErrors: elmTotalErrors > 0 ? filteredElm : undefined,
                conversionErrors: conversionData,
                inventoryErrors: inventoryData,
                sales,
                quantity
            });
        });
    }

    // Process all active products for inventory/conversion errors that weren't captured in ranking processing
    activeProducts.forEach((asin) => {
        // Skip if already processed in ranking data
        if (seenAsins.has(asin)) return;
        
        const { data: inventoryData, errorCount: inventoryErrors } = getInventoryErrors(asin);
        const { data: conversionData, errorCount: conversionErrors } = getConversionErrors(asin);
        
        // Accumulate actual error counts (not products)
        totalErrorInConversion += conversionErrors;
        totalInventoryErrors += inventoryErrors;
        
        // Get product details once for use in both arrays
        const totalProduct = totalProductsByAsinMap.get(asin);
        const title = totalProduct?.itemName || totalProduct?.title || "N/A";
        
        // Add to conversionProductWiseErrors if there are conversion errors
        if (conversionErrors > 0) {
            conversionProductWiseErrors.push({
                ...conversionData,
                Title: title
            });
        }
        
        if (inventoryErrors > 0) {
            // Add to inventoryProductWiseErrors array
            inventoryProductWiseErrors.push({
                ...inventoryData,
                Title: title
            });
        }
        
        // Add to productWiseError if there are any errors (inventory or conversion)
        if (inventoryErrors > 0 || conversionErrors > 0) {
            const productDetails = salesByAsinMap.get(asin);
            const sales = productDetails?.amount || 0;
            const quantity = productDetails?.quantity || 0;
            
            const imageItem = imageResultMap.get(asin);
            productWiseError.push({
                asin,
                sku: totalProduct?.sku || "N/A",
                name: title,
                price: totalProduct?.price || 0,
                MainImage: imageItem?.data?.MainImage || null,
                errors: inventoryErrors + conversionErrors,
                rankingErrors: undefined,
                conversionErrors: conversionData,
                inventoryErrors: inventoryData,
                sales,
                quantity
            });
        }
    });

    // Backend keyword errors (only for active products) with safe data access.
    // Listing items are per SKU, so an ASIN sold under several SKUs arrives as
    // several rows; each was counted, while tasks are one per ASIN and error type.
    // Keep one row per ASIN, preferring one that has an Error, so the header
    // count equals the tasks created.
    const backendKeywordRowsByAsin = new Map();
    const backendRowErrors = (row) => row.data.NumberOfErrors || 0;
    (Array.isArray(data.RankingsData?.BackendKeywordResultArray) ? data.RankingsData.BackendKeywordResultArray : [])
        .forEach((row) => {
            if (!row || !row.asin || !row.data) return;
            const kept = backendKeywordRowsByAsin.get(row.asin);
            if (!kept || backendRowErrors(row) > backendRowErrors(kept)) {
                backendKeywordRowsByAsin.set(row.asin, row);
            }
        });
    const backendKeywordResultArray = [...backendKeywordRowsByAsin.values()];
    if (Array.isArray(backendKeywordResultArray)) {
        backendKeywordResultArray.forEach((elm) => {
            if (!elm || !elm.asin || !elm.data) return;
            
            const asin = elm.asin;
            
            // Skip if product is not active
            if (!activeProductSet.has(asin)) {
                return;
            }
            
            const numberOfErrors = elm.data.NumberOfErrors || 0;
            if (numberOfErrors > 0) {
                TotalRankingerrors += numberOfErrors;

                // OPTIMIZED: Use index lookup for productWiseError instead of array.find()
                // First, we'll check using the seenAsins Set (faster than array.find for large arrays)
                const existingProductIndex = productWiseError.findIndex((p) => p.asin === asin);
                if (existingProductIndex !== -1) {
                    productWiseError[existingProductIndex].errors += numberOfErrors;
                } else {
                    // If product doesn't exist in productWiseError array yet, create it
                    const { data: conversionData, errorCount: conversionErrors } = getConversionErrors(asin);
                    const { data: inventoryData, errorCount: inventoryErrors } = getInventoryErrors(asin);
                    
                    // Accumulate actual error counts if product wasn't processed before
                    if (!seenAsins.has(asin)) {
                        totalErrorInConversion += conversionErrors;
                        totalInventoryErrors += inventoryErrors;
                        seenAsins.add(asin);
                    }
                    // OPTIMIZED: O(1) Map lookup instead of O(n) array.find()
                    const totalProduct = totalProductsByAsinMap.get(asin);
                    const title = totalProduct?.itemName || totalProduct?.title || "N/A";
                    
                    // Add to conversionProductWiseErrors if there are conversion errors
                    if (conversionErrors > 0) {
                        conversionProductWiseErrors.push({
                            ...conversionData,
                            Title: title
                        });
                    }
                    
                    // Add to inventoryProductWiseErrors if there are inventory errors
                    if (inventoryErrors > 0) {
                        inventoryProductWiseErrors.push({
                            ...inventoryData,
                            Title: title
                        });
                    }
                    
                    // OPTIMIZED: O(1) Map lookup instead of O(n) array.find()
                    const imageItem = imageResultMap.get(asin);
                    productWiseError.push({
                        asin,
                        sku: totalProduct?.sku || "N/A",
                        name: title,
                        price: totalProduct?.price || 0,
                        MainImage: imageItem?.data?.MainImage || null,
                        errors: numberOfErrors + conversionErrors + inventoryErrors,
                        rankingErrors: undefined,
                        conversionErrors: conversionData,
                        inventoryErrors: inventoryData,
                        sales: 0,
                        quantity: 0
                    });
                }

                // Note: rankingProductWiseErrors lookup still uses find since it's typically a smaller array
                // and we need to modify it by reference
                let rankingErrors = rankingProductWiseErrors.find((p) => p.asin === asin);
                if (!rankingErrors) {
                    // OPTIMIZED: O(1) Map lookup instead of O(n) array.find()
                    const totalProduct = totalProductsByAsinMap.get(asin);
                    const fallbackTitle =
                        totalProduct?.itemName ||
                        totalProduct?.title ||
                        elm.data?.Title ||
                        "N/A";

                    rankingErrors = {
                        asin,
                        data: {
                            Title: fallbackTitle
                        }
                    };
                    rankingProductWiseErrors.push(rankingErrors);
                }

                if (elm.data.charLim?.status === "Error") {
                    rankingErrors.data.charLim = elm.data.charLim;
                }
                // BackendKeyWordOrAttributesStatus returns a check object; comparing
                // it to the string "Error" never matched, so no duplicate-words task
                // was ever created although NumberOfErrors counted it.
                if (elm.data.dublicateWords?.status === "Error") {
                    rankingErrors.data.dublicateWords = elm.data.dublicateWords;
                }
            }
        });
    }

  
    // Top priority products with issues
    // OPTIMIZED: Use getTop4ProductsByIssuesOptimized() which fetches sales from 
    // AsinWiseSalesForBigAccounts (last 30 days Economics data) and issue counts from 
    // Seller model products using MongoDB aggregation for maximum speed.
    // Falls back to legacy calculation if optimized query returns no data.
    
    let first, second, third, fourth;
    
    // Use optimized results if available (calculated at start of function in parallel)
    if (optimizedTop4 && (optimizedTop4.first || optimizedTop4.second || optimizedTop4.third || optimizedTop4.fourth)) {
        first = optimizedTop4.first;
        second = optimizedTop4.second;
        third = optimizedTop4.third;
        fourth = optimizedTop4.fourth;
        logger.info('Using optimized top 4 products from Economics + Seller aggregation');
    } else {
        // FALLBACK: Legacy calculation using productWiseError from SalesByProducts
        logger.info('Fallback to legacy top 4 calculation (optimized query returned no data)');
        
        const UniqueProductWisError = Array.from(
            new Map(productWiseError.map(obj => [obj.asin, obj])).values()
        )
            .filter(product => product.errors > 0)
            .sort((a, b) => {
                const salesDiff = (b.sales || 0) - (a.sales || 0);
                if (salesDiff !== 0) return salesDiff;
                return (b.errors || 0) - (a.errors || 0);
            });

        const getTopErrorProduct = (errorData, index) =>
            errorData[index]
                ? {
                    asin: errorData[index].asin,
                    name: errorData[index].name || "N/A",
                    errors: errorData[index].errors,
                    sales: errorData[index].sales || 0,
                }
                : null;

        first = getTopErrorProduct(UniqueProductWisError, 0);
        second = getTopErrorProduct(UniqueProductWisError, 1);
        third = getTopErrorProduct(UniqueProductWisError, 2);
        fourth = getTopErrorProduct(UniqueProductWisError, 3);
    }

    // Backend keyword errors are already in both top-4 sources: productWiseError
    // .errors (added above) and the Seller issueCount the optimized query reads,
    // which ProductIssuesService copies from productWiseError. A block here used to
    // add 1 more per backend-keyword error, so a top-4 product showed one error
    // more than its own count and its task list.

    // Calculate profitability and sponsored ads errors (already filtered for active products) with error handling
    let profitabilityErrorsData = { totalErrors: 0, errorDetails: [] };
    let sponsoredAdsErrorsData = { totalErrors: 0, errorDetails: [] };
    // Whether each calculation actually ran. A throw leaves an empty error list that
    // is indistinguishable from "no issues", so task reconcile must not trust it.
    let profitabilityErrorsOk = false;
    let sponsoredAdsErrorsOk = false;
    // Fresh = the per-ASIN map is non-empty after a stale EconomicsMetrics doc was
    // dropped, i.e. it is live DailySkuFinance or a recent doc (resolveAsinFinance's
    // financeFresh, by definition). Without it no profitability verdict is
    // trustworthy, so none is made — and task reconcile must not read "no
    // verdicts" as "every profitability problem was fixed".
    const financeFresh = resolvedAsinFinance.financeFresh;
    
    try {
        profitabilityErrorsData = calculateProfitabilityErrors(profitibilityData, TotalProducts, { financeFresh, cogsMap: data.cogsValues || {} });
        profitabilityErrorsOk = true;
    } catch (error) {
        logger.error("Error calculating profitability errors:", error);
    }
    
    try {
        // Calculate sponsored ads errors using campaign/keyword-level analysis
        // This matches the PPC Dashboard Campaign Analysis logic
        sponsoredAdsErrorsData = calculateSponsoredAdsErrors(
            // High-ACOS is judged on the PPC page's campaign totals when available, so a
            // task and the page agree on which campaigns are over 40%. The date-wise
            // spend totals stay as the fallback and still feed the dashboard charts.
            Array.isArray(data.campaignSpendSales) ? data.campaignSpendSales : campaignWiseTotalSalesAndCost,
            data.adsKeywordsPerformanceData || [],
            data.searchTerms || [],
            data.campaignData || [],
            data.keywords || [],
            { negativeKeywords: data.negetiveKeywords || [], country, referencePrice: medianActivePrice(TotalProducts) }
        );
        sponsoredAdsErrorsOk = true;
    } catch (error) {
        logger.error("Error calculating sponsored ads errors:", error);
    }

    const dashboardData = {
        Country: data.Country || "US",
        createdAccountDate: data.createdAccountDate || null,
        Brand: data.Brand || null, // Add brand name to dashboard data
        accountHealthPercentage,
        accountFinance,
        totalErrorInAccount,
        totalErrorInConversion,
        TotalRankingerrors,
        totalInventoryErrors,
        first,
        second,
        third,
        fourth,
        productsWithOutBuyboxError: productsWithoutBuyBoxCount, // Use MCP BuyBox count if available
        productsWithoutBuyBox: productsWithoutBuyBoxCount, // Also set this for frontend compatibility
        productsWithoutBuyBox: productsWithoutBuyBoxCount, // Add explicit field for frontend
        buyBoxData: data.BuyBoxData || null, // Include full BuyBox data for frontend
        amazonReadyProducts,
        TotalProduct: TotalProducts,
        ActiveProducts: activeProducts,
        // Live economics (fresh EconomicsMetrics or DailySkuFinance); null = no data.
        TotalWeeklySale: economicsData.totalSales ?? data.FinanceData?.Total_Sales ?? null,
        TotalSales: data.TotalSales || [],
        reimbustment: data.Reimburstment || { totalReimbursement: 0 },
        productWiseError: productWiseError,
        rankingProductWiseErrors: rankingProductWiseErrors,
        conversionProductWiseErrors: conversionProductWiseErrors,
        inventoryProductWiseErrors: inventoryProductWiseErrors,
        InventoryAnalysis: activeInventoryAnalysis,
        AccountErrors: data.AccountData?.accountHealth || {},
        // Calendar date range from DataFetchTracking (via Analyse.js)
        // No calculation - these dates come directly from the database
        startDate: data.startDate || new Date().toISOString().split('T')[0],
        endDate: data.endDate || new Date().toISOString().split('T')[0],
        profitibilityData: profitibilityData,
        sponsoredAdsMetrics: sponsoredAdsMetrics,
        negativeKeywordsMetrics: negativeKeywordsMetrics,
        ProductWiseSponsoredAdsGraphData: data.ProductWiseSponsoredAdsGraphData || [],
        totalProfitabilityErrors: profitabilityErrorsData.totalErrors,
        totalSponsoredAdsErrors: sponsoredAdsErrorsData.totalErrors,
        totalProfitabilityRecoverableAmount: profitabilityErrorsData.totalAmount || 0,
        totalSponsoredAdsRecoverableAmount: sponsoredAdsErrorsData.totalAmount || 0,
        totalInventoryRecoverableAmount: totalInventoryRecoverableAmount || 0,
        // Capital locked in unsellable stock — reported separately from profit.
        totalInventoryCapitalAmount: totalInventoryCapitalAmount || 0,
        totalConversionRecoverableAmount: totalConversionRecoverableAmount || 0,
        ProductWiseSponsoredAds: activeProductWiseSponsoredAds,
        profitabilityErrorDetails: profitabilityErrorsData.errorDetails,
        sponsoredAdsErrorDetails: sponsoredAdsErrorsData.errorDetails,
        keywords: data.keywords || [],
        searchTerms: data.searchTerms || [],
        campaignData: data.campaignData || [],
        adsKeywordsPerformanceData: (() => {
            const adsData = data.adsKeywordsPerformanceData || [];
            logger.info('=== DEBUG: adsKeywordsPerformanceData in DashboardCalculation ===');
            logger.info(`adsKeywordsPerformanceData length: ${adsData.length}`);
            if (adsData.length > 0) {
                logger.info('Sample keyword:', JSON.stringify(adsData[0]));
                const wastedCount = adsData.filter(k => {
                    const cost = parseFloat(k.cost) || 0;
                    const sales = parseFloat(k.attributedSales30d) || 0;
                    return cost > 0 && sales < 0.01;
                }).length;
                logger.info(`Keywords matching wasted criteria: ${wastedCount}`);
            }
            return adsData;
        })(),
        GetOrderData: data.GetOrderData || [],
        dateWiseTotalCosts: dateWiseTotalCosts,
        campaignWiseTotalSalesAndCost: campaignWiseTotalSalesAndCost,
        negetiveKeywords: data.negetiveKeywords || [],
        AdsGroupData: data.AdsGroupData || [],
        keywordTrackingData: data.keywordTrackingData || {},
        isEmptyData: false,
        dataAvailabilityStatus: 'DATA_AVAILABLE',
        DifferenceData: data.DifferenceData || 0,
        // New: EconomicsMetrics data for dashboard boxes and profitability page
        // NOTE: For big accounts (isBig=true), asinWiseSales is NOT included to avoid memory issues
        // The aggregated asinPpcSales is used instead for calculations
        economicsMetrics: data.EconomicsMetrics ? {
            totalSales: data.EconomicsMetrics.totalSales,
            grossProfit: data.EconomicsMetrics.grossProfit,
            ppcSpent: data.EconomicsMetrics.ppcSpent,
            fbaFees: data.EconomicsMetrics.fbaFees,
            storageFees: data.EconomicsMetrics.storageFees,
            totalFees: data.EconomicsMetrics.totalFees,
            amazonFees: data.EconomicsMetrics.amazonFees,
            refunds: data.EconomicsMetrics.refunds,
            datewiseSales: data.EconomicsMetrics.datewiseSales,
            datewiseGrossProfit: data.EconomicsMetrics.datewiseGrossProfit,
            // For big accounts, don't include asinWiseSales to avoid memory issues (can be 15,000+ records)
            asinWiseSales: data.EconomicsMetrics.isBig ? [] : (data.EconomicsMetrics.asinWiseSales || []),
            dateRange: data.EconomicsMetrics.dateRange,
            isBig: data.EconomicsMetrics.isBig || false
        } : null,
        // New: ACOS and TACOS calculated from EconomicsMetrics PPC data
        acos: sponsoredAdsMetrics.acos || 0,
        tacos: sponsoredAdsMetrics.tacos || 0,
        // All seller accounts for account switching
        AllSellerAccounts: data.AllSellerAccounts || []
    };

    logger.info(`Dashboard data processed successfully with ${activeProducts.length} active products`);
    
    // tasks-logics.xlsx detectors. A no-op ({ tasks: [], coverage: {} }) unless Analyse
    // attached KpiInputs for an enabled wave (kpi/kpiGate.js).
    let kpiResult = { tasks: [], coverage: {} };
    try {
        kpiResult = runKpiDetectors(data, {
            salesByAsin: economicsData.asinPpcSales || {},
            financeFresh,
            profitRows: profitibilityData,
            cogsMap: data.cogsValues || {},
            country,
            userId
        });
    } catch (error) {
        logger.error('Error running KPI detectors:', { message: error.message });
    }

    // Call CreateTask service if userId is provided and writes are wanted
    let tasksRebuilt = false;
    // How old the AI views must be before this change regenerates them. 0 for a full
    // build; reconcile asks for more so routine drift does not buy an LLM call daily.
    let taskAiRefreshMinIntervalHours = 0;
    // The detected issues every task comes from. Built once: persisted below, or, for
    // a preview (persistTasks: false), turned into the task list without writing.
    const taskSources = {
        rankingProductWiseErrors: rankingProductWiseErrors,
        conversionProductWiseErrors: conversionProductWiseErrors,
        inventoryProductWiseErrors: inventoryProductWiseErrors,
        profitabilityErrorDetails: profitabilityErrorsData.errorDetails,
        sponsoredAdsErrorDetails: sponsoredAdsErrorsData.errorDetails,
        // Per-order negative feedback (weekly report) replaces the account-level
        // "your negative feedback count rose" task once it has been read.
        AccountErrors: kpiResult.coverage?.['kpi.sellerFeedback'] === true
            ? withoutKey(data.AccountData?.accountHealth || {}, 'negativeFeedbacks')
            : (data.AccountData?.accountHealth || {}),
        kpiTasks: kpiResult.tasks,
        TotalProducts: TotalProducts
    };
    let previewTasks;
    let detectedTasks = null;
    try {
        detectedTasks = CreateTaskService.generateAllTasks(taskSources);
        if (!persistTasks) previewTasks = detectedTasks;
    } catch (error) {
        logger.error('Error generating tasks from detected issues:', { message: error.message });
    }

    // tasks-logics.xlsx "Amazon Ready Products": ASINs with no open P1-P3 task. A
    // P4 (polish) task no longer costs a product the badge; any task type, listing
    // or not, does from P3 up. Falls back to the listing-check list when the
    // candidates or the task list are unavailable.
    const candidates = data.ConversionData?.AmazonReadyCandidates;
    if (Array.isArray(candidates) && Array.isArray(detectedTasks)) {
        const blocked = new Set(detectedTasks
            .filter(t => t?.asin && blocksAmazonReady(priorityLevelFor(t)))
            .map(t => t.asin));
        dashboardData.amazonReadyProducts = candidates.filter(asin => activeProductSet.has(asin) && !blocked.has(asin));
    }

    // Central fetch: tasks are built only from complete data. While one kind (sales and fees, Ads from BidBison, refunds from Refunzo)
    // has not arrived for the same days, the previous tasks stay as they are (ESF_TASKS_WAIT_FOR_DATA).
    // Applies to the forced daily rebuild too; never to an account with no tasks yet, never longer than 48 hours (DataState.holdTasks).
    let holdTasks = false;
    if (userId && persistTasks && country && region) {
        try {
            const DataState = require('../Platform/DataState.js');
            if (DataState.tasksWaitForData()) {
                const decision = await DataState.holdTasks(userId, country, region);
                holdTasks = decision.hold;
                if (holdTasks) logger.info(`Tasks kept as they are for user ${userId} ${country}-${region}: data not complete for the same days yet`, { kinds: decision.kinds });
                else if (decision.reason === 'waited_too_long') logger.warn(`Tasks built for user ${userId} ${country}-${region} after waiting 48 hours for data to be complete`, { kinds: decision.kinds });
            }
        } catch (error) {
            logger.warn(`Task data check failed for user ${userId}, building tasks as before: ${error.message}`);
        }
    }

    if (userId && persistTasks && !holdTasks) {
        try {
            logger.info(`Creating tasks for user: ${userId}`);
            const taskResult = await CreateTaskService.createTasksFromCalculateServiceData(userId, {
                ...taskSources,
                forceReconcile: forceTaskReconcile,
                coverage: {
                    ...buildTaskCoverage(data, {
                        activeProductSet,
                        profitabilityRows: profitibilityData,
                        profitabilityOk: profitabilityErrorsOk,
                        financeFresh,
                        // The rows high-ACOS was actually judged on (the PPC page's campaign
                        // totals when available), so coverage describes the real input.
                        campaignRows: Array.isArray(data.campaignSpendSales) ? data.campaignSpendSales : campaignWiseTotalSalesAndCost,
                        sponsoredAdsOk: sponsoredAdsErrorsOk,
                        country
                    }),
                    ...kpiResult.coverage
                }
            }, country, region);
            // Only a full rebuild changes what the derived AI views summarise; stays
            // false if task creation threw, so a failed build never triggers them.
            tasksRebuilt = taskResult?.tasksRebuilt === true;
            taskAiRefreshMinIntervalHours = Number(taskResult?.aiRefreshMinIntervalHours) || 0;
            logger.info(`Tasks created successfully for user: ${userId}`, { tasksRebuilt });
        } catch (error) {
            logger.error("Error creating tasks:", {
                message: error.message,
                stack: error.stack,
                name: error.name
            });
            // Don't throw error to avoid affecting the main functionality
        }
    }
    
    // The issue totals are the OPEN TASKS, the same list the Tasks page shows (see TaskCounts). The
    // per-check totals computed above stay available to the issue detail data, but everything that
    // reads these six fields (history, weekly email, issue summary, reports) gets the task counts.
    // A marketplace with no tasks yet keeps the computed numbers.
    if (userId) {
        try {
            const { getOpenTaskCounts, fieldsFromCounts } = require('./TaskCounts.js');
            const taskCounts = await getOpenTaskCounts(userId, country, region);
            if (taskCounts && taskCounts.hasTasks) Object.assign(dashboardData, fieldsFromCounts(taskCounts).dashboard);
        } catch (error) {
            logger.warn('Could not read open task counts for the issue totals', { message: error.message });
        }
    }

    const totalCalcTime = Date.now() - calcStartTime;
    logger.info(`[PERF] DashboardCalculation TOTAL time: ${totalCalcTime}ms`);
    logger.info("=== DashboardCalculation: Returning dashboard data ===");
    // kpiTasks is for previews (persistTasks: false); page callers read dashboardData only.
    // kpiTasks / previewTasks are for previews (persistTasks: false); page callers read dashboardData only.
    return { dashboardData, tasksRebuilt, taskAiRefreshMinIntervalHours, kpiTasks: kpiResult.tasks, kpiStaleSources: kpiResult.staleSources || [], kpiDataFaults: kpiResult.dataFaults || [], previewTasks };
};

module.exports = {
    analyseData,
    buildTaskCoverage,
    calculateDateWiseTotalCosts,
    calculateCampaignWiseTotalSalesAndCost,
    calculateProfitabilityErrors,
    calculateSponsoredAdsErrors,
    getPpcSalesFromEconomics,
    calculateAcos,
    calculateTacos,
    getTop4ProductsByIssuesOptimized,
    getTop4ProductsBySalesWithIssuesOptimized
};

