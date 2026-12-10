const { getRedisClient } = require('../config/redisConn');
const logger = require('../utils/Logger.js');

/**
 * Page-specific cache middleware
 * Creates separate cache entries for each page type (dashboard, profitability, ppc, etc.)
 * This allows serving cached data for pages that haven't changed while recalculating others
 * 
 * @param {number} cacheDurationInSeconds - Cache TTL in seconds (default: 1 hour)
 * @param {string} pageType - Optional page type for page-specific caching
 */
const analyseDataCache = (cacheDurationInSeconds = 3600, pageType = 'dashboard') => {
    return async (req, res, next) => {
        try {
            const userId = req.userId;
            const country = req.country;
            const region = req.region;
            const adminId = req.adminId;

            if (!userId || !country || !region) {
                logger.warn('Missing required parameters for cache check');
                return next();
            }

            // Create a unique cache key based on userId, country, region, adminId, and page type
            // For paginated endpoints (like your-products), include page and limit in cache key
            let cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}`;
            
            // For your-products endpoint, include status filter and pagination params
            // IMPORTANT: Only cache page 1 - Load More requests (page > 1) bypass cache for data consistency
            if (pageType === 'your-products') {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 20;
                const status = req.query.status || 'all'; // Include status filter in cache key (differentiates tabs)
                
                // Only cache page 1 - bypass cache for Load More (page > 1)
                if (page === 1) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:status${status}:page${page}:limit${limit}`;
                } else {
                    // Skip caching for page > 1 (Load More requests) - always fetch fresh data
                    logger.info(`Skipping cache for your-products page ${page}, status: ${status} (Load More request)`);
                    return next();
                }
            }
            
            // For issues-by-product endpoint, include comparison param in cache key
            // This ensures WoW and MoM comparisons get separate cache entries
            if (pageType === 'issues-by-product') {
                const comparison = req.query.comparison || 'none';
                cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:comparison${comparison}`;
            }

            // For ppc-summary endpoint, include the Calendar date range in the
            // cache key so each (startDate, endDate) window has its own slot.
            // Without this, picking a new range from the Calendar would return a
            // cached response computed over the previous range.
            if (pageType === 'ppc-summary') {
                const startDate = (req.query.startDate || '').toString().trim();
                const endDate = (req.query.endDate || '').toString().trim();
                if (startDate || endDate) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:start${startDate || 'none'}:end${endDate || 'none'}`;
                }
            }

            // Same date-range awareness for ppc-tab-counts — counts depend on
            // the selected Calendar window (e.g., zero-sales search terms in
            // April 1-30 vs May 1-15). Cache must distinguish those windows.
            if (pageType === 'ppc-tab-counts' || pageType === 'ppc-wasted-campaigns') {
                const startDate = (req.query.startDate || '').toString().trim();
                const endDate = (req.query.endDate || '').toString().trim();
                if (startDate || endDate) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:start${startDate || 'none'}:end${endDate || 'none'}`;
                }
            }

            if (pageType === 'ppc-asin-daily') {
                const startDate = (req.query.startDate || '').toString().trim();
                const endDate = (req.query.endDate || '').toString().trim();
                if (startDate || endDate) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:start${startDate || 'none'}:end${endDate || 'none'}`;
                }
            }
            
            // For your-products-v2/products endpoint, include status + page + limit in cache key
            if (pageType === 'your-products-v2-products') {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 20;
                const status = req.query.status || 'Active';
                
                // Only cache page 1 - Load More (page > 1) bypasses cache
                if (page === 1) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:status${status}:page${page}:limit${limit}`;
                } else {
                    logger.info(`[v2] Skipping cache for your-products-v2/products page ${page}, status: ${status}`);
                    return next();
                }
            }
            
            // For your-products-v3 paginated endpoints (active, inactive, incomplete, non-sellable, without-aplus, not-targeted-in-ads, optimization)
            // Cache only page 1 - Load More (page > 1) bypasses cache
            const v3PaginatedTypes = ['your-products-v3-active', 'your-products-v3-inactive', 'your-products-v3-incomplete', 'your-products-v3-non-sellable', 'your-products-v3-without-aplus', 'your-products-v3-not-targeted-in-ads', 'your-products-v3-optimization'];
            if (v3PaginatedTypes.includes(pageType)) {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 20;
                const search = (req.query.search || '').toString().trim();

                // Only cache page 1 - Load More (page > 1) bypasses cache
                // IMPORTANT: when search is present, bypass cache to avoid mixing queries
                if (search) {
                    logger.info(`[v3] Skipping cache for ${pageType} (search query present)`);
                    return next();
                }

                if (page === 1) {
                    // Suffix versions the response shape (image/issues/sales fields added to these
                    // endpoints). Bump it whenever a field is added/removed so old cached JSON is
                    // never served under the new key - it just goes unused and expires via TTL.
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:page${page}:limit${limit}:v3`;
                } else {
                    logger.info(`[v3] Skipping cache for ${pageType} page ${page}`);
                    return next();
                }
            }
            
            // For PPC Campaign Analysis paginated endpoints
            // Cache only page 1 - page > 1 bypasses cache for fresh data
            const ppcPaginatedTypes = ['ppc-high-acos', 'ppc-wasted-spend', 'ppc-no-negatives', 'ppc-top-keywords', 'ppc-zero-sales', 'ppc-auto-insights'];
            if (ppcPaginatedTypes.includes(pageType)) {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 10;
                const startDate = req.query.startDate || 'all';
                const endDate = req.query.endDate || 'all';

                // Only cache page 1 - page > 1 bypasses cache
                if (page === 1) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:page${page}:limit${limit}:sd${startDate}:ed${endDate}`;
                } else {
                    logger.info(`[PPC] Skipping cache for ${pageType} page ${page}`);
                    return next();
                }
            }
            
            // For Issues paginated endpoints (Category page)
            // Cache only page 1 - page > 1 bypasses cache for Load More functionality
            const issuesPaginatedTypes = ['issues-ranking', 'issues-conversion', 'issues-inventory', 'issues-products'];
            if (issuesPaginatedTypes.includes(pageType)) {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 10;
                
                // Only cache page 1 - page > 1 bypasses cache
                if (page === 1) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:page${page}:limit${limit}`;
                } else {
                    logger.info(`[Issues] Skipping cache for ${pageType} page ${page}`);
                    return next();
                }
            }
            
            // For profitability-table paginated endpoint
            // Cache only page 1 - page > 1 bypasses cache for proper pagination
            if (pageType === 'profitability-table') {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 10;
                
                // Only cache page 1 - page > 1 bypasses cache
                if (page === 1) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:page${page}:limit${limit}`;
                } else {
                    logger.info(`[Profitability] Skipping cache for ${pageType} page ${page}`);
                    return next();
                }
            }
            
            // For profitability-issues paginated endpoint
            // Cache only page 1 - page > 1 bypasses cache for proper pagination
            if (pageType === 'profitability-issues') {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 10;
                
                // Only cache page 1 - page > 1 bypasses cache
                if (page === 1) {
                    cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:page${page}:limit${limit}`;
                } else {
                    logger.info(`[Profitability] Skipping cache for ${pageType} page ${page}`);
                    return next();
                }
            }
            
            // For PPC metrics filter endpoint - include date range in cache key
            if (pageType === 'ppc-metrics-filter') {
                const startDate = req.query.startDate || 'default';
                const endDate = req.query.endDate || 'default';
                cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:${startDate}:${endDate}`;
            }
            
            // For PPC units sold filter endpoint - include date range in cache key
            if (pageType === 'ppc-units-sold-filter') {
                const startDate = req.query.startDate || 'default';
                const endDate = req.query.endDate || 'default';
                cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}:${startDate}:${endDate}`;
            }
            
            // The reimbursement summary answers differently for each limit / page / category /
            // summaryOnly, so each combination gets its own slot. A request with none of them
            // keeps the plain key. Without this, a cached 20-row answer was served to a
            // request for every row (and a totals-only answer to a request for rows).
            if (pageType === 'reimbursement-summary') {
                const q = req.query || {};
                const parts = ['limit', 'page', 'category', 'summaryOnly']
                    .filter((k) => q[k] !== undefined && q[k] !== '')
                    .map((k) => `${k}${String(q[k]).toLowerCase()}`);
                if (parts.length) {
                    cacheKey = `${cacheKey}:${parts.join(':')}`;
                }
            }
            
            const redisClient = getRedisClient();
            
            // Allow client to bypass cache for issues-by-product (e.g. after server deploy with recommendation text changes)
            const skipCacheRead = pageType === 'issues-by-product' && req.query.forceRefresh === 'true';
            if (skipCacheRead) {
                logger.info(`Bypassing cache for ${pageType} (forceRefresh=true)`);
            }
            
            // Try to get cached data (unless bypass requested)
            const cachedData = skipCacheRead ? null : await redisClient.get(cacheKey);
            
            if (cachedData) {
                logger.info(`Cache hit for key: ${cacheKey}`);
                // Same body as before ({statusCode, data, message, success}), written around the
                // stored JSON instead of parsing it and serialising it again.
                return res
                    .status(200)
                    .type('application/json')
                    .send(`{"statusCode":200,"data":${cachedData},"message":"Data is fetched successfully (from cache)","success":true}`);
            }

            logger.info(`Cache miss for key: ${cacheKey}`);
            
            // Store the original res.json method
            const originalJson = res.json;
            
            // Override res.json to intercept the response
            res.json = function(responseData) {
                // Check if this is a successful response from the analyse controller
                if (responseData && responseData.statusCode === 200 && responseData.data) {
                    const serialized = JSON.stringify(responseData.data);
                    if (responseData.data.awaitingRefresh) {
                        // A stand-in while a fresh copy is built in the background: the next
                        // load must ask again, not get this for an hour.
                        logger.info(`Not caching ${cacheKey}: awaiting a background refresh`);
                    } else if (Buffer.byteLength(serialized) > MAX_CACHED_RESPONSE_BYTES) {
                        logger.info(`Not caching ${cacheKey}: ${Math.round(Buffer.byteLength(serialized) / 1024)} KB is over the cache limit`);
                    } else {
                        redisClient.setEx(cacheKey, cacheDurationInSeconds, serialized)
                            .then(() => {
                                logger.info(`Data cached successfully for key: ${cacheKey}`);
                            })
                            .catch((error) => {
                                logger.error(`Failed to cache data for key: ${cacheKey}`, error);
                            });
                    }
                }
                
                // Call the original res.json with the response data
                return originalJson.call(this, responseData);
            };
            
            // Continue to the next middleware/controller
            next();
            
        } catch (error) {
            logger.error('Redis cache middleware error:', error);
            // Continue without caching if Redis fails
            next();
        }
    };
};

// Responses bigger than this are not cached: storing and re-reading them cost more than they
// saved, and they crowd the cache (one phase-3 response used to be 31 MB).
const MAX_CACHED_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Every key matching `pattern`, by SCAN (never KEYS, which blocks Redis while it walks every key). */
const scanKeys = async (redisClient, pattern) => {
    const keys = [];
    for await (const batch of redisClient.scanIterator({ MATCH: pattern, COUNT: 500 })) {
        // node-redis v4 yields one key, v5 a batch.
        keys.push(...(Array.isArray(batch) ? batch : [batch]));
    }
    return keys;
};

const deleteKeys = async (redisClient, keys) => {
    for (let i = 0; i < keys.length; i += 500) {
        await redisClient.del(keys.slice(i, i + 500));
    }
};

/**
 * Clear every cached page of one marketplace (and the combined Dashboard that includes it).
 * Called after a data refresh so the pages show the new data, not the last hour's.
 *
 * One pattern per kind of key, found by SCAN: every page type, every admin viewing the account
 * (adminId), every page/date-range variant. The old list named each page type and adminId=null
 * only, so new pages and admin views kept stale data.
 */
const clearAnalyseCache = async (userId, country, region, adminId = null) => {
    try {
        const redisClient = getRedisClient();
        const patterns = [
            `analyse_data:*:${userId}:${country}:${region}:*`,
            // legacy key format (analyse_data:user:country:region:admin)
            `analyse_data:${userId}:${country}:${region}:*`,
            // The "All marketplaces" Dashboard includes this marketplace, whatever hint currency it
            // was built for, and this marketplace's raw snapshot (see MarketplaceComparisonService).
            `analyse_data:dashboard-marketplaces:${userId}:*`,
            `dash_snapshot:${userId}:${country}:${region}:*`,
        ];
        let cleared = 0;
        for (const pattern of patterns) {
            try {
                const keys = await scanKeys(redisClient, pattern);
                if (keys.length > 0) {
                    await deleteKeys(redisClient, keys);
                    cleared += keys.length;
                }
            } catch (patternError) {
                logger.warn(`Could not clear cache pattern ${pattern}:`, patternError.message);
            }
        }
        // ProfitabilityService's own cache
        await redisClient.del(`profitability-table-full:${userId}:${country}:${region}`);
        logger.info(`All caches cleared for user: ${userId}, country: ${country}, region: ${region} (${cleared} keys)`);
    } catch (error) {
        logger.error('Failed to clear cache:', error);
    }
};

/**
 * A task of this marketplace changed (ticked done, fixed on Amazon, closed by the team): drop the
 * cached pages built from the task list, so the next load shows it gone rather than an hour later.
 * Narrower than clearAnalyseCache: sales, ads and finance pages are untouched.
 */
const clearTaskViewCaches = async (userId, country, region) => {
    try {
        const redisClient = getRedisClient();
        const patterns = ['top-opportunities', 'top-products', 'issues-account', 'issues-summary', 'tasks']
            .map((pageType) => `analyse_data:${pageType}:${userId}:${country}:${region}:*`)
            .concat([
                `analyse_data:dashboard-marketplaces:${userId}:*`,
                `dash_snapshot:${userId}:${country}:${region}:*`,
            ]);
        for (const pattern of patterns) {
            const keys = await scanKeys(redisClient, pattern);
            if (keys.length > 0) await deleteKeys(redisClient, keys);
        }
    } catch (error) {
        logger.warn('Failed to clear task view caches:', error.message);
    }
};

/**
 * Clear cache for a specific page type only
 */
const clearPageCache = async (userId, country, region, pageType, adminId = null) => {
    try {
        const cacheKey = `analyse_data:${pageType}:${userId}:${country}:${region}:${adminId || 'null'}`;
        const redisClient = getRedisClient();
        
        await redisClient.del(cacheKey);
        logger.info(`Cache cleared for key: ${cacheKey}`);
    } catch (error) {
        logger.error('Failed to clear page cache:', error);
    }
};

module.exports = { analyseDataCache, clearAnalyseCache, clearTaskViewCaches, clearPageCache, MAX_CACHED_RESPONSE_BYTES }; 