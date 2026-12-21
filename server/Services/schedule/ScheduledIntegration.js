/**
 * ScheduledIntegration.js
 * 
 * Scheduled version of Integration service that only calls functions
 * based on the day of the week schedule.
 * 
 * This service is used by workers for automatic daily updates.
 * For new user registration, use Integration.js instead.
 */

const { generateAccessToken } = require('../Sp_API/GenerateTokens.js');
const authCache = require('../../utils/authCache.js');
const getTemporaryCredentials = require('../../utils/GenerateTemporaryCredentials.js');
const logger = require('../../utils/Logger.js');
const { calculateAndStoreTopOpportunities } = require('../AI/TopOpportunitiesService.js');
const { calculateAndStoreTopProducts } = require('../AI/TopProductsService.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const { summarizeProducts } = require('../../shared/productCounts.js');
const { URIs, marketplaceConfig, spapiRegions } = require('../../controllers/config/config.js');
const tokenManager = require('../../utils/TokenManager.js');
const LoggingHelper = require('../../utils/LoggingHelper.js');
const { getFunctionsForDay, shouldRunFunction } = require('./ScheduleConfig.js');
// Use service layers for models that can hit 16MB limit
const { saveListingItemsData } = require('../products/ListingItemsService.js');
const { getProductWiseSponsoredAdsData } = require('../amazon-ads/ProductWiseSponsoredAdsService.js');
const { GetListingItemIssuesForInactive } = require('../Sp_API/GetListingItemsIssues.js');
const limit = require('promise-limit')(3); // Limit to 3 concurrent promises

// Sunday safety net for the AI views: regenerate only if the stored view is older
// than this. It must EXCEED the widest gap between a rebuild and the following sweep,
// or the net re-generates views that are already current. That widest gap is 144h (an
// account rebuilding on Monday); a Sunday rebuild never reaches the net because it
// takes the tasksRebuilt branch in the same run. 168h clears 144h with a day to spare
// while still catching an account whose weekly rebuild stopped landing.
const STALE_AI_VIEW_HOURS = Number(process.env.AI_VIEW_STALE_HOURS) || 24 * 7;
const DataFetchTrackingService = require('../system/DataFetchTrackingService.js');
const { runFbaInventorySyncForMarketplace } = require('../Sp_API/FbaInventoryStorageService.js');
// Incremental dashboard slice writes — additive, non-fatal (see DashboardSliceService).
const dashboardSliceService = require('../dashboard/DashboardSliceService.js');
const { financeAsyncEnabledFor, adsAsyncEnabledFor } = require('../../utils/asyncFinanceGate.js');
const { credentialSkipModeFor, MODES: CREDENTIAL_MODES } = require('../../utils/credentialSkipGate.js');
const { marketplaceTodayStr, marketplaceYesterdayStr, adsSettledYesterdayStr, addDaysToDateStr } = require('../../utils/marketplaceTimezone.js');

// How many days (ending on the last SETTLED day) the daily ads phase re-fetches. Amazon keeps
// restating ads data after the fact — conversions attributed up to 14 days after the click, and
// invalid clicks/impressions credited back for weeks — and 15 days left days 1–15 of every month
// stale (Buoy Up, Nov 2026: +1…+23 impressions a day and one extra click, vs Amazon). 30 matches
// the Ads API's 31-day limit for one report; the weekly deep pass (freshnessSweeper) covers days
// 31–59. Env ADS_RESYNC_DAYS to tune (15 = the old window). Defined in utils/adsResyncConfig.js
// so the sweeper's deep pass lines up with it.
const { ADS_RESYNC_DAYS } = require('../../utils/adsResyncConfig.js');
// The daily finance sync window, shared by the inline (fetchScheduledApiData) and async
// (sched_finance) paths so they cannot drift — the async path once ran with resyncDays 0 and never
// re-checked late refunds. Why each value is what it is: the comment above the financeSync call in
// fetchScheduledApiData. maxIncrementalDays must stay >= resyncDays.
const FINANCE_DAILY_SYNC_OPTS = Object.freeze({ backfillDays: 30, maxIncrementalDays: 14, resyncDays: 14 });
const { SLICE_KEYS } = dashboardSliceService;

class ScheduledIntegration {
    /**
     * The daily ads re-fetch window: ADS_RESYNC_DAYS days ending on the last SETTLED marketplace day
     * (yesterday once ADS_SETTLE_HOURS have passed since local midnight, the day before until then —
     * ads data for the day that just ended is partial at first). The sweeper fills the newest day in
     * once it has settled. One definition for the inline and async ads paths.
     */
    static _adsResyncWindow(Country) {
        const endDate = adsSettledYesterdayStr(Country);
        return { startDate: addDaysToDateStr(endDate, -(ADS_RESYNC_DAYS - 1)), endDate };
    }

    /**
     * The window an ads catch-up job covers: a single `catchupDate`, or a `catchupRange` of at most
     * 31 days (one Ads API report). Null when neither is valid.
     */
    static _adsCatchupRange(phaseData = {}) {
        const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
        const r = phaseData?.catchupRange;
        if (r) {
            if (!isDay(r.startDate) || !isDay(r.endDate) || r.startDate > r.endDate) return null;
            const days = (Date.parse(`${r.endDate}T00:00:00Z`) - Date.parse(`${r.startDate}T00:00:00Z`)) / 86400000 + 1;
            return days <= 31 ? { startDate: r.startDate, endDate: r.endDate } : null;
        }
        const d = phaseData?.catchupDate;
        return isDay(d) ? { startDate: d, endDate: d } : null;
    }

    /**
     * The result recorded for a service that could not run because its token is null — shared by
     * the inline path (fetchScheduledApiData) and the async runners so both record the same thing.
     *
     *   notConnected && CREDENTIAL_SKIP_MODE=on  → `skipped` (left out of finalize and the
     *                                               daily-complete gate)
     *   notConnected && dry_run                  → legacy failure tagged `wouldSkip`
     *   otherwise (off, or the exchange failed)  → plain failure, so the day retries
     *
     * `success:false` is kept on every shape so older readers stay correct.
     */
    static _missingTokenResult(userId, error, notConnected, reason) {
        const mode = credentialSkipModeFor(userId);
        if (!notConnected || mode === CREDENTIAL_MODES.OFF) return { success: false, data: null, error };
        if (mode === CREDENTIAL_MODES.ON) return { success: false, skipped: true, reason, data: null, error };
        return { success: false, wouldSkip: true, reason, data: null, error };
    }

    /**
     * Get scheduled API data based on day of week
     * @param {string} userId - User ID
     * @param {string} Region - Region (NA, EU, FE)
     * @param {string} Country - Country code
     * @param {number} [overrideDayOfWeek] - Optional: Override day of week for testing (0=Sunday, 6=Saturday)
     * @returns {Object} Result object with data and status
     */
    static async getScheduledApiData(userId, Region, Country, overrideDayOfWeek = undefined) {
        // Initialize logging session
        let loggingHelper = null;
        try {
            loggingHelper = new LoggingHelper(userId, Region, Country);
            await loggingHelper.initSession();
            loggingHelper.logFunctionStart('ScheduledIntegration.getScheduledApiData', {
                userId,
                region: Region,
                country: Country,
                requestOrigin: 'scheduled_worker'
            });
        } catch (loggingError) {
            logger.warn('Failed to initialize logging session', { error: loggingError.message, userId });
        }

        // Track data fetch for calendar-affecting services (defined outside try for catch access)
        let trackingEntry = null;

        try {
            // Get current day of week (0 = Sunday, 6 = Saturday)
            // Allow override for testing purposes
            const dayOfWeek = overrideDayOfWeek !== undefined ? overrideDayOfWeek : new Date().getDay();
            const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            const dayName = dayNames[dayOfWeek];
            if (overrideDayOfWeek !== undefined) {
                logger.info(`ScheduledIntegration: Testing for ${dayName} (day ${dayOfWeek}) - SIMULATED`, { userId, Region, Country });
            } else {
                logger.info(`ScheduledIntegration: Processing for ${dayName} (day ${dayOfWeek})`, { userId, Region, Country });
            }

            // Validate inputs
            const validationResult = await this.validateInputs(userId, Region, Country);
            if (!validationResult.success) {
                if (loggingHelper) {
                    loggingHelper.logFunctionError('validation', new Error(validationResult.error));
                }
                return {
                    success: false,
                    statusCode: validationResult.statusCode,
                    error: validationResult.error
                };
            }

            // Get configuration
            const config = this.getConfiguration(Region, Country);
            if (!config.success) {
                if (loggingHelper) {
                    loggingHelper.logFunctionError('configuration', new Error(config.error));
                }
                return {
                    success: false,
                    statusCode: config.statusCode,
                    error: config.error
                };
            }

            const { Base_URI, Marketplace_Id, regionConfig, marketplaceIds } = config;

            // Get seller data and tokens
            const sellerDataResult = await this.getSellerDataAndTokens(userId, Region, Country);
            if (!sellerDataResult.success) {
                if (loggingHelper) {
                    loggingHelper.logFunctionError('getSellerData', new Error(sellerDataResult.error));
                }
                return {
                    success: false,
                    statusCode: sellerDataResult.statusCode,
                    error: sellerDataResult.error
                };
            }

            const { RefreshToken, AdsRefreshToken, ProfileId, sellerId } = sellerDataResult;

            // Generate AWS credentials
            const credentialsResult = await this.generateCredentials(regionConfig, loggingHelper);
            if (!credentialsResult.success) {
                return {
                    success: false,
                    statusCode: credentialsResult.statusCode,
                    error: credentialsResult.error
                };
            }

            const credentials = credentialsResult.credentials;

            // Generate access tokens
            const tokenResult = await this.generateTokens(userId, RefreshToken, AdsRefreshToken, loggingHelper);
            if (!tokenResult.success) {
                return {
                    success: false,
                    statusCode: tokenResult.statusCode,
                    error: tokenResult.error
                };
            }

            const { AccessToken, AdsAccessToken } = tokenResult;

            // Initialize TokenManager
            tokenManager.setTokens(userId, AccessToken, AdsAccessToken, RefreshToken, AdsRefreshToken);

            // Start tracking ONLY on Mon/Wed/Fri when calendar-affecting services run
            // Calendar-affecting services: mcpEconomicsData, ppcMetricsAggregated, ppcSpendsDateWise,
            // adsKeywordsPerformanceData, searchKeywords, ppcSpendsBySKU, campaignData
            // These are the only services whose data can be filtered by calendar date range
            const isCalendarAffectingDay = dayOfWeek === 1 || dayOfWeek === 3 || dayOfWeek === 5; // Mon/Wed/Fri
            
            if (isCalendarAffectingDay) {
                // Use Pacific-time "yesterday" to match FinanceService's date logic
                const { getDefaultReportDateRange } = require('../../utils/reportDateRange.js');
                const trackingRange = getDefaultReportDateRange(30);
                
                try {
                    trackingEntry = await DataFetchTrackingService.startTracking(
                        userId,
                        Country,
                        Region,
                        { startDate: trackingRange.startDate, endDate: trackingRange.endDate },
                        loggingHelper?.sessionId || null
                    );
                    logger.info('[ScheduledIntegration] Calendar tracking started (Mon/Wed/Fri)', {
                        trackingId: trackingEntry._id,
                        dayName: trackingEntry.dayName,
                        dayOfWeek: dayOfWeek,
                        dataRange: trackingRange
                    });
                } catch (trackingError) {
                    logger.warn('[ScheduledIntegration] Failed to start calendar tracking (non-critical)', {
                        error: trackingError.message,
                        userId,
                        Country,
                        Region
                    });
                }
            } else {
                logger.info('[ScheduledIntegration] Skipping calendar tracking (not Mon/Wed/Fri)', {
                    dayOfWeek: dayOfWeek,
                    dayName: dayNames[dayOfWeek]
                });
            }

            // Fetch merchant listings data (needed for product data)
            const merchantListingsData = await this.fetchMerchantListings(
                AccessToken, marketplaceIds, userId, Country, Region, Base_URI,
                RefreshToken, AdsRefreshToken, loggingHelper
            );

            await runFbaInventorySyncForMarketplace({
                userId,
                country: Country,
                region: Region,
                accessToken: AccessToken,
                loggingHelper,
            });

            // Extract product data (active products)
            const productData = this.extractProductData(merchantListingsData, Country, Region);

            // Extract inactive product data for issues fetching
            const inactiveProductData = this.extractInactiveProductData(merchantListingsData, Country, Region);

            // Prepare dataToSend object
            const dataToSend = this.prepareDataToSend(
                Marketplace_Id, AccessToken, credentials, productData.asinArray,
                Country, sellerId
            );

            // Fetch scheduled API data based on day of week
            // dayOfWeek is already set above (either from params or current day)
            const apiData = await this.fetchScheduledApiData({
                AccessToken,
                AdsAccessToken,
                marketplaceIds,
                userId,
                Base_URI,
                Country,
                Region,
                ProfileId,
                RefreshToken,
                AdsRefreshToken,
                productData,
                dataToSend,
                loggingHelper,
                dayOfWeek: dayOfWeek // Pass the dayOfWeek to fetchScheduledApiData
            });

            // Process and save data
            await this.processAndSaveData({
                userId,
                Region,
                Country,
                apiData,
                productData,
                merchantListingsData,
                loggingHelper
            });

            // Process inactive SKUs to fetch and store their issues
            if (inactiveProductData.inactiveSkuArray.length > 0) {
                logger.info("Processing inactive SKUs for issues (scheduled)", { 
                    inactiveCount: inactiveProductData.inactiveSkuArray.length 
                });
                await this.processInactiveListingItems(
                    AccessToken,
                    inactiveProductData.inactiveSkuArray,
                    inactiveProductData.inactiveAsinArray,
                    dataToSend,
                    userId,
                    Base_URI,
                    Country,
                    Region,
                    RefreshToken,
                    AdsRefreshToken,
                    loggingHelper
                );
            }

            // Create final result
            const result = this.createFinalResult(apiData, merchantListingsData, productData);

            // Generate service summary
            const serviceSummary = this.generateServiceSummary(apiData);

            // Send notifications and update history if successful
            if (serviceSummary.overallSuccess) {
                await this.handleSuccess(userId, Country, Region);
                if (loggingHelper) {
                    loggingHelper.logFunctionSuccess('ScheduledIntegration.getScheduledApiData', result, {
                        recordsProcessed: serviceSummary.successful.length + serviceSummary.failed.length,
                        recordsSuccessful: serviceSummary.successful.length,
                        recordsFailed: serviceSummary.failed.length
                    });
                    await loggingHelper.endSession('completed');
                }
            } else {
                if (loggingHelper) {
                    loggingHelper.logFunctionWarning('ScheduledIntegration.getScheduledApiData', 'All services failed', {
                        failedServices: serviceSummary.failed,
                        successRate: serviceSummary.successPercentage
                    });
                    await loggingHelper.endSession('failed');
                }
            }

            // Always add account history regardless of success (same as Integration.js)
            try {
                const historyResult = await this.addNewAccountHistory(userId, Country, Region);
                await this.refreshAiViews(userId, Country, Region, {
                    tasksRebuilt: historyResult?.tasksRebuilt === true,
                    rebuildMinIntervalHours: historyResult?.taskAiRefreshMinIntervalHours || 0,
                    dayOfWeek
                });
            } catch (historyError) {
                logger.error("Error adding account history in ScheduledIntegration", {
                    error: historyError.message,
                    userId,
                    country: Country,
                    region: Region
                });
                // Don't fail the entire process if history fails
            }

            // Build error message if there are any failures (partial or complete)
            let errorMessage = null;
            if (serviceSummary.failed.length > 0) {
                const failedServices = serviceSummary.failed.map(f => `${f.service}: ${f.error}`).join('; ');
                if (!serviceSummary.overallSuccess) {
                    // All services failed
                    errorMessage = `All services failed: ${failedServices}`;
                } else {
                    // Partial failure - some succeeded, some failed
                    errorMessage = `Partial failure (${serviceSummary.failed.length}/${serviceSummary.totalServices} failed): ${failedServices}`;
                }
            }

            // Complete calendar tracking (Mon/Wed/Fri only - trackingEntry only exists on those days)
            if (trackingEntry) {
                try {
                    if (serviceSummary.failed.length === 0 && serviceSummary.successful.length > 0) {
                        // All calendar services succeeded - mark as completed
                        await DataFetchTrackingService.completeTracking(trackingEntry._id);
                        logger.info('[ScheduledIntegration] Calendar tracking completed successfully', {
                            trackingId: trackingEntry._id,
                            dayName: trackingEntry.dayName,
                            dataRange: trackingEntry.dataRange,
                            successfulServices: serviceSummary.successful.length
                        });
                    } else if (serviceSummary.failed.length > 0 && serviceSummary.successful.length > 0) {
                        // Partial success - some calendar services failed, some succeeded
                        // Mark as partial so calendar still has valid data from successful services
                        trackingEntry.status = 'partial';
                        trackingEntry.errorMessage = errorMessage;
                        await trackingEntry.save();
                        logger.info('[ScheduledIntegration] Calendar tracking completed with partial success', {
                            trackingId: trackingEntry._id,
                            successfulServices: serviceSummary.successful.length,
                            failedServices: serviceSummary.failed.length,
                            failedServiceNames: serviceSummary.failed.map(f => f.service)
                        });
                    } else {
                        // All calendar services failed - mark as failed
                        await DataFetchTrackingService.failTracking(trackingEntry._id, errorMessage || 'All services failed');
                        logger.info('[ScheduledIntegration] Calendar tracking marked as failed', {
                            trackingId: trackingEntry._id,
                            failedServices: serviceSummary.failed.length
                        });
                    }
                } catch (trackingError) {
                    logger.warn('[ScheduledIntegration] Failed to complete calendar tracking', {
                        error: trackingError.message,
                        trackingId: trackingEntry._id
                    });
                }
            }

            return {
                success: serviceSummary.overallSuccess,
                statusCode: serviceSummary.overallSuccess ? 200 : 207,
                data: result,
                error: errorMessage, // Always include error property, even if null
                summary: {
                    success: serviceSummary.overallSuccess,
                    successRate: `${serviceSummary.successPercentage}%`,
                    totalServices: serviceSummary.totalServices,
                    successfulServices: serviceSummary.successful.length,
                    failedServices: serviceSummary.failed.length,
                    warnings: serviceSummary.warnings,
                    failures: serviceSummary.failed
                }
            };

        } catch (unexpectedError) {
            // Ensure we have a proper error message
            const errorMessage = unexpectedError?.message || 
                                (typeof unexpectedError === 'string' ? unexpectedError : 
                                (unexpectedError?.error || 'Unknown error occurred'));
            
            logger.error("Unexpected error in ScheduledIntegration.getScheduledApiData", {
                error: errorMessage,
                stack: unexpectedError?.stack,
                userId,
                errorType: typeof unexpectedError,
                errorString: String(unexpectedError)
            });

            // Create a proper Error object if it's not already one
            const errorToLog = unexpectedError instanceof Error 
                ? unexpectedError 
                : new Error(errorMessage);

            if (loggingHelper) {
                loggingHelper.logFunctionError('ScheduledIntegration.getScheduledApiData', errorToLog);
                await loggingHelper.endSession('failed');
            }

            // Mark calendar tracking as failed if it was started (only exists on Mon/Wed/Fri)
            if (trackingEntry) {
                try {
                    await DataFetchTrackingService.failTracking(trackingEntry._id, `Fatal error: ${errorMessage}`);
                    logger.info('[ScheduledIntegration] Calendar tracking marked as failed due to unexpected error', {
                        trackingId: trackingEntry._id,
                        error: errorMessage
                    });
                } catch (trackingError) {
                    logger.warn('[ScheduledIntegration] Failed to mark calendar tracking as failed', {
                        error: trackingError.message,
                        trackingId: trackingEntry._id
                    });
                }
            }

            return {
                success: false,
                statusCode: 500,
                error: `Unexpected error: ${errorMessage}`
            };
        }
    }

    /**
     * Validate input parameters (same as Integration)
     */
    static async validateInputs(userId, Region, Country) {
        if (!userId) {
            return { success: false, statusCode: 400, error: "User id is missing" };
        }

        if (!Region || !Country) {
            return { success: false, statusCode: 400, error: "Region and country are required" };
        }

        const validRegions = ["NA", "EU", "FE"];
        if (!validRegions.includes(Region)) {
            return { success: false, statusCode: 400, error: `Invalid region. Must be one of: ${validRegions.join(', ')}` };
        }

        const mongoose = require('mongoose');
        if (mongoose.connection.readyState !== 1) {
            return { success: false, statusCode: 500, error: "Database connection unavailable" };
        }

        return { success: true };
    }

    /**
     * Get configuration for region and country (same as Integration)
     */
    static getConfiguration(Region, Country) {
        if (!URIs || typeof URIs !== 'object') {
            return { success: false, statusCode: 500, error: "Server configuration error - URIs not available" };
        }

        if (!marketplaceConfig || typeof marketplaceConfig !== 'object') {
            return { success: false, statusCode: 500, error: "Server configuration error - marketplace config not available" };
        }

        if (!spapiRegions || typeof spapiRegions !== 'object') {
            return { success: false, statusCode: 500, error: "Server configuration error - SP-API regions not available" };
        }

        const Base_URI = URIs[Region];
        let Marketplace_Id = marketplaceConfig[Country];

        if (!Marketplace_Id && Country) {
            const upperCountry = Country.toUpperCase();
            Marketplace_Id = marketplaceConfig[upperCountry];
            if (!Marketplace_Id) {
                const foundKey = Object.keys(marketplaceConfig).find(key =>
                    key.toLowerCase() === Country.toLowerCase()
                );
                if (foundKey) {
                    Marketplace_Id = marketplaceConfig[foundKey];
                }
            }
        }

        const regionConfig = spapiRegions[Region];

        if (!Base_URI) {
            return { success: false, statusCode: 400, error: `Unsupported region: ${Region}` };
        }

        if (!Marketplace_Id) {
            return { success: false, statusCode: 400, error: `Unsupported country: ${Country}` };
        }

        if (!regionConfig) {
            return { success: false, statusCode: 400, error: `No credential configuration for region: ${Region}` };
        }

        if (typeof Marketplace_Id !== 'string' || Marketplace_Id.length < 10) {
            return { success: false, statusCode: 500, error: "Invalid marketplace ID configuration" };
        }

        const marketplaceIds = [Marketplace_Id];

        return {
            success: true,
            Base_URI,
            Marketplace_Id,
            regionConfig,
            marketplaceIds
        };
    }

    /**
     * Get seller data and tokens (same as Integration)
     */
    static async getSellerDataAndTokens(userId, Region, Country) {
        try {
            // Project only the account fields read below (tokens/ProfileId/sellerId) and
            // use .lean() — avoids hydrating the full Seller doc incl. the large embedded
            // products[] array on every phase. This function never mutates/saves the doc.
            const getSellerData = await Seller.findOne(
                { User: userId },
                {
                    'sellerAccount.country': 1,
                    'sellerAccount.region': 1,
                    'sellerAccount.spiRefreshToken': 1,
                    'sellerAccount.adsRefreshToken': 1,
                    'sellerAccount.ProfileId': 1,
                    'sellerAccount.selling_partner_id': 1
                }
            ).lean();

            if (!getSellerData) {
                return { success: false, statusCode: 404, error: "No seller account found for this user" };
            }

            const sellerAccounts = Array.isArray(getSellerData.sellerAccount) ? getSellerData.sellerAccount : [];
            const getSellerAccount = sellerAccounts.find(item => item && item.country === Country && item.region === Region);

            if (!getSellerAccount) {
                return { success: false, statusCode: 400, error: `No seller account found for region ${Region} and country ${Country}` };
            }

            const RefreshToken = getSellerAccount.spiRefreshToken;
            let AdsRefreshToken = getSellerAccount.adsRefreshToken;

            if (!RefreshToken && !AdsRefreshToken) {
                return { success: false, statusCode: 400, error: "Both SP-API and Amazon Ads refresh tokens are missing" };
            }

            if (!RefreshToken) {
                logger.warn("SP-API refresh token is missing - SP-API functions will be skipped", { userId, Region, Country });
            }

            if (!AdsRefreshToken) {
                logger.warn("Amazon Ads refresh token is missing - Ads functions will be skipped", { userId, Region, Country });
            }

            const ProfileId = getSellerAccount.ProfileId;
            const sellerId = getSellerAccount.selling_partner_id;

            if (!sellerId) {
                return { success: false, statusCode: 400, error: "Seller ID not found" };
            }

            // Ads requires a ProfileId. If it's missing, do NOT abort the whole
            // integration — SP-API / MCP / Finance are independent of Ads. Null the
            // Ads refresh token so no Ads access token is generated downstream and
            // every Ads call site (gated on AdsAccessToken) is skipped cleanly,
            // while SP-API data fetching proceeds normally.
            if (AdsRefreshToken && !ProfileId) {
                logger.warn("Amazon Ads ProfileId is missing - Ads functions will be skipped", { userId, Region, Country });
                AdsRefreshToken = null;
            }

            return {
                success: true,
                RefreshToken,
                AdsRefreshToken,
                ProfileId,
                sellerId
            };

        } catch (dbError) {
            logger.error("Database error while fetching seller data", { error: dbError.message, userId });
            return { success: false, statusCode: 500, error: "Database error while fetching seller data" };
        }
    }

    /**
     * Generate AWS credentials (same as Integration)
     */
    static async generateCredentials(regionConfig, loggingHelper) {
        if (loggingHelper) {
            loggingHelper.logFunctionStart('generateTemporaryCredentials', { region: regionConfig });
        }

        try {
            // Reuse still-valid STS credentials across phases of the same run (in-process
            // only — these hold AWS secret keys and must not go to shared Redis). TTL is
            // <STS expiry, so a cached cred is always valid; a miss regenerates as before.
            let credentials = authCache.getCredentials(regionConfig);

            if (!credentials) {
                credentials = await getTemporaryCredentials(regionConfig);

                if (!credentials || typeof credentials !== 'object') {
                    throw new Error("Invalid credentials object returned");
                }

                const requiredFields = ['AccessKey', 'SecretKey', 'SessionToken'];
                const missingFields = requiredFields.filter(field => !credentials[field]);

                if (missingFields.length > 0) {
                    throw new Error(`Missing required credential fields: ${missingFields.join(', ')}`);
                }

                authCache.setCredentials(regionConfig, credentials);
            }

            if (loggingHelper) {
                loggingHelper.logFunctionSuccess('generateTemporaryCredentials', null, {
                    recordsProcessed: 1,
                    recordsSuccessful: 1
                });
            }

            return { success: true, credentials };

        } catch (credError) {
            logger.error("Failed to generate AWS temporary credentials", {
                error: credError.message
            });
            if (loggingHelper) {
                loggingHelper.logFunctionError('generateTemporaryCredentials', credError);
            }
            return { success: false, statusCode: 500, error: "Failed to generate AWS credentials" };
        }
    }

    /**
     * Generate access tokens (same as Integration)
     */
    static async generateTokens(userId, RefreshToken, AdsRefreshToken, loggingHelper) {
        if (loggingHelper) {
            loggingHelper.logFunctionStart('generateAccessTokens', {
                hasRefreshToken: !!RefreshToken,
                hasAdsRefreshToken: !!AdsRefreshToken
            });
        }

        // Per-credential outcome for the caller to persist (see _recordCredentialRevocation):
        // `*Revoked` is Amazon's reason ONLY when it answered `invalid_grant` — a timeout or 5xx
        // is transient and must never mark a grant revoked. `*Ok` means a token was obtained.
        // Returned on both the success and the failure path.
        const revocation = { spOk: false, adsOk: false, spRevoked: null, adsRevoked: null };

        try {
            const tokenPromises = [];
            const tokenTypes = [];
            // Capture the exact LWA failure reason so a revoked/invalid token
            // surfaces on the logging page instead of a silent skip.
            const spapiErr = {};

            // Cross-phase token cache: reuse a still-valid access token generated by an
            // earlier phase of this same daily run instead of re-hitting LWA every phase.
            // A cache hit is fed in as an already-resolved promise so the Promise.allSettled
            // result handling below is unchanged. Cached tokens are <50min old (TTL) and
            // thus always within Amazon's 60min expiry; a miss/Redis error falls through to
            // a fresh generation (identical to the previous behaviour).
            const spCached = RefreshToken ? await authCache.getToken('sp', RefreshToken) : null;
            const adsCached = AdsRefreshToken ? await authCache.getToken('ads', AdsRefreshToken) : null;

            if (RefreshToken) {
                tokenPromises.push(spCached ? Promise.resolve(spCached) : generateAccessToken(userId, RefreshToken, spapiErr));
                tokenTypes.push('SP-API');
            }

            if (AdsRefreshToken) {
                const { generateAdsAccessToken } = require('../AmazonAds/GenerateToken.js');
                tokenPromises.push(adsCached ? Promise.resolve(adsCached) : generateAdsAccessToken(AdsRefreshToken));
                tokenTypes.push('Ads');
            }

            const tokenResults = await Promise.allSettled(tokenPromises);

            let tokenIndex = 0;
            let AccessToken = null;
            let AdsAccessToken = null;

            if (RefreshToken) {
                if (tokenResults[tokenIndex].status === 'rejected') {
                    logger.warn(`SP-API token generation failed: ${tokenResults[tokenIndex].reason}`);
                } else {
                    AccessToken = tokenResults[tokenIndex].value;
                    if (!AccessToken) {
                        logger.warn("SP-API token generation returned false/null");
                        AccessToken = null;
                    }
                }
                tokenIndex++;
            }

            if (AdsRefreshToken) {
                if (tokenResults[tokenIndex].status === 'rejected') {
                    logger.warn(`Amazon Ads token generation failed: ${tokenResults[tokenIndex].reason}`);
                    const adsReason = tokenResults[tokenIndex].reason;
                    if (adsReason?.code === 'invalid_grant') {
                        revocation.adsRevoked = String(adsReason.message || 'invalid_grant');
                    }
                } else {
                    AdsAccessToken = tokenResults[tokenIndex].value;
                    if (!AdsAccessToken) {
                        logger.warn("Amazon Ads token generation returned false/null");
                        AdsAccessToken = null;
                    }
                }
            }

            revocation.spOk = !!AccessToken;
            revocation.adsOk = !!AdsAccessToken;
            if (RefreshToken && !AccessToken && spapiErr.code === 'invalid_grant') {
                revocation.spRevoked = String(spapiErr.message || 'invalid_grant');
            }

            // Surface auth failures explicitly on the logging page. A refresh
            // token that was PROVIDED but failed to exchange is a real failure
            // (revoked / invalid_grant) — log it as an error with the exact Amazon
            // reason. A missing refresh token = not connected, which stays a
            // non-error handled by the callers' skip paths.
            if (loggingHelper && RefreshToken && !AccessToken) {
                const reason = spapiErr.message
                    || (tokenResults[0] && tokenResults[0].status === 'rejected' ? String(tokenResults[0].reason?.message || tokenResults[0].reason) : null)
                    || 'token exchange failed';
                loggingHelper.logFunctionError('SP-API Authorization',
                    new Error(`SP-API access token could not be generated — the seller must reconnect SP-API. Amazon: ${reason}`));
            }
            if (loggingHelper && AdsRefreshToken && !AdsAccessToken) {
                const adsIdx = RefreshToken ? 1 : 0;
                const reason = (tokenResults[adsIdx] && tokenResults[adsIdx].status === 'rejected')
                    ? String(tokenResults[adsIdx].reason?.message || tokenResults[adsIdx].reason)
                    : 'token exchange failed';
                loggingHelper.logFunctionError('Amazon Ads Authorization',
                    new Error(`Amazon Ads access token could not be generated — the seller must reconnect Amazon Ads. Reason: ${reason}`));
            }

            if (!AccessToken && !AdsAccessToken) {
                throw new Error("Failed to generate both SP-API and Amazon Ads access tokens");
            }

            if (loggingHelper) {
                loggingHelper.logFunctionSuccess('generateAccessTokens', null, {
                    recordsProcessed: tokenPromises.length,
                    recordsSuccessful: (AccessToken ? 1 : 0) + (AdsAccessToken ? 1 : 0),
                    recordsFailed: tokenPromises.length - ((AccessToken ? 1 : 0) + (AdsAccessToken ? 1 : 0))
                });
            }

            return { success: true, AccessToken, AdsAccessToken, revocation };

        } catch (tokenError) {
            logger.error("Failed to generate any access tokens", {
                error: tokenError.message,
                userId
            });
            if (loggingHelper) {
                loggingHelper.logFunctionError('generateAccessTokens', tokenError);
            }
            return { success: false, statusCode: 500, error: `Token generation failed: ${tokenError.message}`, revocation };
        }
    }

    /**
     * Persist the outcome of a run's token exchange on the sellerAccount entry, so the producer
     * can stop enqueueing an account whose grant Amazon has revoked (accountCredentials.js).
     *
     *   revoked (`invalid_grant`)  → $set *AuthRevokedAt / *AuthRevokedReason
     *   token obtained             → $unset them (the seller reconnected, or it was a one-off)
     *   anything else              → untouched: a timeout or 5xx says nothing about the grant
     *
     * Runs in every CREDENTIAL_SKIP_MODE — only ACTING on the fields is gated — so the data is
     * already there when the gate is turned on. The $unset is filtered to entries that carry the
     * field, so the common case (healthy account, nothing to clear) matches nothing and writes
     * nothing. Non-fatal: a failed write must never fail the phase.
     *
     * @param {object} revocation  generateTokens' `revocation` ({spOk, adsOk, spRevoked, adsRevoked})
     */
    static async _recordCredentialRevocation(userId, Country, Region, revocation) {
        if (!revocation) return;
        const arrayFilters = (field) => [{ 'acct.country': Country, 'acct.region': Region, ...(field ? { [`acct.${field}`]: { $exists: true } } : {}) }];
        const writes = [];

        const plan = [
            { ok: revocation.spOk, revoked: revocation.spRevoked, at: 'spiAuthRevokedAt', why: 'spiAuthRevokedReason', label: 'SP-API' },
            { ok: revocation.adsOk, revoked: revocation.adsRevoked, at: 'adsAuthRevokedAt', why: 'adsAuthRevokedReason', label: 'Ads' },
        ];
        for (const p of plan) {
            if (p.revoked) {
                logger.warn(`[ScheduledIntegration] ${p.label} grant revoked for ${userId} ${Country}-${Region} — recording it; the seller must reconnect`, { reason: p.revoked });
                writes.push(Seller.updateOne(
                    { User: userId },
                    { $set: { [`sellerAccount.$[acct].${p.at}`]: new Date(), [`sellerAccount.$[acct].${p.why}`]: String(p.revoked).slice(0, 500) } },
                    { arrayFilters: arrayFilters(null) }
                ));
            } else if (p.ok) {
                writes.push(Seller.updateOne(
                    { User: userId, sellerAccount: { $elemMatch: { country: Country, region: Region, [p.at]: { $exists: true } } } },
                    { $unset: { [`sellerAccount.$[acct].${p.at}`]: '', [`sellerAccount.$[acct].${p.why}`]: '' } },
                    { arrayFilters: arrayFilters(p.at) }
                ));
            }
        }
        if (!writes.length) return;

        const results = await Promise.allSettled(writes);
        for (const r of results) {
            if (r.status === 'rejected') {
                logger.warn(`[ScheduledIntegration] Could not record credential state for ${userId} ${Country}-${Region} (non-fatal): ${r.reason?.message || r.reason}`);
            }
        }
    }

    /**
     * Fetch merchant listings data (same as Integration)
     */
    static async fetchMerchantListings(AccessToken, marketplaceIds, userId, Country, Region, Base_URI, RefreshToken, AdsRefreshToken, loggingHelper) {
        logger.info("fetchMerchantListings starting");
        
        if (!AccessToken) {
            if (loggingHelper) {
                loggingHelper.logFunctionSkipped('GET_MERCHANT_LISTINGS_ALL_DATA', 'AccessToken not available');
            }
            return null;
        }

        if (loggingHelper) {
            loggingHelper.logFunctionStart('GET_MERCHANT_LISTINGS_ALL_DATA', {
                hasAccessToken: true,
                marketplaceIds
            });
        }

        try {
            const GET_MERCHANT_LISTINGS_ALL_DATA = require('../Sp_API/GET_MERCHANT_LISTINGS_ALL_DATA.js');
            
            const merchantListingsData = await tokenManager.wrapSpApiFunction(
                GET_MERCHANT_LISTINGS_ALL_DATA, userId, RefreshToken, AdsRefreshToken
            )(AccessToken, marketplaceIds, userId, Country, Region, Base_URI);

            if (!merchantListingsData) {
                throw new Error("Merchant listings API returned null/false");
            }

            if (loggingHelper) {
                const recordCount = merchantListingsData?.sellerAccount?.length || 0;
                loggingHelper.logFunctionSuccess('GET_MERCHANT_LISTINGS_ALL_DATA', merchantListingsData, {
                    recordsProcessed: recordCount,
                    recordsSuccessful: recordCount
                });
            }

            logger.info("fetchMerchantListings ended");
            return merchantListingsData;

        } catch (merchantError) {
            logger.error("Failed to fetch merchant listings data", {
                error: merchantError.message,
                userId,
                marketplaceIds
            });
            if (loggingHelper) {
                loggingHelper.logFunctionError('GET_MERCHANT_LISTINGS_ALL_DATA', merchantError);
            }
            return null;
        }
    }

    /**
     * Extract product data from merchant listings (same as Integration)
     */
    static extractProductData(merchantListingsData, Country, Region) {
        logger.info("extractProductData starting");
        
        const asinArray = [];
        const skuArray = [];
        const ProductDetails = [];

        if (!merchantListingsData || !Array.isArray(merchantListingsData.sellerAccount)) {
            logger.info("extractProductData ended");
            return { asinArray, skuArray, ProductDetails };
        }

        const merchantSellerAccounts = merchantListingsData.sellerAccount;
        const SellerAccount = merchantSellerAccounts.find(item => item && item.country === Country && item.region === Region);

        if (!SellerAccount || !Array.isArray(SellerAccount.products)) {
            logger.info("extractProductData ended");
            return { asinArray, skuArray, ProductDetails };
        }

        const activeProducts = SellerAccount.products.filter(product => {
            if (!product || typeof product !== 'object') return false;
            if (product.status !== "Active") return false;
            if (!product.asin || typeof product.asin !== 'string' || product.asin.trim() === '') return false;
            if (!product.sku || typeof product.sku !== 'string' || product.sku.trim() === '') return false;
            return true;
        });

        activeProducts.forEach(product => {
            asinArray.push(product.asin.trim());
            skuArray.push(product.sku.trim());

            let price = product.price;
            if (typeof price === 'string') {
                price = parseFloat(price.replace(/[^0-9.]/g, '')) || 0;
            } else if (typeof price !== 'number' || isNaN(price)) {
                price = 0;
            }

            ProductDetails.push({
                asin: product.asin.trim(),
                price: price
            });
        });

        logger.info("extractProductData ended");
        return { asinArray, skuArray, ProductDetails };
    }

    /**
     * Extract inactive product data from merchant listings (same as Integration)
     * Returns arrays of ASINs and SKUs for inactive products only
     */
    static extractInactiveProductData(merchantListingsData, Country, Region) {
        logger.info("extractInactiveProductData starting");
        
        const inactiveAsinArray = [];
        const inactiveSkuArray = [];

        if (!merchantListingsData || !Array.isArray(merchantListingsData.sellerAccount)) {
            logger.info("extractInactiveProductData ended - no merchant data");
            return { inactiveAsinArray, inactiveSkuArray };
        }

        const merchantSellerAccounts = merchantListingsData.sellerAccount;
        const SellerAccount = merchantSellerAccounts.find(item => item && item.country === Country && item.region === Region);

        if (!SellerAccount || !Array.isArray(SellerAccount.products)) {
            logger.info("extractInactiveProductData ended - no seller account");
            return { inactiveAsinArray, inactiveSkuArray };
        }

        // Filter products with status "Inactive" or "Incomplete"
        const inactiveProducts = SellerAccount.products.filter(product => {
            if (!product || typeof product !== 'object') return false;
            if (product.status !== "Inactive" && product.status !== "Incomplete") return false;
            if (!product.asin || typeof product.asin !== 'string' || product.asin.trim() === '') return false;
            if (!product.sku || typeof product.sku !== 'string' || product.sku.trim() === '') return false;
            return true;
        });

        inactiveProducts.forEach(product => {
            inactiveAsinArray.push(product.asin.trim());
            inactiveSkuArray.push(product.sku.trim());
        });

        logger.info("extractInactiveProductData ended", { 
            inactiveCount: inactiveAsinArray.length 
        });
        return { inactiveAsinArray, inactiveSkuArray };
    }

    /**
     * Prepare dataToSend object (same as Integration)
     */
    static prepareDataToSend(Marketplace_Id, AccessToken, credentials, asinArray, Country, sellerId) {
        const now = new Date();
        const before = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const after = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);

        return {
            before: before.toISOString(),
            after: after.toISOString(),
            marketplaceId: Marketplace_Id,
            AccessToken: AccessToken,
            AccessKey: credentials.AccessKey,
            SecretKey: credentials.SecretKey,
            SessionToken: credentials.SessionToken,
            ASIN: asinArray,
            issueLocale: `en_${Country}`,
            includedData: "issues,attributes,summaries,offers,fulfillmentAvailability",
            SellerId: sellerId
        };
    }

    /**
     * Fetch scheduled API data based on day of week
     * This is the main difference from Integration - only calls scheduled functions
     */
    static async fetchScheduledApiData(params) {
        const {
            AccessToken, AdsAccessToken, marketplaceIds, userId, Base_URI,
            Country, Region, ProfileId, RefreshToken, AdsRefreshToken,
            productData, dataToSend, loggingHelper, dayOfWeek,
            _batchFilter, _excludeFunctions
        } = params;
        const runBatch = (n) => !_batchFilter || _batchFilter.includes(n);
        // P8: allow a phase to run a batch inline while EXCLUDING specific services that
        // are handled elsewhere (e.g. sched_batch_4 runs negative/recommendations inline
        // but hands searchKeywords to the async engine).
        const excludeSet = new Set(_excludeFunctions || []);

        const apiData = {};

        // The result recorded for a token-gated service whose token is null. Under
        // CREDENTIAL_SKIP_MODE=on, a token that is null because the seller NEVER CONNECTED that
        // API (no refresh token stored — or, for Ads, no ProfileId, which getSellerDataAndTokens
        // already folds into a null AdsRefreshToken) is `skipped`, which finalize and
        // _canMarkDailyComplete then leave out. A token that is null because the exchange failed
        // stays a failure: it may be transient, and a revoked grant is recorded separately.
        // `success:false` is kept on the skipped shape so every older reader stays correct.
        // Under `dry_run` the result is the legacy failure, tagged `wouldSkip` so finalize can
        // log what `on` would have decided without changing anything.
        const missingTokenResult = (error, notConnected, reason) => this._missingTokenResult(userId, error, notConnected, reason);
        const spNotConnected = !RefreshToken;
        const adsNotConnected = !AdsRefreshToken;

        // Ads date window. ADS ONLY — used at the serviceFunction call sites below. Amazon Ads
        // buckets report rows by the marketplace's local day (Pacific for NA), so "yesterday"
        // is the marketplace's yesterday, resolved DST-correctly by utils/marketplaceTimezone.js
        // (the old fixed UTC-7 offset was an hour off all winter).
        //
        // The window re-fetches ADS_RESYNC_DAYS (30) days ending on the last SETTLED day (yesterday
        // once ADS_SETTLE_HOURS have passed since local midnight — the day that just ended is
        // partial for its first hours; the sweeper adds it once it has settled). Re-reading 30 days
        // lets attributed sales settle (SB/SD conversions count for 14 days after the click) AND
        // picks up Amazon's later corrections to impressions/clicks; the weekly deep pass in the
        // freshness sweeper covers days 31–59.
        //
        // Shared with the async ads phases via _adsResyncWindow so the two paths cannot drift.
        const { startDate: adsResyncStartDate, endDate: scheduleYesterday } = this._adsResyncWindow(Country);
        logger.info(`ScheduledIntegration: Daily ads window = ${adsResyncStartDate} … ${scheduleYesterday} (${ADS_RESYNC_DAYS} days, marketplace-local)`);
        
        // Get functions scheduled for today
        const scheduledFunctions = getFunctionsForDay(dayOfWeek);
        logger.info(`ScheduledIntegration: Found ${Object.keys(scheduledFunctions).length} functions scheduled for day ${dayOfWeek}`);

        // Process API result helper (same as Integration)
        const processApiResult = (result, serviceName) => {
            // ★ Defensive guard: result can be `undefined` when the consume-side
            //   `firstBatchResults[resultIndex++]` runs past the end of the
            //   Promise.allSettled array — i.e. a service's result is read under a
            //   condition that didn't push a promise (index drift). Previously this
            //   threw `Cannot read properties of undefined (reading 'status')`,
            //   which failed the ENTIRE batch phase and lost every other service's
            //   data in that batch. Treat a missing result as a per-service failure
            //   so the rest of the batch still gets processed and stored.
            if (!result) {
                logger.error(`${serviceName} failed — no settled result (batch index misalignment)`, { userId });
                return { success: false, data: null, error: `No settled result for ${serviceName} (index misalignment)` };
            }
            if (result.status === 'fulfilled') {
                const value = result.value;
                
                const isFailure = value === false || 
                                 (value && typeof value === 'object' && value.success === false);
                
                if (isFailure) {
                    const errorMsg = value?.message || value?.error || 'Function returned failure indicator';
                    logger.error(`${serviceName} failed`, { error: errorMsg, userId });
                    if (loggingHelper) {
                        const errorObj = value instanceof Error ? value : new Error(errorMsg);
                        loggingHelper.logFunctionError(serviceName, errorObj);
                    }
                    return { success: false, data: null, error: errorMsg };
                }
                
                if (loggingHelper) {
                    const recordCount = Array.isArray(value) ? value.length : (value ? 1 : 0);
                    loggingHelper.logFunctionSuccess(serviceName, value, {
                        recordsProcessed: recordCount,
                        recordsSuccessful: recordCount
                    });
                }
                return { success: true, data: value, error: null };
            } else {
                const errorMsg = result.reason?.message || 'Unknown error';
                logger.error(`${serviceName} failed`, { error: errorMsg, userId });
                if (loggingHelper) {
                    loggingHelper.logFunctionError(serviceName, result.reason);
                }
                return { success: false, data: null, error: errorMsg };
            }
        };

        // Process scheduled functions in batches (same structure as Integration.js)
        // First batch: V2/V1 Seller Performance
        logger.info("First Batch Starts");
        const firstBatchPromises = [];
        const firstBatchServiceNames = [];

        // Second batch: Restock Inventory, FBA Inventory Planning, Stranded Inventory, Inbound Non-Compliance, Product Reviews, Ads Keywords, Campaign Data
        logger.info("Second Batch Starts");
        const secondBatchPromises = [];
        const secondBatchServiceNames = [];

        // Ads batch: PPC async report services (isolated into sched_ads phase).
        // PPCMetrics, PPCProductWise, PPCUnitsSold, DateWiseSpend, WastedSpend.
        const adsBatchPromises = [];
        const adsBatchServiceNames = [];

        // Third batch: Shipment, Brand, Ad Groups, MCP SalesOnly, BuyBox
        logger.info("Third Batch Starts");
        const thirdBatchPromises = [];
        const thirdBatchServiceNames = [];

        // Finance batch: Isolated Finance Sync (runs between Third and Fourth)
        const financeBatchPromises = [];
        const financeBatchServiceNames = [];

        // Fourth batch: Negative Keywords, Search Keywords, Keyword Recommendations
        logger.info("Fourth Batch Starts");
        const fourthBatchPromises = [];
        const fourthBatchServiceNames = [];

        // Fifth batch: Calculation services (run after all API fetches complete)
        const fifthBatchPromises = [];
        const fifthBatchServiceNames = [];

        // COMPUTE ONCE. The three batch-5 calculation services (issueSummary, productIssues,
        // issuesData) each used to run the FULL pipeline themselves — `AnalyseService.Analyse()`
        // then `analyseData()` — and their promises are created eagerly below, so all three ran
        // CONCURRENTLY. issueSummary keeps six integers out of that, productIssues keeps one array;
        // only issuesData uses most of it.
        //
        // That is ~25 collection loads and one full DashboardCalculation, three times over. On
        // 2026-09-01 it stopped being merely wasteful: one PRO account's newest sponsored-ads batch
        // reached 234,035 rows / 102 MB (legitimate 30-day data), which is ~300-400 MB per copy as
        // lean JS objects. Three concurrent copies plus the other 24 collections exceeded the
        // 1536 MB heap cap, the worker GC-thrashed, `fetchAllDataModels` never returned, and BullMQ
        // stall-reclaimed the job every 20 minutes forever. That account had not completed a run in
        // over a week. ONE copy fits comfortably.
        //
        // Memoised rather than hoisted so it is computed only if a calculation service actually
        // runs (batch 5 is skipped entirely by _batchFilter on most phases), and so all three
        // observe the SAME object. This mirrors what Services/main/Integration.js already does on
        // the onboarding path — "uses the already-calculated dashboardData to avoid re-fetching".
        let sharedDashboardDataPromise = null;
        const getSharedDashboardData = () => {
            if (!sharedDashboardDataPromise) {
                sharedDashboardDataPromise = (async () => {
                    const { AnalyseService } = require('../main/Analyse.js');
                    const { analyseData } = require('../Calculations/DashboardCalculation.js');

                    const analyse = await AnalyseService.Analyse(userId, Country, Region);
                    if (!analyse || analyse.status !== 200 || !analyse.message) {
                        throw new Error(`Failed to get analyse data: status ${analyse?.status}`);
                    }
                    const calculationResult = await analyseData(analyse.message, userId, { forceTaskReconcile: true });
                    if (!calculationResult?.dashboardData) {
                        throw new Error('Failed to calculate dashboard data');
                    }
                    return calculationResult.dashboardData;
                })();
            }
            return sharedDashboardDataPromise;
        };

        // Each calculation service now only STORES from the shared result. All three storers take
        // the same (userId, country, region, dashboardData, source) signature and are already
        // exported; the onboarding path uses them the same way.
        const CALCULATION_STORERS = {
            issueSummary: (dd) => require('../Calculations/IssueSummaryService.js')
                .storeIssueSummaryFromDashboardData(userId, Country, Region, dd, 'schedule'),
            productIssues: (dd) => require('../Calculations/ProductIssuesService.js')
                .storeProductIssuesFromDashboardData(userId, Country, Region, dd, 'schedule'),
            issuesData: (dd) => require('../Calculations/IssuesDataService.js')
                .storeIssuesDataFromDashboard(userId, Country, Region, dd, 'schedule'),
        };

        // Batches 6 and 7 (review order ingestion / review request sender) are gone. They now
        // run in the standalone `review-worker` process — see reviewWorkerStandalone.js. They
        // were never data-fetch or calculation work; they sat here only because they were
        // flagged isCalculationService, and the sender's deliberate 5-15s per-order pacing
        // held sched_finalize — and therefore the dashboard's date range — for over an hour on
        // 8 accounts and 23.8h on one.

        // Helper function to determine batch number for a function key
        const getBatchNumber = (functionKey) => {
            // Ads batch: PPC async report services (isolated into sched_ads phase, 40-50 min)
            if (['ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise', 'ppcMetricsAggregated'].includes(functionKey)) {
                return 'ads';
            }
            // Batch 1: V2/V1 Seller Performance
            if (['v2data', 'v1data'].includes(functionKey)) {
                return 1;
            }
            // Batch 2: Restock Inventory, FBA Inventory Planning, Stranded Inventory, Inbound Non-Compliance, Product Reviews, Ads Keywords, Campaign Data, Reimbursement Data & Calculations
            if (['RestockinventoryData', 'fbaInventoryPlanningData', 'strandedInventoryData', 'inboundNonComplianceData', 'productReview', 'adsKeywords', 'campaignData',
                 'ledgerSummaryViewData', 'ledgerDetailViewData', 'fbaReimbursementsData',
                 'calculateShipmentDiscrepancy', 'calculateLostInventoryReimbursement', 'calculateDamagedInventoryReimbursement',
                 'calculateDisposedInventoryReimbursement', 'ltsfData',
                 'suppressedListingsData', 'removalOrdersData', 'fbaFeeEstimatesData', 'customerReturnsData'].includes(functionKey)) {
                return 2;
            }
            // Batch 3: Shipment Data, Brand Data, Ad Groups Data, MCP SalesOnly, MCP BuyBox
            if (['shipment', 'brandData', 'adGroupsData', 'mcpEconomicsData', 'mcpBuyBoxData', 'brandOffersData', 'weeklySignalsData'].includes(functionKey)) {
                return 3;
            }
            // Finance: ISOLATED from batch 3 because syncFinanceData polls Amazon for 10-25 min
            // and was previously pinning a worker slot inside the old batch_3_4 phase.
            // Uses a string identifier so `runBatch('finance')` only fires from the dedicated
            // `sched_finance` phase (and from the legacy `executeScheduledBatch3And4Phase` which
            // passes `[3, 'finance', 4]` for in-flight job drain).
            if (functionKey === 'financeSync') {
                return 'finance';
            }
            // Batch 4: Negative Keywords, Search Keywords, Keyword Recommendations,
            // Listing Items (Sunday only; handled inline, see the block after batch 7).,
            // Listing Items (Sunday only; handled inline, see the block after batch 7).
            if (['negativeKeywords', 'searchKeywords', 'keywordRecommendations', 'GetListingItem', 'GetListingItem'].includes(functionKey)) {
                return 4;
            }
            // Batch 5: Calculation services (run after all API fetches complete)
            // These are marked with isCalculationService: true in ScheduleConfig
            if (['issueSummary', 'productIssues', 'issuesData'].includes(functionKey)) {
                return 5;
            }
            // Default to batch 2 if function key is not recognized
            logger.warn(`Unknown function key for batch assignment: ${functionKey}, defaulting to batch 2`);
            return 2;
        };

        // Helper function to add function to appropriate batch
        const addToBatch = (functionKey, functionConfig, promise, batchNumber) => {
            const { description } = functionConfig;

            // THE PROMISES IN HERE ARE ALREADY RUNNING. The setup loop above INVOKES each service
            // immediately (`promise = wrapSpApiFunction(...)(...)`), but the batches below are
            // awaited SEQUENTIALLY — and a batch can be skipped entirely by runBatch(). So a
            // batch-4 promise that rejects while batch 1 is still being awaited has no rejection
            // handler attached yet, and Node raises `unhandledRejection`. Under the worker's
            // top-level handler that terminates the process.
            //
            // This is not hypothetical. Captured in production 2026-08-29: a burst of SP-API
            // `QuotaExceeded` errors rejected five report promises (ledger summary, ledger detail,
            // stranded inventory, inbound noncompliance, restock) within 250ms and took the worker
            // down with them. BullMQ then re-ran `sched_init`, which is the ~20-minute duplicate
            // run series and the orphaned tracking docs behind it. ~340 restarts in 46 hours.
            //
            // A no-op catch marks the rejection handled. It SWALLOWS NOTHING: `.catch()` returns a
            // NEW promise that is discarded here, while `Promise.allSettled` still attaches its own
            // handlers to the ORIGINAL and still reports `status: 'rejected'` with the same reason.
            if (promise && typeof promise.catch === 'function') promise.catch(() => {});


            // THE PROMISES IN HERE ARE ALREADY RUNNING. The setup loop above INVOKES each service
            // immediately (`promise = wrapSpApiFunction(...)(...)`), but the batches below are
            // awaited SEQUENTIALLY — and a batch can be skipped entirely by runBatch(). So a
            // batch-4 promise that rejects while batch 1 is still being awaited has no rejection
            // handler attached yet, and Node raises `unhandledRejection`. Under the worker's
            // top-level handler that terminates the process.
            //
            // This is not hypothetical. Captured in production 2026-08-29: a burst of SP-API
            // `QuotaExceeded` errors rejected five report promises (ledger summary, ledger detail,
            // stranded inventory, inbound noncompliance, restock) within 250ms and took the worker
            // down with them. BullMQ then re-ran `sched_init`, which is the ~20-minute duplicate
            // run series and the orphaned tracking docs behind it. ~340 restarts in 46 hours.
            //
            // A no-op catch marks the rejection handled. It SWALLOWS NOTHING: `.catch()` returns a
            // NEW promise that is discarded here, while `Promise.allSettled` still attaches its own
            // handlers to the ORIGINAL and still reports `status: 'rejected'` with the same reason.
            if (promise && typeof promise.catch === 'function') promise.catch(() => {});

            switch(batchNumber) {
                case 1:
                    firstBatchPromises.push(promise);
                    firstBatchServiceNames.push(description);
                    break;
                case 2:
                    secondBatchPromises.push(promise);
                    secondBatchServiceNames.push(description);
                    break;
                case 'ads':
                    adsBatchPromises.push(promise);
                    adsBatchServiceNames.push(description);
                    break;
                case 3:
                    thirdBatchPromises.push(promise);
                    thirdBatchServiceNames.push(description);
                    break;
                case 'finance':
                    financeBatchPromises.push(promise);
                    financeBatchServiceNames.push(description);
                    break;
                case 4:
                    fourthBatchPromises.push(promise);
                    fourthBatchServiceNames.push(description);
                    break;
                case 5:
                    fifthBatchPromises.push(promise);
                    fifthBatchServiceNames.push(description);
                    break;
            }
        };

        // Process each scheduled function and assign to appropriate batch
        for (const [functionKey, functionConfig] of Object.entries(scheduledFunctions)) {
            const { service, functionName, description, requiresAccessToken, requiresAdsToken, requiresRefreshToken, apiDataKey } = functionConfig;
            
            // Use apiDataKey if provided, otherwise use functionKey
            const dataKey = apiDataKey || functionKey;

            // Check token requirements
            if (requiresAccessToken && !AccessToken) {
                logger.info(`Skipping ${description} - AccessToken not available`);
                apiData[dataKey] = missingTokenResult("SP-API token not available", spNotConnected, 'sp_not_connected');
                continue;
            }

            if (requiresAdsToken && !AdsAccessToken) {
                logger.info(`Skipping ${description} - AdsAccessToken not available`);
                apiData[dataKey] = missingTokenResult("Ads token not available", adsNotConnected, 'ads_not_connected');
                continue;
            }

            if (requiresRefreshToken && !RefreshToken) {
                logger.info(`Skipping ${description} - RefreshToken not available`);
                apiData[dataKey] = missingTokenResult("Refresh token not available", spNotConnected, 'sp_not_connected');
                continue;
            }

            // Get the function from the service
            // Handle default exports (when functionName is null, service is the function itself)
            let serviceFunction;
            if (functionConfig.isDefaultExport || functionName === null) {
                // Service is the function itself (default export)
                serviceFunction = service;
            } else {
                // Service is an object, get the function by name
                serviceFunction = service[functionName];
            }
            
            if (!serviceFunction || typeof serviceFunction !== 'function') {
                logger.error(`Function not found or invalid for ${functionKey}. functionName: ${functionName}, isDefaultExport: ${functionConfig.isDefaultExport}`);
                apiData[dataKey] = { success: false, data: null, error: `Function not found for ${functionKey}` };
                continue;
            }

            // Skip functions whose batch is filtered out (phased execution)
            const batchNum = getBatchNumber(functionKey);
            if (!runBatch(batchNum)) {
                continue;
            }
            // Skip explicitly excluded services (handled by the async engine elsewhere).
            if (excludeSet.has(functionKey)) {
                continue;
            }
            // GetListingItem is not a one-shot call: it needs paired sku/asin arrays and
            // persists its own output. It runs inline after batch 7 (gated on runBatch(4)),
            // so keep it out of the promise registry.
            if (functionKey === 'GetListingItem') {
                continue;
            }
            // GetListingItem is not a one-shot call: it needs paired sku/asin arrays and
            // persists its own output. It runs inline after batch 7 (gated on runBatch(4)),
            // so keep it out of the promise registry.
            if (functionKey === 'GetListingItem') {
                continue;
            }

            // Prepare function arguments based on function type
            try {
                let promise;

                // Special handling for different function types
                if (functionKey === 'productReview') {
                    promise = serviceFunction(
                        Array.isArray(productData.asinArray) ? productData.asinArray : [],
                        Country,
                        userId,
                        Region
                    );
                } else if (functionKey === 'keywordRecommendations') {
                    const asinArray = Array.isArray(productData?.asinArray) ? productData.asinArray : [];
                    if (asinArray.length === 0) {
                        logger.info(`Skipping ${description} - No ASINs available`);
                        apiData[dataKey] = { success: false, data: null, error: "No ASINs available" };
                        continue;
                    }
                    promise = tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                        AdsAccessToken, ProfileId, userId, Country, Region, asinArray
                    );
                } else if (functionKey === 'adGroupsData') {
                    // Need campaign IDs first - will be available after batch 1
                    // Create a promise that resolves campaign IDs when needed
                    promise = Promise.resolve().then(async () => {
                        try {
                            const { campaignIdArray } = await this.getCampaignAndAdGroupIds(
                                apiData.ppcSpendsBySKU || { success: false }, userId, Region, Country
                            );
                            return tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                                AdsAccessToken, ProfileId, Region, userId, Country, campaignIdArray || []
                            );
                        } catch (error) {
                            logger.error(`Error in adGroupsData setup for ${functionKey}`, { error: error.message, userId });
                            throw error;
                        }
                    }).catch(error => {
                        logger.error(`Error in adGroupsData promise chain for ${functionKey}`, { error: error.message, userId });
                        return { success: false, error: error.message || 'Ad Groups data fetch failed', data: null };
                    });
                } else if (functionKey === 'negativeKeywords') {
                    // Need campaign and ad group IDs - will be available after batch 1
                    promise = Promise.resolve().then(async () => {
                        try {
                            const { campaignIdArray, adGroupIdArray } = await this.getCampaignAndAdGroupIds(
                                apiData.ppcSpendsBySKU || { success: false }, userId, Region, Country
                            );
                            return tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                                AdsAccessToken, ProfileId, userId, Country, Region,
                                campaignIdArray || [],
                                adGroupIdArray || []
                            );
                        } catch (error) {
                            logger.error(`Error in negativeKeywords setup for ${functionKey}`, { error: error.message, userId });
                            throw error;
                        }
                    }).catch(error => {
                        logger.error(`Error in negativeKeywords promise chain for ${functionKey}`, { error: error.message, userId });
                        return { success: false, error: error.message || 'Negative Keywords fetch failed', data: null };
                    });
                } else if (functionKey === 'mcpEconomicsData') {
                    // Sales-only MCP returns { success, data, error } structure
                    logger.info('Starting MCP SalesOnly fetch', { userId, region: Region, country: Country, hasRefreshToken: !!RefreshToken });
                    promise = serviceFunction(userId, RefreshToken, Region, Country)
                        .then(result => {
                            logger.info('MCP SalesOnly raw result', { 
                                userId, 
                                region: Region, 
                                country: Country,
                                hasResult: !!result,
                                success: result?.success,
                                hasData: !!result?.data,
                                error: result?.error
                            });
                            // Convert to standard format - KEEP the success wrapper for batch handler
                            if (result && result.success) {
                                logger.info('MCP SalesOnly succeeded', { userId, region: Region, country: Country });
                                // Return the full success wrapper, not just the data
                                return { success: true, data: result.data, error: null };
                            } else {
                                // Don't throw - return error object instead to be handled by Promise.allSettled
                                const errorMsg = result?.error || 'MCP SalesOnly fetch failed';
                                logger.warn('MCP SalesOnly returned failure', { error: errorMsg, userId, region: Region, country: Country });
                                return { success: false, error: errorMsg, data: null };
                            }
                        })
                        .catch(error => {
                            logger.error('Error in MCP SalesOnly promise chain', { 
                                error: error.message, 
                                stack: error.stack,
                                userId, 
                                region: Region, 
                                country: Country 
                            });
                            return { success: false, error: error.message || 'MCP SalesOnly fetch failed', data: null };
                        });
                } else if (functionKey === 'ppcMetricsAggregated') {
                    // PPC Metrics Aggregated — daily schedule fetches the last ADS_RESYNC_DAYS (30)
                    // days to capture the full attribution window across all campaign types:
                    //   SP uses sales7d (7-day window)
                    //   SB/SD use sales which is 14-day attribution
                    // Re-fetching 30 days ensures every campaign type's metrics converge
                    // to their final values. Uses upsertMetricsForDate (findOneAndUpdate)
                    // so re-fetched days are cleanly overwritten with the latest data.
                    // getPPCMetrics(accessToken, profileId, userId, country, region, refreshToken, startDate, endDate, saveToDatabase)
                    promise = serviceFunction(AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, adsResyncStartDate, scheduleYesterday, true)
                        .then(result => {
                            if (result && result.success !== false) {
                                logger.info('PPC Metrics Aggregated succeeded', { userId, region: Region, country: Country });
                                return { success: true, data: result, error: null };
                            } else {
                                const errorMsg = result?.error || 'PPC Metrics Aggregated fetch failed';
                                logger.warn('PPC Metrics Aggregated returned failure', { error: errorMsg, userId, region: Region, country: Country });
                                return { success: false, error: errorMsg, data: null };
                            }
                        })
                        .catch(error => {
                            logger.error('Error in PPC Metrics Aggregated promise chain', { 
                                error: error.message, 
                                stack: error.stack,
                                userId, 
                                region: Region, 
                                country: Country 
                            });
                            return { success: false, error: error.message || 'PPC Metrics Aggregated fetch failed', data: null };
                        });
                } else if (functionKey === 'mcpBuyBoxData') {
                    // MCP BuyBox returns { success, data, error } structure
                    promise = serviceFunction(userId, RefreshToken, Region, Country)
                        .then(result => {
                            // Convert to standard format - KEEP the success wrapper for batch handler
                            if (result && result.success) {
                                logger.info('MCP BuyBox succeeded', { userId, region: Region, country: Country });
                                // Return the full success wrapper, not just the data
                                return { success: true, data: result.data, error: null };
                            } else {
                                // Don't throw - return error object instead to be handled by Promise.allSettled
                                const errorMsg = result?.error || 'MCP BuyBox fetch failed';
                                logger.warn('MCP BuyBox returned failure', { error: errorMsg, userId, region: Region, country: Country });
                                return { success: false, error: errorMsg, data: null };
                            }
                        })
                        .catch(error => {
                            logger.error('Error in MCP BuyBox promise chain', { 
                                error: error.message, 
                                stack: error.stack,
                                userId, 
                                region: Region, 
                                country: Country 
                            });
                            return { success: false, error: error.message || 'MCP BuyBox fetch failed', data: null };
                        });
                } else if (functionKey === 'financeSync') {
                    // Daily schedule does NOT pin forceDates anymore — instead it
                    // lets syncFinanceData's incremental branch (FinanceService.js
                    // `if (!latestSync) → backfill / else → latestSync+1 → yesterday`)
                    // fill whatever gap exists. This means a missed day on Monday
                    // self-heals on Tuesday's run.
                    //
                    // `backfillDays: 30` — when an account has NO finance history
                    // at all (latestSync === null), seed the full 30-day window
                    // here too. Previously this was `1`, which meant a newly
                    // connected account whose integration-worker backfill failed
                    // or was skipped would only ever get "yesterday" seeded — and
                    // every prior day (e.g. last week's sales) stayed permanently
                    // at $0 because the incremental cursor only moves forward.
                    // `backfillDays` is ONLY consulted in the no-history branch,
                    // so accounts that already have history are unaffected: they
                    // continue through the incremental/resync path below.
                    //
                    // `resyncDays: 14` re-fetches the last 14 days on every run to
                    // correct orders that were CANCELLED after the original fetch.
                    // Amazon cancellations/refunds often land several days after the
                    // order date; the previous 5-day window let a day "freeze" with
                    // the gross (pre-cancellation) sale while Seller Central showed
                    // it net — so our totals read HIGH. 14 days catches the vast
                    // majority. The Sales Report is one API call regardless of span.
                    //
                    // `maxIncrementalDays: 14` MUST be >= resyncDays. It bounds a
                    // single catch-up run for an account that fell far behind, and
                    // the clamp fills the OLDEST unfilled days first so nothing is
                    // orphaned. Keeping it EQUAL to resyncDays means the clamp never
                    // fires for a normal daily run (gap == 14), so the full 14-day
                    // re-sync window — including yesterday — is always fetched. If
                    // these two ever diverge with resyncDays > maxIncrementalDays,
                    // the clamp would shrink the re-sync window and recent days
                    // (incl. yesterday) could be skipped — so always move them together.
                    //
                    // Pending-order backfill still runs inside syncFinanceData
                    // regardless of which branch is taken.
                    promise = serviceFunction({
                        userId,
                        country: Country,
                        regionModel: Region,
                        refreshToken: RefreshToken,
                        accessToken: AccessToken,
                        // No clientId/clientSecret: syncFinanceData uses the refresh token's own credential set.
                        ...FINANCE_DAILY_SYNC_OPTS,
                    })
                        .then(result => {
                            logger.info('Finance Sync succeeded', {
                                userId,
                                region: Region,
                        country: Country,
                                status: result?.status,
                                startDate: result?.startDate,
                                endDate: result?.endDate,
                            });
                            return { success: true, data: result, error: null };
                        })
                        .catch(error => {
                            logger.error('Error in Finance Sync promise chain', {
                                error: error.message,
                                stack: error.stack,
                                userId,
                                region: Region,
                                country: Country,
                            });
                            return { success: false, error: error.message || 'Finance Sync failed', data: null };
                        });
                } else if (requiresAdsToken) {
                    // Daily report services — fetch last ADS_RESYNC_DAYS (30) days to capture the full
                    // attribution window (SP=7d, SB/SD=14d). A click on Day N can
                    // generate an attributed sale up to 14 days later; re-fetching
                    // ensures each day's metrics converge to their final values.
                    const dailyDateOpts = { startDate: adsResyncStartDate, endDate: scheduleYesterday };

                    if (functionKey === 'ppcSpendsBySKU' || functionKey === 'adsKeywordsPerformanceData' || functionKey === 'ppcSpendsDateWise') {
                        // fn(accessToken, profileId, userId, country, region, refreshToken, options)
                        promise = tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                            AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, dailyDateOpts
                        );
                    } else if (functionKey === 'searchKeywords') {
                        // fn(accessToken, profileId, userId, country, region, refreshToken, options)
                        promise = tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                            AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, dailyDateOpts
                        );
                    } else if (functionKey === 'campaignData') {
                        // Entity snapshot — no date range
                        promise = tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                            AdsAccessToken, ProfileId, Region, userId, Country
                        );
                    } else {
                        // Entity endpoints (adsKeywords, etc.) — no date range
                        promise = tokenManager.wrapAdsFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                            AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken
                        );
                    }
                } else if (requiresAccessToken) {
                    // Standard SP-API function
                    if (functionKey === 'shipment' || functionKey === 'brandData') {
                        promise = tokenManager.wrapDataToSendFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                            dataToSend, userId, Base_URI, Country, Region
                        );
                    } else {
                        promise = tokenManager.wrapSpApiFunction(serviceFunction, userId, RefreshToken, AdsRefreshToken)(
                            AccessToken, marketplaceIds, userId, Base_URI, Country, Region
                        );
                    }
                } else if (functionConfig.isCalculationService) {
                    // Calculation services (issueSummary, productIssues, issuesData). They share ONE
                    // computation — see getSharedDashboardData above for why. A key without a storer
                    // falls back to the old self-contained call so an added service cannot silently
                    // do nothing.
                    const storer = CALCULATION_STORERS[functionKey];
                    promise = storer
                        ? getSharedDashboardData().then(storer)
                        : serviceFunction(userId, Country, Region, 'schedule');
                } else {
                    // Reimbursement functions (calculation only, no API call)
                    promise = serviceFunction(userId, Country, Region);
                }

                addToBatch(functionKey, functionConfig, promise, batchNum);

            } catch (setupError) {
                logger.error(`Error setting up ${description}`, { error: setupError.message, userId });
                apiData[dataKey] = { success: false, data: null, error: setupError.message };
            }
        }

        // Execute batches sequentially (same as Integration.js)
        
        // First Batch
        if (firstBatchPromises.length > 0 && runBatch(1)) {
            const firstBatchResults = await Promise.allSettled(firstBatchPromises);
            let resultIndex = 0;
            
            // Process V2/V1 data
            if (scheduledFunctions['v2data'] && AccessToken) {
                apiData.v2data = processApiResult(firstBatchResults[resultIndex++], firstBatchServiceNames[resultIndex - 1] || 'V2 Seller Performance Report');
            } else if (scheduledFunctions['v2data']) {
                apiData.v2data = missingTokenResult("SP-API token not available", spNotConnected, 'sp_not_connected');
            }
            
            if (scheduledFunctions['v1data'] && AccessToken) {
                apiData.v1data = processApiResult(firstBatchResults[resultIndex++], firstBatchServiceNames[resultIndex - 1] || 'V1 Seller Performance Report');
            } else if (scheduledFunctions['v1data']) {
                apiData.v1data = missingTokenResult("SP-API token not available", spNotConnected, 'sp_not_connected');
            }

            // NOTE: the four ads services (ppcSpendsBySKU, adsKeywordsPerformanceData,
            // ppcSpendsDateWise, ppcMetricsAggregated) are deliberately NOT consumed here.
            // getBatchNumber() routes them to `adsBatchPromises` (the isolated sched_ads phase),
            // so they never land in `firstBatchResults` — reading them here drifted `resultIndex`
            // past the end of the settled array and produced phantom "No settled result
            // (index misalignment)" failures. Worse, in the monolithic path (no _batchFilter)
            // those phantom failure objects were truthy, so the Ads Batch's
            // `if (!apiData[dataKey])` guard below then DISCARDED the real ads results.
            // They are consumed correctly in the Ads Batch loop instead.
            // The "Ads token not available" fallbacks are already set for all four by the
            // requiresAdsToken check in the scheduling loop above, which runs in every phase.
        }
        logger.info("First Batch Ends");

        // Get campaign and ad group IDs (needed for batch 3 and 4)
        let campaignIdArray = [];
        let adGroupIdArray = [];
        if (runBatch(2) || runBatch(3) || runBatch(4)) try {
            const idsResult = await this.getCampaignAndAdGroupIds(
                apiData.ppcSpendsBySKU || { success: false }, userId, Region, Country
            );
            campaignIdArray = idsResult.campaignIdArray || [];
            adGroupIdArray = idsResult.adGroupIdArray || [];
        } catch (error) {
            logger.warn('Failed to get campaign and ad group IDs, continuing with empty arrays', {
                error: error.message,
                userId,
                region: Region,
                country: Country
            });
        }

        // Second Batch
        if (secondBatchPromises.length > 0 && runBatch(2)) {
            logger.info("Second Batch Starts");
            const secondBatchResults = await Promise.allSettled(secondBatchPromises);
            let resultIndex = 0;
            
            // Process results in order
            for (const serviceName of secondBatchServiceNames) {
                // Find the corresponding function key
                const functionKey = Object.keys(scheduledFunctions).find(key => 
                    scheduledFunctions[key].description === serviceName
                );
                if (functionKey && resultIndex < secondBatchResults.length) {
                    const dataKey = scheduledFunctions[functionKey].apiDataKey || functionKey;
                    if (!apiData[dataKey]) { // Not already set (skipped)
                        apiData[dataKey] = processApiResult(secondBatchResults[resultIndex], serviceName);
                    }
                    resultIndex++;
                }
            }
        }
        logger.info("Second Batch Ends");

        // Ads Batch (isolated into sched_ads phase): PPC async report services.
        // These take 40-50 min (report create → poll → download → parse) so they
        // run in their own phase to avoid pinning the batch_1_2 worker slot.
        if (adsBatchPromises.length > 0 && runBatch('ads')) {
            logger.info("Ads Batch Starts");
            const adsBatchResults = await Promise.allSettled(adsBatchPromises);
            let resultIndex = 0;
            for (const serviceName of adsBatchServiceNames) {
                const functionKey = Object.keys(scheduledFunctions).find(key =>
                    scheduledFunctions[key].description === serviceName
                );
                if (functionKey && resultIndex < adsBatchResults.length) {
                    const dataKey = scheduledFunctions[functionKey].apiDataKey || functionKey;
                    if (!apiData[dataKey]) {
                        apiData[dataKey] = processApiResult(adsBatchResults[resultIndex], serviceName);
                    }
                    resultIndex++;
                }
            }
        }
        logger.info("Ads Batch Ends");

        // Third Batch
        if (thirdBatchPromises.length > 0 && runBatch(3)) {
            logger.info("Third Batch Starts");
            const thirdBatchResults = await Promise.allSettled(thirdBatchPromises);
            let resultIndex = 0;
            
            // Process results in order
            for (const serviceName of thirdBatchServiceNames) {
                const functionKey = Object.keys(scheduledFunctions).find(key => 
                    scheduledFunctions[key].description === serviceName
                );
                if (functionKey && resultIndex < thirdBatchResults.length) {
                    const dataKey = scheduledFunctions[functionKey].apiDataKey || functionKey;
                    if (!apiData[dataKey]) {
                        // Special handling for MCP functions
                        if (functionKey === 'mcpEconomicsData' || functionKey === 'mcpBuyBoxData') {
                            const result = thirdBatchResults[resultIndex];
                            if (result.status === 'fulfilled') {
                                const value = result.value;
                                // Check if it's already in the error format we return from catch handlers
                                if (value && typeof value === 'object' && 'success' in value) {
                                    apiData[dataKey] = value;
                                } else if (value && value.success) {
                                    apiData[dataKey] = { success: true, data: value.data || value, error: null };
                                } else {
                                    const errorMsg = value?.error || 'Unknown error';
                                    apiData[dataKey] = { success: false, data: null, error: errorMsg };
                                }
                            } else {
                                const errorMsg = result.reason?.message || 'Promise rejected';
                                apiData[dataKey] = { success: false, data: null, error: errorMsg };
                            }
                        } else {
                            apiData[dataKey] = processApiResult(thirdBatchResults[resultIndex], serviceName);
                        }
                    }
                    resultIndex++;
                }
            }
        }
        logger.info("Third Batch Ends");

        // Finance Batch (isolated): syncFinanceData runs alone here.
        // The old combined batch_3_4 phase used to keep this serialised after batch 3 which
        // held the worker slot for 10-25 min while Amazon report polling ran. The new
        // `sched_finance` phase calls `fetchScheduledApiData` with `_batchFilter: ['finance']`
        // so it can run alone without pinning batch 3 / batch 4 work.
        if (financeBatchPromises.length > 0 && runBatch('finance')) {
            logger.info("Finance Batch Starts");
            const financeBatchResults = await Promise.allSettled(financeBatchPromises);
            let resultIndex = 0;
            for (const serviceName of financeBatchServiceNames) {
                const functionKey = Object.keys(scheduledFunctions).find(key =>
                    scheduledFunctions[key].description === serviceName
                );
                if (functionKey && resultIndex < financeBatchResults.length) {
                    const dataKey = scheduledFunctions[functionKey].apiDataKey || functionKey;
                    if (!apiData[dataKey]) {
                        apiData[dataKey] = processApiResult(financeBatchResults[resultIndex], serviceName);
                    }
                    resultIndex++;
                }
            }
            logger.info("Finance Batch Ends");
        }

        // Fourth Batch
        if (fourthBatchPromises.length > 0 && runBatch(4)) {
            logger.info("Fourth Batch Starts");
            const fourthBatchResults = await Promise.allSettled(fourthBatchPromises);
            let resultIndex = 0;
            
            // Process results in order
            for (const serviceName of fourthBatchServiceNames) {
                const functionKey = Object.keys(scheduledFunctions).find(key => 
                    scheduledFunctions[key].description === serviceName
                );
                if (functionKey && resultIndex < fourthBatchResults.length) {
                    const dataKey = scheduledFunctions[functionKey].apiDataKey || functionKey;
                    if (!apiData[dataKey]) {
                        apiData[dataKey] = processApiResult(fourthBatchResults[resultIndex], serviceName);
                    }
                    resultIndex++;
                }
            }
        }
        logger.info("Fourth Batch Ends");

        // Fifth Batch: Calculation services (run after all API fetches complete)
        if (fifthBatchPromises.length > 0 && runBatch(5)) {
            logger.info("Fifth Batch (Calculation Services) Starts");
            const fifthBatchResults = await Promise.allSettled(fifthBatchPromises);
            let resultIndex = 0;
            
            // Process results in order
            for (const serviceName of fifthBatchServiceNames) {
                const functionKey = Object.keys(scheduledFunctions).find(key => 
                    scheduledFunctions[key].description === serviceName
                );
                if (functionKey && resultIndex < fifthBatchResults.length) {
                    const dataKey = scheduledFunctions[functionKey].apiDataKey || functionKey;
                    if (!apiData[dataKey]) {
                        // Calculation services return { success, data, error } format
                        const result = fifthBatchResults[resultIndex];
                        if (result.status === 'fulfilled') {
                            const value = result.value;
                            if (value && typeof value === 'object' && 'success' in value) {
                                apiData[dataKey] = value;
                            } else if (value) {
                                apiData[dataKey] = { success: true, data: value, error: null };
                            } else {
                                apiData[dataKey] = { success: false, data: null, error: 'Unknown error' };
                            }
                        } else {
                            const errorMsg = result.reason?.message || 'Promise rejected';
                            apiData[dataKey] = { success: false, data: null, error: errorMsg };
                        }
                    }
                    resultIndex++;
                }
            }
        }
        logger.info("Fifth Batch (Calculation Services) Ends");

        // Listing items for ACTIVE SKUs — weekly (Sunday), inside batch 4.
        //
        // This used to be a stub that always assigned []. Two things were broken by that:
        //   1. `has_b2b_pricing` never refreshed on the scheduled path (it is only written
        //      by this endpoint and by the inactive-SKU endpoint), so it went stale from
        //      the last manual reconnect onwards.
        //   2. `genericKeyWordArray` was always empty, so the backend-keyword check in
        //      Analyse.js ran against listing data that only refreshed on manual reconnect.
        //
        // Integration.processListingItems is a static taking everything as arguments, so it
        // can be reused directly; it also performs the B2B write itself.
        apiData.genericKeyWordArray = [];
        const listingSkuArray = Array.isArray(productData?.skuArray) ? productData.skuArray : [];
        const listingAsinArray = Array.isArray(productData?.asinArray) ? productData.asinArray : [];
        if (scheduledFunctions['GetListingItem'] && AccessToken && runBatch(4)
            && !excludeSet.has('GetListingItem') && listingSkuArray.length > 0) {
            logger.info("Processing Listing Items (active SKUs)", { skuCount: listingSkuArray.length });
            try {
                const { Integration } = require('../main/Integration.js');
                const genericKeyWordArray = await Integration.processListingItems(
                    AccessToken, listingSkuArray, listingAsinArray, dataToSend,
                    userId, Base_URI, Country, Region, RefreshToken, AdsRefreshToken, loggingHelper
                );
                const fetchedCount = Array.isArray(genericKeyWordArray) ? genericKeyWordArray.length : 0;
                // Persist here rather than leaving the array on apiData: the phased path
                // never calls processAndSaveData, and carrying a few thousand items on
                // apiData for the rest of the phase is pure memory cost.
                if (fetchedCount > 0) {
                    await saveListingItemsData(userId, Country, Region, genericKeyWordArray);
                }
                apiData.listingItems = { success: true, data: { fetchedCount }, error: null };
            } catch (listingError) {
                logger.error("Listing Items (active SKUs) failed", { error: listingError.message, userId });
                apiData.listingItems = { success: false, data: null, error: listingError.message };
            }
        }

        return apiData;
    }

    /**
     * Get campaign and ad group IDs (same as Integration)
     */
    static async getCampaignAndAdGroupIds(ppcSpendsBySKU, userId, Region, Country) {
        let campaignIdArray = [];
        let adGroupIdArray = [];

        try {
            // Use service layer that handles both old (embedded array) and new (separate collection) formats
            const storedSponsoredAdsData = await getProductWiseSponsoredAdsData(userId, Country, Region);

            if (storedSponsoredAdsData && (Array.isArray(storedSponsoredAdsData.campaignIds) || Array.isArray(storedSponsoredAdsData.sponsoredAds))) {
                // Prefer the distinct sets the service now resolves with two `distinct` calls.
                // These ids used to be scraped by walking every row of `sponsoredAds` — 234k
                // iterations on a large account purely to build two Sets. The rows are now
                // aggregated per (asin, adType, date) and no longer carry campaignId/adGroupId at
                // all, so the row-scan below is the pre-aggregation fallback, not the main path.
                if (Array.isArray(storedSponsoredAdsData.campaignIds)) {
                    campaignIdArray = storedSponsoredAdsData.campaignIds;
                    adGroupIdArray = storedSponsoredAdsData.adGroupIds || [];
                } else {
                    const campaignIds = new Set();
                    const adGroupIds = new Set();

                    storedSponsoredAdsData.sponsoredAds.forEach(ad => {
                        if (ad && ad.campaignId) campaignIds.add(ad.campaignId);
                        if (ad && ad.adGroupId) adGroupIds.add(ad.adGroupId);
                    });

                    campaignIdArray = Array.from(campaignIds);
                    adGroupIdArray = Array.from(adGroupIds);
                }
            } else if (ppcSpendsBySKU.success && ppcSpendsBySKU.data?.sponsoredAds) {
                const campaignIds = new Set();
                const adGroupIds = new Set();

                ppcSpendsBySKU.data.sponsoredAds.forEach(item => {
                    if (item && item.campaignId) campaignIds.add(item.campaignId);
                    if (item && item.adGroupId) adGroupIds.add(item.adGroupId);
                });

                campaignIdArray = Array.from(campaignIds);
                adGroupIdArray = Array.from(adGroupIds);
            }
        } catch (dbError) {
            logger.error("Database error while fetching sponsored ads data", {
                error: dbError.message,
                userId
            });
        }

        return { campaignIdArray, adGroupIdArray };
    }

    /**
     * Process inactive listing items and fetch their issues from Amazon SP-API (same as Integration)
     * Updates the Seller model with issues for each inactive SKU
     * 
     * MEMORY OPTIMIZATION: Instead of accumulating all results and updating at the end,
     * we now update the Seller model per batch. This prevents holding all inactive
     * item results in memory at once, which could cause OOM for large catalogs.
     */
    static async processInactiveListingItems(AccessToken, inactiveSkuArray, inactiveAsinArray, dataToSend, userId, Base_URI, Country, Region, RefreshToken, AdsRefreshToken, loggingHelper) {
        logger.info("processInactiveListingItems starting", { 
            inactiveSkuCount: inactiveSkuArray?.length || 0 
        });
        
        // Track total processed count for logging (don't accumulate full results)
        let totalProcessedCount = 0;

        if (!AccessToken || !Array.isArray(inactiveSkuArray) || !Array.isArray(inactiveAsinArray) || inactiveSkuArray.length === 0) {
            logger.info("processInactiveListingItems ended - no inactive SKUs to process");
            return [];
        }

        if (loggingHelper) {
            loggingHelper.logFunctionStart('inactiveListingItems_processing', {
                totalInactiveSkus: inactiveSkuArray.length
            });
        }

        try {
            const MAX_CONCURRENT_ITEMS = 50;
            const BATCH_SIZE = Math.min(MAX_CONCURRENT_ITEMS, inactiveSkuArray.length);
            const totalBatches = Math.ceil(inactiveSkuArray.length / BATCH_SIZE);

            logger.info("processInactiveListingItems batch processing", {
                totalSKUs: inactiveSkuArray.length,
                batchSize: BATCH_SIZE,
                totalBatches
            });

            for (let batchStart = 0; batchStart < inactiveSkuArray.length; batchStart += BATCH_SIZE) {
                const batchEnd = Math.min(batchStart + BATCH_SIZE, inactiveSkuArray.length);
                const batchSKUs = inactiveSkuArray.slice(batchStart, batchEnd);
                const batchASINs = inactiveAsinArray.slice(batchStart, batchEnd);
                const batchNumber = Math.floor(batchStart / BATCH_SIZE) + 1;

                const batchTasks = batchSKUs.map((sku, index) => {
                    return limit(async () => {
                        const delay = (index % 5) * 1000;
                        await new Promise(resolve => setTimeout(resolve, delay));

                        const asin = batchASINs[index];
                        if (!asin) return null;

                        try {
                            const issuesResult = await tokenManager.wrapDataToSendFunction(
                                GetListingItemIssuesForInactive, userId, RefreshToken, AdsRefreshToken
                            )(dataToSend, sku, asin, userId, Base_URI, Country, Region);

                            return issuesResult || null;
                        } catch (listingError) {
                            logger.error("Error processing inactive listing item issues", {
                                error: listingError.message,
                                sku,
                                asin
                            });
                            return null;
                        }
                    });
                });

                const batchResults = await Promise.all(batchTasks);
                const validResults = batchResults.filter(result => result !== null);
                totalProcessedCount += validResults.length;

                // MEMORY OPTIMIZATION: Update Seller model immediately after each batch
                // instead of accumulating all results until the end
                if (validResults.length > 0) {
                    await this.updateSellerProductIssues(userId, Country, Region, validResults);
                }

                logger.info("processInactiveListingItems batch completed", {
                    batchNumber,
                    batchProcessed: validResults.length,
                    batchTotal: batchSKUs.length,
                    totalProcessed: totalProcessedCount,
                    totalRemaining: inactiveSkuArray.length - batchEnd
                });

                if (batchEnd < inactiveSkuArray.length) {
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
            }

            if (loggingHelper) {
                loggingHelper.logFunctionSuccess('inactiveListingItems_processing', { count: totalProcessedCount }, {
                    recordsProcessed: inactiveSkuArray.length,
                    recordsSuccessful: totalProcessedCount
                });
            }
            
            logger.info("processInactiveListingItems ended", {
                processedCount: totalProcessedCount
            });
        } catch (listingError) {
            logger.error("Error during inactive listing items processing", {
                error: listingError.message
            });
            if (loggingHelper) {
                loggingHelper.logFunctionError('inactiveListingItems_processing', listingError);
            }
        }

        // Return empty array - data is already saved to DB per batch
        // This prevents holding all results in memory
        return [];
    }

    /**
     * Update Seller model with issues for inactive products (same as Integration)
     *
     * Also writes `has_b2b_pricing`, which GetListingItemIssuesForInactive returns in the
     * same response and which the scheduled path previously dropped on the floor. Applied
     * in this method rather than through a separate updateSellerProductB2BPricing call so
     * the (potentially multi-MB) seller document is loaded and saved once per batch, not
     * twice. No extra SP-API calls: the data is already in `issuesDataArray`.
     */
    static async updateSellerProductIssues(userId, Country, Region, issuesDataArray) {
        logger.info("updateSellerProductIssues starting", {
            issuesCount: issuesDataArray.length
        });

        try {
            const sellerDetails = await Seller.findOne({ User: userId });
            
            if (!sellerDetails) {
                logger.error("Seller not found for updating product issues", { userId });
                return false;
            }

            // Find the matching seller account
            const accountIndex = sellerDetails.sellerAccount.findIndex(
                account => account.country === Country && account.region === Region
            );

            if (accountIndex === -1) {
                logger.error("Seller account not found for country/region", { userId, Country, Region });
                return false;
            }

            // Create a map of SKU to issues for quick lookup
            const issuesMap = new Map();
            // ...and a separate map for B2B pricing. Kept separate on purpose: a SKU can
            // report B2B pricing without reporting issues and vice versa, and a SKU absent
            // from the response must not be forced to false.
            const b2bPricingMap = new Map();
            const listingIssuesMap = new Map();
            issuesDataArray.forEach(item => {
                if (!item || !item.sku) return;
                if (Array.isArray(item.issues)) {
                    issuesMap.set(item.sku, item.issues);
                }
                // Structured issues travel separately: a SKU can report one
                // without the other, so neither may gate the other.
                if (Array.isArray(item.listingIssues)) {
                    listingIssuesMap.set(item.sku, item.listingIssues);
                }
                if (item.has_b2b_pricing !== undefined) {
                    b2bPricingMap.set(item.sku, item.has_b2b_pricing);
                }
            });

            // Update the products array with issues
            const products = sellerDetails.sellerAccount[accountIndex].products;
            let updatedCount = 0;
            let b2bUpdatedCount = 0;

            products.forEach(product => {
                // Update issues for both Inactive and Incomplete products
                if ((product.status === 'Inactive' || product.status === 'Incomplete') && issuesMap.has(product.sku)) {
                    product.issues = issuesMap.get(product.sku);
                    updatedCount++;
                }
                // Not gated on status: an ACTIVE listing can be suppressed, and
                // that is exactly the case worth reporting.
                if (listingIssuesMap.has(product.sku)) {
                    product.listingIssues = listingIssuesMap.get(product.sku);
                }
                // B2B pricing is not status-dependent — match Integration's semantics and
                // key purely on SKU.
                if (b2bPricingMap.has(product.sku)) {
                    product.has_b2b_pricing = b2bPricingMap.get(product.sku);
                    b2bUpdatedCount++;
                }
            });

            await sellerDetails.save();

            logger.info("updateSellerProductIssues ended", {
                updatedCount,
                b2bUpdatedCount,
                totalProducts: products.length
            });

            return true;
        } catch (error) {
            logger.error("Error updating seller product issues", {
                error: error.message,
                userId
            });
            return false;
        }
    }

    /**
     * Process and save data (same as Integration)
     */
    static async processAndSaveData(params) {
        logger.info("processAndSaveData starting");
        
        const { userId, Region, Country, apiData, productData, merchantListingsData, loggingHelper } = params;

        // Save generic keywords if available - Uses service layer to prevent 16MB limit
        if (Array.isArray(apiData.genericKeyWordArray) && apiData.genericKeyWordArray.length > 0) {
            try {
                await saveListingItemsData(userId, Country, Region, apiData.genericKeyWordArray);
            } catch (dbError) {
                logger.error("Failed to save generic keywords to database", {
                    error: dbError.message
                });
            }
        }
        
        logger.info("processAndSaveData ended");
    }

    /**
     * Create final result object (same as Integration)
     */
    static createFinalResult(apiData, merchantListingsData, productData) {
        return {
            MerchantlistingData: merchantListingsData || null,
            v2data: apiData.v2data?.success ? apiData.v2data.data : null,
            v1data: apiData.v1data?.success ? apiData.v1data.data : null,
            RestockinventoryData: apiData.RestockinventoryData?.success ? apiData.RestockinventoryData.data : null,
            productReview: apiData.productReview?.success ? apiData.productReview.data : null,
            shipment: apiData.shipment?.success ? apiData.shipment.data : null,
            brandData: apiData.brandData?.success ? apiData.brandData.data : null,
            adsKeywords: apiData.adsKeywords?.success ? apiData.adsKeywords.data : null,
            adsKeywordsPerformanceData: apiData.adsKeywordsPerformanceData?.success ? apiData.adsKeywordsPerformanceData.data : null,
            negativeKeywords: apiData.negativeKeywords?.success ? apiData.negativeKeywords.data : null,
            searchKeywords: apiData.searchKeywords?.success ? apiData.searchKeywords.data : null,
            ppcSpendsDateWise: apiData.ppcSpendsDateWise?.success ? apiData.ppcSpendsDateWise.data : null,
            ppcSpendsBySKU: apiData.ppcSpendsBySKU?.success ? apiData.ppcSpendsBySKU.data : null,
            ppcMetricsAggregated: apiData.ppcMetricsAggregated?.success ? apiData.ppcMetricsAggregated.data : null,
            campaignData: apiData.campaignData?.success ? apiData.campaignData.data : null,
            adGroupsData: apiData.adGroupsData?.success ? apiData.adGroupsData.data : null,
            fbaInventoryPlanningData: apiData.fbaInventoryPlanningData?.success ? apiData.fbaInventoryPlanningData.data : null,
            strandedInventoryData: apiData.strandedInventoryData?.success ? apiData.strandedInventoryData.data : null,
            inboundNonComplianceData: apiData.inboundNonComplianceData?.success ? apiData.inboundNonComplianceData.data : null,
            mcpEconomicsData: apiData.mcpEconomicsData?.success ? apiData.mcpEconomicsData.data : null,
            mcpBuyBoxData: apiData.mcpBuyBoxData?.success ? apiData.mcpBuyBoxData.data : null,
            keywordRecommendations: apiData.keywordRecommendations?.success ? apiData.keywordRecommendations.data : null
        };
    }

    /**
     * Generate service summary based on scheduled functions only
     * Only counts services that were scheduled for the current day
     */
    static generateServiceSummary(apiData) {
        const services = [];
        
        // Add all services that were attempted (only scheduled functions have success property)
        // Note: genericKeyWordArray is an array, not an object with success, so it's excluded
        for (const [key, value] of Object.entries(apiData)) {
            // Only count objects with 'success' property (scheduled functions)
            // Exclude arrays and other non-service entries
            if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                services.push({
                    name: key,
                    result: value
                });
            }
        }

        const successful = [];
        const failed = [];
        const warnings = [];

        services.forEach(service => {
            if (service.result.success) {
                successful.push(service.name);
            } else {
                failed.push({
                    service: service.name,
                    error: service.result.error || "Unknown error"
                });
            }
        });

        // All services are treated equally - no critical/non-critical distinction
        // Calculate success percentage based on scheduled functions only
        const successPercentage = services.length > 0 ? Math.round((successful.length / services.length) * 100) : 0;
        
        // Consider overall success if at least one service succeeded
        // This ensures partial data is still usable and the job doesn't fail entirely
        const overallSuccess = successful.length > 0;

        logger.info('Service summary calculated', {
            totalScheduledServices: services.length,
            successful: successful.length,
            failed: failed.length,
            successPercentage: `${successPercentage}%`
        });

        return {
            successful,
            failed,
            warnings,
            overallSuccess,
            successPercentage,
            totalServices: services.length // Only scheduled services are counted
        };
    }

    /**
     * Handle success (same as Integration)
     */
    static async handleSuccess(userId, Country, Region) {
        logger.info("handleSuccess starting");

        try {
            // Unlock the dashboard, then send the ready email best-effort. See firstAnalysisReady.js
            // for why the flag no longer waits for the email.
            const { completeFirstAnalysis } = require('../User/firstAnalysisReady.js');
            const { marked } = await completeFirstAnalysis(userId);
            if (marked) logger.info(`FirstAnalysisDone marked as true for user ${userId}`);
            logger.info("handleSuccess ended");
        } catch (error) {
            logger.error("Error completing first analysis", {
                error: error.message,
                userId
            });
        }
    }

    /**
     * Regenerate the two stored AI views (top opportunities, top products) after a
     * scheduled run has written tasks. Call this from every path that rebuilds tasks —
     * both the phased FINALIZE phase (the live path) and the legacy monolithic run.
     *
     * These cannot be ScheduleConfig batch-5 services: task refresh happens after
     * fetchScheduledApiData completes, so a batch-5 entry would narrate the previous
     * cycle's tasks — and right after weekly renewal, tasks that no longer exist.
     *
     * The trigger is the task REBUILD, not a weekday. Task renewal is a rolling
     * per-account 7-day timer, so it lands on whatever day that account's timer hits;
     * across production accounts it is spread over every weekday, with only a handful
     * on Sunday. A Sunday-only job therefore left most accounts' views describing tasks
     * renewal had already deleted, for up to six days. Keying off the rebuild holds the
     * cost at one generation per account per week (verified against real renewal dates)
     * while moving it to the day the underlying tasks actually change.
     *
     * Sunday stays as a safety net for accounts whose weekly rebuild stopped landing,
     * but only regenerates a view already older than STALE_AI_VIEW_HOURS — otherwise
     * every account would generate on Sunday too, doubling the spend this guards.
     *
     * Never throws: an AI failure must not fail the scheduled run.
     */
    static async refreshAiViews(userId, Country, Region, { tasksRebuilt, rebuildMinIntervalHours = 0, dayOfWeek }) {
        if (!tasksRebuilt && dayOfWeek !== 0) return;

        // 0 waives the service-level throttle, whose premise — nothing changed since
        // the last run — is exactly false at renewal. Task reconcile reports a material
        // change with a non-zero floor instead, so views regenerate at most that often.
        const minIntervalHours = tasksRebuilt ? rebuildMinIntervalHours : STALE_AI_VIEW_HOURS;
        logger.info('Refreshing AI views (scheduled)', {
            userId, country: Country, region: Region,
            reason: tasksRebuilt ? 'tasks rebuilt' : 'sunday stale-view check',
            minIntervalHours
        });

        for (const step of [
            { name: 'top opportunities', run: calculateAndStoreTopOpportunities },
            { name: 'top products', run: calculateAndStoreTopProducts }
        ]) {
            try {
                const result = await step.run(userId, Country, Region, 'schedule', { minIntervalHours });
                if (result.success) {
                    logger.info(`Stored ${step.name} (scheduled)`, {
                        userId, country: Country, region: Region,
                        usedFallback: result.data?.usedFallback,
                        skippedByThrottle: result.skippedByThrottle || false
                    });
                } else {
                    logger.warn(`Failed to store ${step.name} (scheduled)`, {
                        userId, country: Country, region: Region, error: result.error
                    });
                }
            } catch (aiError) {
                logger.error(`Error storing ${step.name} (scheduled)`, {
                    error: aiError.message, userId, country: Country, region: Region
                });
            }
        }
    }

    /**
     * Add new account history
     * Same implementation as Integration.js
     * Uses local calculation service instead of external calculation server
     */
    static async addNewAccountHistory(userId, country, region) {
        logger.info("addNewAccountHistory starting (scheduled)", { userId, country, region });

        try {
            // Validate input parameters
            if (!userId || !country || !region) {
                logger.error("addNewAccountHistory: Missing required parameters", {
                    userId,
                    country,
                    region
                });
                throw new Error('Missing required parameters');
            }

            const { AnalyseService } = require('../main/Analyse.js');
            const { addAccountHistory } = require('../History/addAccountHistory.js');
            
            const getAnalyseData = await AnalyseService.Analyse(userId, country, region);

            if (!getAnalyseData || getAnalyseData.status !== 200) {
                logger.error("addNewAccountHistory: Failed to get analyse data", {
                    userId,
                    country,
                    region,
                    status: getAnalyseData?.status,
                    hasMessage: !!getAnalyseData?.message
                });
                throw new Error(`Failed to get analyse data: status ${getAnalyseData?.status}`);
            }

            // Use local calculation service instead of external server
            const { analyseData } = require('../Calculations/DashboardCalculation.js');
            const calculationResult = await analyseData(getAnalyseData.message, userId, { forceTaskReconcile: true });

            if (!calculationResult?.dashboardData) {
                logger.error("addNewAccountHistory: Failed to calculate dashboard data", {
                    userId,
                    country,
                    region,
                    hasResult: !!calculationResult,
                    hasDashboardData: !!calculationResult?.dashboardData
                });
                throw new Error('Failed to calculate dashboard data');
            }

            const dashboardData = calculationResult.dashboardData;
            const rankingErrors = dashboardData.TotalRankingerrors || 0;
            const conversionErrors = dashboardData.totalErrorInConversion || 0;
            const accountErrors = dashboardData.totalErrorInAccount || 0;
            const profitabilityErrors = dashboardData.totalProfitabilityErrors || 0;
            const sponsoredAdsErrors = dashboardData.totalSponsoredAdsErrors || 0;
            const inventoryErrors = dashboardData.totalInventoryErrors || 0;

            const totalIssues = rankingErrors + conversionErrors + accountErrors + profitabilityErrors + sponsoredAdsErrors + inventoryErrors;
            const healthScore = getAnalyseData.message.AccountData?.getAccountHealthPercentge?.Percentage || 0;
            const numberOfProductsWithIssues = dashboardData.numberOfProductsWithIssues ?? (dashboardData.productWiseError?.length || 0);
            const productCounts = summarizeProducts(dashboardData.TotalProduct);
            const totalProducts = productCounts.products;

            // Log the values being saved for debugging
            logger.info("Saving account history (scheduled)", {
                userId,
                country,
                region,
                healthScore,
                totalProducts,
                numberOfProductsWithIssues,
                totalIssues,
                healthScoreSource: getAnalyseData.message.AccountData?.getAccountHealthPercentge,
                hasV2Data: !!getAnalyseData.message.AccountData?.getAccountHealthPercentge,
                rankingErrors,
                conversionErrors,
                accountErrors,
                profitabilityErrors,
                sponsoredAdsErrors,
                inventoryErrors
            });

            const addAccountHistoryData = await addAccountHistory(
                userId,
                country,
                region,
                healthScore,
                totalProducts,
                numberOfProductsWithIssues,
                totalIssues,
                productCounts.listings,
                { ahrScore: getAnalyseData.message.AccountData?.getAccountHealthPercentge?.ahrScore }
            );

            if (!addAccountHistoryData) {
                throw new Error('Failed to add account history - null result');
            }

            // NOTE: IssueSummary, ProductIssues, and IssuesData are NOT updated here for scheduled runs.
            // They are only recalculated on Sundays via ScheduleConfig (after NumberOfProductReviews runs)
            // This avoids unnecessary daily recalculation of issue counts/data.
            // First-time integration (Integration.js) still calculates them immediately.

            logger.info("addNewAccountHistory completed successfully (scheduled)", { userId, country, region });
            // `tasksRebuilt` tells the caller whether analyseData replaced the whole
            // task set (weekly renewal) rather than only appending new tasks — the
            // signal the AI views key off. Wrapped rather than returned bare so the
            // history document stays available.
            return {
                history: addAccountHistoryData,
                tasksRebuilt: calculationResult.tasksRebuilt === true,
                taskAiRefreshMinIntervalHours: calculationResult.taskAiRefreshMinIntervalHours || 0
            };

        } catch (error) {
            logger.error("Error in addNewAccountHistory (scheduled)", {
                error: error.message,
                stack: error.stack,
                userId,
                country,
                region
            });
            throw error; // Re-throw so caller can handle
        }
    }

    // =========================================================================
    // PHASED EXECUTION METHODS
    // These methods break getScheduledApiData into independent BullMQ jobs.
    // Each phase re-fetches tokens (resilient to worker restarts) and passes
    // minimal data forward via phaseData.
    // The existing getScheduledApiData() is preserved as legacy fallback.
    // =========================================================================

    /**
     * Append per-service results from a phase's `apiData` to the run's logging
     * session so the frontend "user logging" page shows the exact error for every
     * service — same visibility the integration worker gets via
     * processAndLogBatchResults. The phased pipeline calls fetchScheduledApiData
     * with `loggingHelper: null`, so its per-service outcomes never reached the
     * session before; this closes that gap. sessionId is threaded via phaseData
     * (set in InitPhase, preserved across phases by createNextPhaseJobData).
     * Non-fatal: logging failures never affect the phase result.
     */
    static async _logApiResultsToSession(sessionId, apiData, userId, region, country, phaseName) {
        if (!sessionId || !apiData || typeof apiData !== 'object') return;
        const LoggingHelper = require('../../utils/LoggingHelper.js');
        // contextData.{userId,region,country} are required by the schema.
        const contextData = { userId, region, country };
        for (const [key, value] of Object.entries(apiData)) {
            if (!value || typeof value !== 'object' || Array.isArray(value) || !('success' in value)) continue;
            try {
                if (value.skipped === true) {
                    // Not connected (CREDENTIAL_SKIP_MODE=on): nothing was attempted, so this is
                    // not a failure. The schema's `skipped` status is counted separately by
                    // UserAccountLogs.updateSummary.
                    await LoggingHelper.addLogToSession(sessionId, {
                        functionName: key,
                        logType: 'info',
                        status: 'skipped',
                        message: `${key} skipped: ${value.error || value.reason || 'not connected'}`,
                        contextData
                    });
                } else if (value.success === false) {
                    await LoggingHelper.addLogToSession(sessionId, {
                        functionName: key,
                        logType: 'error',
                        status: 'failed',
                        message: `${key} failed: ${value.error || 'unknown error'}`,
                        errorDetails: { errorMessage: value.error || 'unknown error', phase: phaseName },
                        contextData
                    });
                } else {
                    await LoggingHelper.addLogToSession(sessionId, {
                        functionName: key,
                        logType: 'success',
                        status: 'completed',
                        message: `${key} completed successfully`,
                        contextData
                    });
                }
            } catch (_) { /* non-fatal — never break a phase over logging */ }
        }
    }

    /**
     * Phase 1: INIT
     * Validate user, generate tokens, fetch merchant listings, start tracking.
     */
    static async executeScheduledInitPhase(userId, Region, Country) {
        logger.info(`[ScheduledIntegration:InitPhase] Starting for user ${userId}, ${Country}-${Region}`);

        let loggingHelper = null;
        let sessionId = null;
        try {
            loggingHelper = new LoggingHelper(userId, Region, Country);
            await loggingHelper.initSession();
            sessionId = loggingHelper.sessionId;
            loggingHelper.logFunctionStart('ScheduledIntegration.InitPhase', { userId, region: Region, country: Country });
        } catch (e) {
            logger.warn(`[ScheduledIntegration:InitPhase] Failed to create logging session: ${e.message}`);
        }

        try {
            const validationResult = await this.validateInputs(userId, Region, Country);
            if (!validationResult.success) return { success: false, error: validationResult.error, statusCode: validationResult.statusCode };

            const config = this.getConfiguration(Region, Country);
            if (!config.success) return { success: false, error: config.error, statusCode: config.statusCode };
            const { Base_URI, Marketplace_Id, regionConfig, marketplaceIds } = config;

            const sellerDataResult = await this.getSellerDataAndTokens(userId, Region, Country);
            if (!sellerDataResult.success) return { success: false, error: sellerDataResult.error, statusCode: sellerDataResult.statusCode };
            const { RefreshToken, AdsRefreshToken, ProfileId, sellerId } = sellerDataResult;

            const credentialsResult = await this.generateCredentials(regionConfig, loggingHelper);
            if (!credentialsResult.success) return { success: false, error: credentialsResult.error, statusCode: credentialsResult.statusCode };

            const tokenResult = await this.generateTokens(userId, RefreshToken, AdsRefreshToken, loggingHelper);
            // Once per run, here only: batch phases re-run the exchange (mostly cache hits) and
            // would only repeat the same write.
            await this._recordCredentialRevocation(userId, Country, Region, tokenResult.revocation);
            if (!tokenResult.success) return { success: false, error: tokenResult.error, statusCode: tokenResult.statusCode };
            const { AccessToken, AdsAccessToken } = tokenResult;

            tokenManager.setTokens(userId, AccessToken, AdsAccessToken, RefreshToken, AdsRefreshToken);

            const dayOfWeek = new Date().getDay();
            const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            logger.info(`[ScheduledIntegration:InitPhase] Processing for ${dayNames[dayOfWeek]} (day ${dayOfWeek})`, { userId, Region, Country });

            // DataFetchTracking runs every day now that PPC reports are daily.
            // Previously gated to Mon/Wed/Fri only.
            let trackingEntryId = null;
            {
                const { getDefaultReportDateRange } = require('../../utils/reportDateRange.js');
                const trackingRange = getDefaultReportDateRange(30);
                try {
                    // startTrackingForRun, NOT startTracking: BullMQ re-runs a job whose lock
                    // lapses (lockDuration 20min, maxStalledCount 3), so this line can execute up
                    // to four times for ONE run. The plain create has no dedup, so each execution
                    // used to leave another orphaned `started` doc behind.
                    const entry = await DataFetchTrackingService.startTrackingForRun(userId, Country, Region, { startDate: trackingRange.startDate, endDate: trackingRange.endDate }, sessionId);
                    trackingEntryId = entry._id.toString();
                    logger.info('[ScheduledIntegration:InitPhase] Calendar tracking started', { trackingId: trackingEntryId, dayName: dayNames[dayOfWeek], dataRange: trackingRange });
                } catch (te) {
                    logger.warn('[ScheduledIntegration:InitPhase] Failed to start calendar tracking', { error: te.message });
                }
            }

            const merchantListingsData = await this.fetchMerchantListings(AccessToken, marketplaceIds, userId, Country, Region, Base_URI, RefreshToken, AdsRefreshToken, loggingHelper);

            await runFbaInventorySyncForMarketplace({
                userId,
                country: Country,
                region: Region,
                accessToken: AccessToken,
                loggingHelper,
            });

            const productData = this.extractProductData(merchantListingsData, Country, Region);
            const inactiveProductData = this.extractInactiveProductData(merchantListingsData, Country, Region);

            logger.info(`[ScheduledIntegration:InitPhase] Completed for user ${userId}`, {
                asinCount: productData.asinArray?.length || 0,
                inactiveCount: inactiveProductData.inactiveSkuArray?.length || 0
            });

            // DashboardSlice write (additive, non-fatal): "listings" summary used by
            // finalize's slice-assembler path. The active/inactive counts here mirror
            // what `productWiseError` length renders on the dashboard today.
            await dashboardSliceService.writeSlice({
                userId,
                country: Country,
                region: Region,
                sliceKey: SLICE_KEYS.LISTINGS,
                producedByPhase: 'sched_init',
                data: {
                    activeProductCount: productData.asinArray?.length || 0,
                    inactiveProductCount: inactiveProductData.inactiveSkuArray?.length || 0,
                    hasAdsAccount: !!AdsRefreshToken,
                    sellerId: sellerId || null,
                    dayOfWeek,
                    capturedAt: new Date().toISOString()
                }
            });

            if (loggingHelper) {
                loggingHelper.logFunctionSuccess('ScheduledIntegration.InitPhase', null, { recordsProcessed: productData.asinArray?.length || 0 });
                await loggingHelper.saveSession();
            }

            return {
                success: true,
                dataForNextPhase: {
                    asinArray: productData.asinArray,
                    skuArray: productData.skuArray,
                    inactiveSkuArray: inactiveProductData.inactiveSkuArray,
                    inactiveAsinArray: inactiveProductData.inactiveAsinArray,
                    sellerId,
                    hasAdsAccount: !!AdsRefreshToken,
                    sessionId,
                    dayOfWeek,
                    trackingEntryId,
                    apiResults: {}
                }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:InitPhase] Failed for user ${userId}:`, error);
            if (loggingHelper) { loggingHelper.logFunctionError('ScheduledIntegration.InitPhase', error); await loggingHelper.endSession('failed'); }
            // Carry trackingEntryId even on failure. It is created above, but used to be returned
            // ONLY inside the success path's dataForNextPhase — so a throw after creation (e.g. in
            // fetchMerchantListings, runFbaInventorySyncForMarketplace or writeSlice) lost the id
            // for good. The worker still advances the chain on failure by design, so the pipeline
            // reached sched_finalize looking entirely normal while `phaseData.trackingEntryId` was
            // undefined; finalize's `if (trackingEntryId)` guard then skipped its whole closing
            // block and the doc was orphaned from birth, silently. Nothing logged it.
            return {
                success: false,
                error: error.message,
                statusCode: 500,
                dataForNextPhase: { trackingEntryId, sessionId }
            };
        }
    }

    /**
     * Shared helper: re-fetch tokens and config for a batch phase.
     * Each batch phase calls this so it survives worker restarts.
     */
    static async _prepareForBatchPhase(userId, Region, Country, phaseData) {
        const config = this.getConfiguration(Region, Country);
        if (!config.success) throw new Error(config.error);
        const { Base_URI, Marketplace_Id, regionConfig, marketplaceIds } = config;

        const sellerDataResult = await this.getSellerDataAndTokens(userId, Region, Country);
        if (!sellerDataResult.success) throw new Error(sellerDataResult.error);
        const { RefreshToken, AdsRefreshToken, ProfileId, sellerId } = sellerDataResult;

        const credentialsResult = await this.generateCredentials(regionConfig, null);
        if (!credentialsResult.success) throw new Error(credentialsResult.error);
        const credentials = credentialsResult.credentials;

        const tokenResult = await this.generateTokens(userId, RefreshToken, AdsRefreshToken, null);
        if (!tokenResult.success) throw new Error(tokenResult.error);
        const { AccessToken, AdsAccessToken } = tokenResult;

        tokenManager.setTokens(userId, AccessToken, AdsAccessToken, RefreshToken, AdsRefreshToken);

        // Fetch active product arrays directly from DB instead of phaseData
        const productArrays = await this._fetchProductArraysFromDB(userId, Country, Region);
        const dataToSend = this.prepareDataToSend(Marketplace_Id, AccessToken, credentials, productArrays.asinArray, Country, sellerId);

        return {
            AccessToken, AdsAccessToken, RefreshToken, AdsRefreshToken, ProfileId, sellerId,
            marketplaceIds, Base_URI, credentials, dataToSend, productArrays
        };
    }

    /**
     * Fetch active/inactive product arrays directly from the Seller model.
     */
    static async _fetchProductArraysFromDB(userId, country, region) {
        const asinArray = [];
        const skuArray = [];
        const inactiveAsinArray = [];
        const inactiveSkuArray = [];

        // Project only the product sub-fields used to build the arrays (asin/sku/status),
        // plus country/region for account matching — avoids loading the heavy per-product
        // fields (issues[], itemName, price, etc.) that this function never reads.
        const seller = await Seller.findOne(
            { User: userId },
            {
                'sellerAccount.country': 1,
                'sellerAccount.region': 1,
                'sellerAccount.products.asin': 1,
                'sellerAccount.products.sku': 1,
                'sellerAccount.products.status': 1
            }
        ).lean();
        if (!seller || !Array.isArray(seller.sellerAccount)) {
            logger.warn('[ScheduledIntegration:_fetchProductArraysFromDB] Seller not found or no accounts', { userId, country, region });
            return { asinArray, skuArray, inactiveAsinArray, inactiveSkuArray };
        }

        const account = seller.sellerAccount.find(
            acc => acc && acc.country === country && acc.region === region
        );

        if (!account || !Array.isArray(account.products)) {
            logger.warn('[ScheduledIntegration:_fetchProductArraysFromDB] No matching account or products', { userId, country, region });
            return { asinArray, skuArray, inactiveAsinArray, inactiveSkuArray };
        }

        for (const product of account.products) {
            if (!product || typeof product !== 'object') continue;
            const asin = typeof product.asin === 'string' ? product.asin.trim() : '';
            const sku = typeof product.sku === 'string' ? product.sku.trim() : '';
            if (!asin || !sku) continue;

            if (product.status === 'Active') {
                asinArray.push(asin);
                skuArray.push(sku);
            } else if (product.status === 'Inactive' || product.status === 'Incomplete') {
                inactiveAsinArray.push(asin);
                inactiveSkuArray.push(sku);
            }
        }

        logger.info('[ScheduledIntegration:_fetchProductArraysFromDB] Fetched product arrays from DB', {
            userId, country, region, active: asinArray.length, inactive: inactiveAsinArray.length
        });

        return { asinArray, skuArray, inactiveAsinArray, inactiveSkuArray };
    }

    // =========================================================================
    // DashboardSlice helpers (additive, non-fatal — see DashboardSliceService).
    // Function-key → slice categorisation. Keeping it static here means the
    // mapping lives next to the phase logic that produces it; if a new service
    // is added to ScheduleConfig.js, only this map needs updating.
    // =========================================================================
    static _SLICE_CATEGORY_MAP = {
        // Ads slice (sched_ads phase — PPC async report services)
        ads: [
            'ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise',
            'ppcMetricsAggregated'
        ],
        // PPC slice (entity endpoints that remain in batch_3/batch_4 via Mon/Wed/Fri)
        ppc: ['adsKeywords', 'campaignData'],
        // Inventory slice (batch 2)
        inventory: [
            'RestockinventoryData', 'fbaInventoryPlanningData',
            'strandedInventoryData', 'inboundNonComplianceData', 'ltsfData',
            'suppressedListingsData', 'removalOrdersData', 'fbaFeeEstimatesData', 'customerReturnsData'
        ],
        // Performance slice (batch 1/2 — V2/V1 perf + reviews + ledger/reimbursement reads)
        performance: [
            'v2data', 'v1data', 'productReview',
            'ledgerSummaryViewData', 'ledgerDetailViewData', 'fbaReimbursementsData',
            'calculateShipmentDiscrepancy', 'calculateLostInventoryReimbursement',
            'calculateDamagedInventoryReimbursement', 'calculateDisposedInventoryReimbursement'
        ],
        // MCP slice (batch 3 — shipment + brand + adGroups + MCP SalesOnly + BuyBox)
        mcp: ['shipment', 'brandData', 'adGroupsData', 'mcpEconomicsData', 'mcpBuyBoxData', 'brandOffersData', 'weeklySignalsData'],
        // Finance slice (isolated finance phase)
        finance: ['financeSync'],
        // Keywords slice (batch 4)
        keywords: ['negativeKeywords', 'searchKeywords', 'keywordRecommendations'],
        // Issues slice (calc_review phase)
        issues: ['issueSummary', 'productIssues', 'issuesData']
    };

    /**
     * Build a single slice payload from a phase's apiData.
     * Returns null when no matching service ran (so we don't overwrite a
     * previously-written slice with empty data).
     */
    static _buildSlicePayload(sliceKey, apiData) {
        const keys = ScheduledIntegration._SLICE_CATEGORY_MAP[sliceKey] || [];
        const services = {};
        let ran = 0;
        let succeeded = 0;
        let failed = 0;
        const errors = [];

        for (const k of keys) {
            const v = apiData ? apiData[k] : undefined;
            if (!v || typeof v !== 'object' || !('success' in v)) continue;
            ran += 1;
            services[k] = { success: !!v.success, error: v.error || null };
            if (v.success) succeeded += 1;
            else { failed += 1; if (v.error) errors.push({ service: k, error: v.error }); }
        }

        if (ran === 0) return null;

        return {
            services,
            counts: { ran, succeeded, failed },
            errors,
            producedAt: new Date().toISOString()
        };
    }

    /**
     * Write the slice documents that belong to a given phase.
     * Slice writes never throw — DashboardSliceService swallows errors.
     *
     * @param {string} phaseName  - e.g. 'sched_batch_1_2'
     * @param {Array<string>} sliceKeys - which slices this phase produces
     * @param {Object} args - { userId, country, region, apiData }
     */
    static async _writePhaseSlices(phaseName, sliceKeys, args) {
        const { userId, country, region, apiData } = args;
        await Promise.all(
            sliceKeys.map(sliceKey => {
                const data = ScheduledIntegration._buildSlicePayload(sliceKey, apiData);
                if (!data) return null;
                return dashboardSliceService.writeSlice({
                    userId,
                    country,
                    region,
                    sliceKey,
                    producedByPhase: phaseName,
                    data
                });
            })
        );
    }

    /**
     * Phase 2: BATCH_1_2
     * Runs original batches 1 and 2 (reports, PPC, inventory).
     */
    static async executeScheduledBatch1And2Phase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:Batch1And2Phase] Starting for user ${userId}, ${Country}-${Region}`);
        // P8: when enabled, run the SP-API REPORT services (V2/V1 perf, restock, FBA planning,
        // stranded) through the async engine so the worker isn't held during report generation.
        // The remaining batch 1/2 services (non-report + any not-yet-converted report services)
        // run inline on the first tick via _excludeFunctions. Inline path is the fallback.
        if (adsAsyncEnabledFor(userId)) {
            return this.executeScheduledBatch1And2PhaseAsync(userId, Region, Country, phaseData);
        }
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: [1, 2]
            });

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            // DashboardSlice writes (additive, non-fatal): this phase produces the
            // inventory + performance slices. PPC report data moved to sched_ads phase.
            await this._writePhaseSlices(
                'sched_batch_1_2',
                [SLICE_KEYS.INVENTORY, SLICE_KEYS.PERFORMANCE],
                { userId, country: Country, region: Region, apiData }
            );

            logger.info(`[ScheduledIntegration:Batch1And2Phase] Completed for user ${userId}`, { servicesRun: Object.keys(phaseApiResults).length });
            return {
                success: true,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:Batch1And2Phase] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase: BATCH_1_2 (non-blocking variant — P8). Runs the SP-API REPORT services through
     * the async engine (submit → release worker → re-check), while the non-report services
     * (and any not-yet-converted report services, e.g. the Saturday-only ledger/reimbursement
     * reports) run inline once on the first tick. Data identical — the async adapters reuse
     * each service's own download+parse+save code.
     */
    static async executeScheduledBatch1And2PhaseAsync(userId, Region, Country, phaseData = {}) {
        const dow = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();
        // All convertible SP-API report services in batch 1/2. Daily ones (perf/inventory)
        // always run; the weekly ones (ledger/reimbursements — Saturday) are gated by the
        // schedule so they only go async on the day they're actually scheduled. Any not
        // scheduled today are simply not submitted (and not excluded → they don't run inline
        // either, matching the schedule).
        const convertible = [
            require('../Sp_API/V2_Seller_Performance_Report.js').spApiAsync,
            require('../Sp_API/GET_V1_SELLER_PERFORMANCE_REPORT.js').spApiAsync,
            require('../Sp_API/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT.js').spApiAsync,
            require('../Sp_API/GET_FBA_INVENTORY_PLANNING_DATA.js').spApiAsync,
            require('../Sp_API/GET_STRANDED_INVENTORY_UI_DATA.js').spApiAsync,
            require('../Sp_API/GET_FBA_REIMBURSEMENTS_DATA.js').spApiAsync,
            require('../Sp_API/GET_FBA_FULFILLMENT_INBOUND_NONCOMPLIANCE_DATA.js').spApiAsync,
            require('../Sp_API/GET_LEDGER_SUMMARY_VIEW_DATA.js').spApiAsync,
            require('../Sp_API/GET_LEDGER_DETAIL_VIEW_DATA.js').spApiAsync,
            require('../Sp_API/GET_MERCHANTS_LISTINGS_FYP_REPORT.js').spApiAsync,
            require('../Sp_API/GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA.js').spApiAsync,
            require('../Sp_API/GetProductWiseFBAData.js').spApiAsync,
            require('../Sp_API/GetProductWiseFBAData.js').getReportForRefunzo.spApiAsync,
        ];
        const services = convertible.filter(s => shouldRunFunction(s.serviceName, dow));
        const excludeKeys = services.map(s => s.serviceName);
        const inlineOnFirstTick = async (ctx) => {
            const dow = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();
            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek: dow,
                _batchFilter: [1, 2], _excludeFunctions: excludeKeys
            });
            const out = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    out[key] = { success: value.success, error: value.error || null };
                }
            }
            return out;
        };
        return this._runAsyncAdsPhase({
            userId, Region, Country, phaseData, group: 'sched_batch_1_2', services,
            inlineOnFirstTick, sliceKeys: [SLICE_KEYS.INVENTORY, SLICE_KEYS.PERFORMANCE],
            // SP-API specs carry no dates, so the run must be named by day explicitly — without
            // it runDate was null and these reports refreshed only when their rows expired (~30 days).
            runDate: marketplaceTodayStr(Country),
            // These are SP-API report services, not Amazon Ads. Without this the shared
            // runner reports their failures as "all Amazon Ads reports failed" and tells
            // the seller to re-authorize Ads — the wrong integration entirely.
            integration: 'SP-API',
            // SP-API reports: wait ~15 min before the first check, then re-check every ~15 min.
            pollConfig: {
                initialDelayMs: parseInt(process.env.SPAPI_INITIAL_POLL_DELAY_MS || '900000', 10), // 15 min
                pollDelayMs: parseInt(process.env.SPAPI_POLL_DELAY_MS || '900000', 10),            // 15 min
                maxPollAttempts: parseInt(process.env.SPAPI_MAX_POLL_ATTEMPTS || '16', 10),        // 16 × 15min = 4h
            },
            // Skip only if the account has NO tokens at all; otherwise proceed and let each
            // spec / inline service self-gate on its required token.
            tokenGuard: (ctx) => (!ctx.AccessToken && !ctx.AdsAccessToken) ? 'No tokens available' : null,
            buildArgsFrom: (ctx) => ({
                userId, country: Country, region: Region,
                accessToken: ctx.AccessToken,
                baseuri: (ctx.Base_URI || '').replace(/^https?:\/\//, ''),
                marketplaceIds: ctx.marketplaceIds,
            }),
        });
    }

    /**
     * Phase: ADS (new, post-split from batch_1_2)
     *
     * All PPC async report services: PPCMetrics, PPCProductWise, PPCUnitsSold,
     * DateWiseSpend, WastedSpendKeywords. These take 40-50 min because of the
     * async report create → poll → download → parse cycle with Amazon Ads API.
     *
     * Isolating them means sched_batch_1_2 completes in 3-5 min (reports + inventory)
     * instead of 40-50 min, freeing the worker slot much earlier.
     *
     * These now run daily (moved from Mon/Wed/Fri) so the dashboard always shows
     * yesterday's ad spend.
     */
    static async executeScheduledAdsPhase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:AdsPhase] Starting for user ${userId}, ${Country}-${Region}`);
        // Central fetch (ESF_SHARED_ADS=owner): when Bid Bison already holds every day of the window, its four Ads reports are not
        // asked again; every reader takes these days from Bid Bison. The weekly targets snapshot still runs (async path).
        const adsWindow = this._adsResyncWindow(Country);
        if (await this._adsFromBidBison(userId, Region, Country, phaseData, adsWindow)) {
            const fromBidBison = this._bidBisonAdsResults();
            const apiResults = { ...(phaseData.apiResults || {}), ...fromBidBison };
            if (adsAsyncEnabledFor(userId)) {
                return this._runAsyncAdsPhase({
                    userId, Region, Country, phaseData: { ...phaseData, apiResults }, group: 'sched_ads',
                    services: [require('../AmazonAds/AdsTargets.js').adsAsync], sliceKeys: [SLICE_KEYS.ADS], dateRange: adsWindow,
                });
            }
            await this._logApiResultsToSession(phaseData.sessionId, fromBidBison, userId, Region, Country, phaseData.phase || 'scheduled');
            await this._writePhaseSlices('sched_ads', [SLICE_KEYS.ADS], { userId, country: Country, region: Region, apiData: fromBidBison });
            return { success: true, error: null, dataForNextPhase: { apiResults } };
        }
        // P8: when ADS_ASYNC_ENABLED is set, use the non-blocking path (submit reports,
        // release the worker, re-check on a BullMQ delayed job) so a worker slot is not
        // pinned for the ~minutes-to-hours Amazon takes to generate reports. The inline
        // path below is the DEFAULT and the fallback if the flag is off.
        if (adsAsyncEnabledFor(userId)) {
            return this.executeScheduledAdsPhaseAsync(userId, Region, Country, phaseData);
        }
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: ['ads']
            });

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            // DashboardSlice write (additive, non-fatal): "ads" slice summarises PPC report results.
            await this._writePhaseSlices(
                'sched_ads',
                [SLICE_KEYS.ADS],
                { userId, country: Country, region: Region, apiData }
            );

            // Honest phase status: the worker pipeline always advances to the
            // next phase, but the *recorded* outcome on this row must reflect
            // whether any ads service actually returned data. Finalize uses
            // these flags to decide whether to stamp lastDailyUpdate (A.3).
            //
            // The phase counts as a (partial) success when at least one ads service
            // returned data AND, if it ran, ppcMetricsAggregated succeeded — see
            // _adsOutcomeOk for why that one service is required.
            const adsServiceKeys = ['ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise', 'ppcMetricsAggregated'];
            const adsResults = adsServiceKeys
                .map(k => phaseApiResults[k])
                .filter(r => r && typeof r === 'object');
            const anyAdsSucceeded = adsResults.some(r => r.success === true);
            const adsRan = adsResults.length > 0;
            const phaseSucceeded = !adsRan || this._adsOutcomeOk(phaseApiResults);
            const phaseError = phaseSucceeded
                ? null
                : (anyAdsSucceeded
                    ? `PPC metrics failed: ${phaseApiResults.ppcMetricsAggregated?.error || 'unknown error'}`
                    : (adsResults.find(r => r.error)?.error || 'No ads services returned data'));

            logger.info(`[ScheduledIntegration:AdsPhase] Completed for user ${userId}`, {
                servicesRun: Object.keys(phaseApiResults).length,
                adsServicesRan: adsResults.length,
                anyAdsSucceeded,
                phaseSucceeded
            });
            return {
                success: phaseSucceeded,
                error: phaseError,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:AdsPhase] Failed for user ${userId}:`, error);
            // Carry the failure FORWARD, don't just report it here. Finalize decides whether to
            // stamp lastDailyUpdate by inspecting whether any ads key is present in apiResults
            // (see the gate near markDailyUpdateComplete). Returning without dataForNextPhase
            // leaves those keys absent, which finalize reads as "no ads service ran" — i.e. as
            // benign — and it stamps the day complete, skipping the account until tomorrow. That
            // is the silent data-hole this gate exists to prevent, so a hard failure here must be
            // visible to it. Marking all four failed is the safe reading: the phase threw, so we
            // genuinely do not know that any of them succeeded.
            const adsServiceKeys = ['ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise', 'ppcMetricsAggregated'];
            const failedAdsResults = {};
            for (const key of adsServiceKeys) {
                failedAdsResults[key] = { success: false, error: `Ads phase failed: ${error.message}` };
            }
            return {
                success: false,
                error: error.message,
                statusCode: 500,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...failedAdsResults } }
            };
        }
    }

    /**
     * Central fetch (ESF_SHARED_ADS=owner): whether this run takes its Ads days from Bid Bison instead of asking Amazon. Only when
     * SellerQI already holds Ads data for the account (the first fetch is always its own) and Bid Bison measured every day of
     * `window` for every report these services save (OwnerAds.coversAdsWindow; when it cannot answer, SellerQI fetches its own).
     * An async run decides on its first tick; later ticks follow that decision (its results carry `source: 'bidbison'`).
     */
    static async _adsFromBidBison(userId, Region, Country, phaseData, window) {
        const OwnerAds = require('../Platform/OwnerAds.js');
        if (!OwnerAds.enabled()) return false;
        if (phaseData.adsAsyncStarted) return phaseData.apiResults?.ppcMetricsAggregated?.source === 'bidbison';
        try {
            const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel.js');
            if (!(await PPCMetrics.exists({ userId: String(userId), country: Country, region: Region }))) return false;
            const covered = await OwnerAds.coversAdsWindow(userId, Country, Region, window.startDate, window.endDate);
            logger.info(`[ScheduledIntegration:AdsPhase] Bid Bison ${covered ? 'holds' : 'does not hold'} every Ads day of ${window.startDate}..${window.endDate} for user ${userId}, ${Country}-${Region}${covered ? ': not asked again' : ''}`);
            return covered;
        } catch (e) {
            logger.warn(`[ScheduledIntegration:AdsPhase] Bid Bison coverage check failed for user ${userId}, ${Country}-${Region}; own fetch: ${e.message}`);
            return false;
        }
    }

    /**
     * Owner mode for batch 4's search terms: true when SellerQI already holds search terms for this marketplace and Bid Bison
     * measured every day of `window`. Anything else (off, first fetch, Bid Bison cannot answer) = SellerQI fetches its own.
     */
    static async _searchTermsFromBidBison(userId, Region, Country, window) {
        const OwnerAds = require('../Platform/OwnerAds.js');
        if (!OwnerAds.enabled()) return false;
        try {
            const SearchTerms = require('../../models/amazon-ads/SearchTermsModel.js');
            if (!(await SearchTerms.exists({ userId: String(userId), country: Country, region: Region }))) return false;
            const covered = await OwnerAds.coversSearchTermsWindow(userId, Country, Region, window.startDate, window.endDate);
            logger.info(`[ScheduledIntegration:Batch4Phase] Bid Bison ${covered ? 'holds' : 'does not hold'} every search-term day of ${window.startDate}..${window.endDate} for user ${userId}, ${Country}-${Region}${covered ? ': not asked again' : ''}`);
            return covered;
        } catch (e) {
            logger.warn(`[ScheduledIntegration:Batch4Phase] Bid Bison search-term check failed for user ${userId}, ${Country}-${Region}; own fetch: ${e.message}`);
            return false;
        }
    }

    /** The four Ads services' results when their days come from Bid Bison (the day counts as fetched). */
    static _bidBisonAdsResults() {
        const keys = ['ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise', 'ppcMetricsAggregated'];
        return Object.fromEntries(keys.map((k) => [k, { success: true, error: null, source: 'bidbison' }]));
    }

    /**
     * Phase: ADS (non-blocking variant — P8). BidBison-style "submit → release → re-check".
     *
     * All four ADS-phase services are driven through the async engine: on the first tick
     * every report is CREATED (SUBMITTED rows) and the worker is released; each later
     * (delayed) tick polls, downloading reports as they finish; once all are terminal the
     * phase does any per-service combine+save and advances to sched_batch_3. A worker slot
     * is therefore never held while Amazon is generating reports.
     *
     * Each service module exposes a uniform `adsAsync = { serviceName, buildSpecs, saveFromRows }`
     * adapter (see the service files). buildSpecs() reuses that service's existing
     * create/download/process internals verbatim, so the DATA is identical to the inline path.
     *
     * State (carried in phaseData): `adsAsyncStarted` (SUBMIT done) + `adsPollAttempt`.
     */
    static async executeScheduledAdsPhaseAsync(userId, Region, Country, phaseData = {}) {
        const services = [
            require('../AmazonAds/GetPPCMetrics.js').adsAsync,
            require('../AmazonAds/GetPPCProductWise.js').adsAsync,
            require('../AmazonAds/GetWastedSpendKeywords.js').adsAsync,
            require('../AmazonAds/GetDateWiseSpendKeywords.js').adsAsync,
            // Weekly (skips itself while this week's snapshot exists): product and auto
            // targets with bids, so ACoS tasks can propose target bid cuts too.
            require('../AmazonAds/AdsTargets.js').adsAsync,
        ];
        return this._runAsyncAdsPhase({
            userId, Region, Country, phaseData, group: 'sched_ads', services, sliceKeys: [SLICE_KEYS.ADS],
            // The inline window. Without it every buildSpecs fell back to its own 30-day default.
            dateRange: this._adsResyncWindow(Country),
        });
    }

    /**
     * Generic engine-driven runner shared by the ADS-report phases (sched_ads,
     * sched_ads_catchup, and searchKeywords in sched_batch_4). SUBMIT on first entry
     * (create every report, release worker), POLL on delayed re-entries, then per-service
     * combine+save once all reports are terminal. Scoped by `group` so phases sharing a
     * runDate don't collide. `dateRange` restricts to a single day (catch-up).
     * `inlineOnFirstTick(ctx)` runs any non-polling sibling services once (BATCH_4).
     */
    static async _runAsyncAdsPhase({ userId, Region, Country, phaseData, group, services, dateRange = null, runDate: runDateOverride = null, inlineOnFirstTick = null, sliceKeys = [], buildArgsFrom = null, tokenGuard = null, pollConfig = null, integration = 'Amazon Ads' }) {
        const { runAsyncAdsReports } = require('../AmazonAds/asyncReportEngine.js');
        const AsyncReportRequest = require('../../models/amazon-ads/AsyncReportRequestModel.js');
        // Same descriptor the engine uses for its own failures: keeps the message verbatim (so
        // substring classification still works) and bounds it so an axios error body cannot bloat
        // the session log.
        const { describeError } = require('../../utils/errorContext.js');
        // Poll timing. Ads reports take ~40min–4h, so the default waits ~1h before the FIRST
        // check (95% are done by then), then re-checks every ~15min. Each phase can override
        // via pollConfig (SP-API passes its own). All env-overridable.
        const INITIAL_DELAY_MS = pollConfig?.initialDelayMs ?? parseInt(process.env.ADS_INITIAL_POLL_DELAY_MS || '3600000', 10); // 1 hour
        const POLL_DELAY_MS = pollConfig?.pollDelayMs ?? parseInt(process.env.ADS_POLL_DELAY_MS || '900000', 10);               // 15 min
        const MAX_POLL = pollConfig?.maxPollAttempts ?? parseInt(process.env.ADS_MAX_POLL_ATTEMPTS || '16', 10);                // 16 × 15min ≈ 4h of checks

        // Defaults produce ADS context (ads token + profileId). SP-API phases pass their own
        // tokenGuard + buildArgsFrom (SP access token + baseuri + marketplaceIds).
        const guard = tokenGuard || ((ctx) => (!ctx.AdsAccessToken || !ctx.ProfileId) ? 'Ads token/profile unavailable' : null);
        const makeArgs = buildArgsFrom || ((ctx) => ({ userId, country: Country, region: Region, accessToken: ctx.AdsAccessToken, profileId: ctx.ProfileId, marketplaceId: '', ...(dateRange || {}) }));
        // Poll state is per PHASE, but phaseData is merged cumulatively down the chain
        // (scheduledPhases.createNextPhaseJobData). Without this reset on every exit, sched_ads'
        // `adsAsyncStarted: true` reached sched_batch_4, which then believed its first tick had
        // already run and skipped inlineOnFirstTick — negativeKeywords / keywordRecommendations
        // were never fetched on the async path (1 of 7 async accounts had any in 5 days).
        // `adsRunDate` is the frozen per-phase run date (see below).
        const POLL_STATE_ENDED = { adsAsyncStarted: false, adsPollAttempt: 0, adsInlineResults: null, adsRunDate: null };

        logger.info(`[AsyncPhase:${group}] Starting (stage=${phaseData.adsAsyncStarted ? 'POLL' : 'SUBMIT'}) for user ${userId}, ${Country}-${Region}`);
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const guardErr = guard(ctx);
            if (guardErr) {
                logger.warn(`[AsyncPhase:${group}] ${guardErr} — skipping`, { userId, Country, Region });
                // Record a result per service, exactly as the inline path does for a missing token.
                // Returning none used to read as "no ads service ran" in _canMarkDailyComplete, so
                // a FAILED token exchange stamped the day complete with no ads data and no retry.
                const notConnected = integration === 'SP-API' ? !ctx.RefreshToken : !ctx.AdsRefreshToken;
                const guardResults = {};
                for (const svc of services) {
                    if (svc && svc.serviceName) {
                        guardResults[svc.serviceName] = this._missingTokenResult(
                            userId, guardErr, notConnected,
                            integration === 'SP-API' ? 'sp_not_connected' : 'ads_not_connected'
                        );
                    }
                }
                return { success: false, error: guardErr, dataForNextPhase: { ...POLL_STATE_ENDED, apiResults: { ...(phaseData.apiResults || {}), ...guardResults } } };
            }

            const buildArgs = makeArgs(ctx);
            const specs = services.flatMap(s => s.buildSpecs(buildArgs));
            // Engine rows are scoped by runDate, so it MUST identify the day: a missing one is stored
            // as null, every later day then matches the first day's terminal rows, and nothing is
            // ever resubmitted. That is how sched_batch_1_2 (SP-API specs carry no dates) refreshed
            // only when the rows' 30-day TTL expired. Callers whose specs have no endDate pass one.
            // Frozen for the life of the phase: a poll tick after midnight would otherwise compute
            // a new date, find no rows for it, and resubmit every report.
            const runDate = (phaseData.adsAsyncStarted && phaseData.adsRunDate)
                || runDateOverride
                || (dateRange && dateRange.endDate)
                || specs.find(sp => sp.params && sp.params.endDate)?.params.endDate;
            if (!runDate) {
                throw new Error(`[AsyncPhase:${group}] no runDate — refusing to submit (engine rows would be shared across days)`);
            }

            // Non-polling sibling services (e.g. BATCH_4 negative/recommendations) run once
            // on the first tick — they don't hold the worker meaningfully (no report poll).
            let inlineResults = phaseData.adsInlineResults || {};
            if (!phaseData.adsAsyncStarted && typeof inlineOnFirstTick === 'function') {
                inlineResults = await inlineOnFirstTick(ctx);
            }

            const engineRes = await runAsyncAdsReports({
                userId, country: Country, region: Region, runDate, group, specs,
                initialDelayMs: INITIAL_DELAY_MS, pollDelayMs: POLL_DELAY_MS, maxPollAttempts: MAX_POLL,
                pollAttempt: phaseData.adsPollAttempt || 0,
            });

            if (!engineRes.done) {
                return {
                    success: true,
                    reschedule: engineRes.reschedule,
                    dataForNextPhase: {
                        adsAsyncStarted: true,
                        adsPollAttempt: engineRes.reschedule.pollAttempt,
                        adsInlineResults: inlineResults,
                        adsRunDate: runDate,
                        apiResults: { ...(phaseData.apiResults || {}), ...inlineResults },
                    },
                };
            }

            // ---- All reports terminal: per-service combine+save + success flags. -------
            // `result: 0` — adapters persist their own output inside finalize and this loop only
            // needs status/note/authRevoked. Historical rows still carry a legacy `result` blob
            // (up to 15MB) until the model TTL clears them; pulling those into the worker heap
            // here bought nothing. See ROW_PROJECTION in asyncReportEngine.js.
            const allRows = await AsyncReportRequest.find({
                userId: String(userId), country: Country, region: Region, runDate, group
            }, { result: 0 }).lean();
            const apiResults = { ...(phaseData.apiResults || {}), ...inlineResults };
            for (const svc of services) {
                const rows = allRows.filter(r => r.service === svc.serviceName);

                // Parity with the inline path: a report that returned NO_DATA is NOT a failure —
                // an account with no campaigns of that type legitimately has nothing. Only every
                // report erroring counts as the reports being unusable.
                const reportsUsable = rows.length > 0 && rows.some(r => r.status === 'DONE' || r.status === 'NO_DATA');

                // A revoked grant needs its own message. A generic "all reports failed" sends
                // an operator hunting an Amazon outage; only this names the one thing that fixes it.
                // Ports the inline guard at GetPPCMetrics.js:1043-1057.
                //
                // `integration` is NOT cosmetic. This runner is shared: sched_batch_1_2 drives
                // SP-API report services (stranded inventory, inbound non-compliance, restock,
                // V1/V2 performance) through it, while sched_ads / sched_ads_catchup /
                // sched_batch_4 drive Amazon Ads. Hard-coding "Ads" here told operators to
                // re-authorize the WRONG integration — production logs carry 445
                // `strandedInventoryData: all ads reports failed` and 405 the same on
                // `inboundNonComplianceData`, neither of which is an ads service.
                const allRevoked = rows.length > 0 && rows.every(r => r.authRevoked === true);
                if (allRevoked) {
                    logger.error(
                        `[AsyncReports:${group}] ${integration} permission REVOKED for user ${userId} ` +
                        `(${Country}-${Region}) — all ${rows.length} ${svc.serviceName} report(s) came back 401. ` +
                        `The seller must RE-AUTHORIZE ${integration}; no retry will fix this. ` +
                        `Sample note: ${rows.find(r => r.note)?.note || '(none)'}`
                    );
                }

                let saveError = null;
                if (reportsUsable) {
                    try {
                        await svc.saveFromRows(userId, Country, Region, ctx.ProfileId, rows);
                    } catch (saveErr) {
                        saveError = describeError(saveErr);
                        // Pass the Error as an ARGUMENT so Logger renders its stack. Logging only
                        // `${err.message}` is exactly what cost three rounds of diagnosis on the
                        // finance side; do not "simplify" this back to interpolation.
                        logger.error(
                            `[AsyncReports:${group}] saveFromRows(${svc.serviceName}) failed for user ${userId} ` +
                            `(${Country}-${Region} runDate ${runDate}) — reports were fetched but NOT persisted`,
                            saveErr
                        );
                    }
                } else {
                    // Don't hand a save function nothing but failures. Harmless for today's two real
                    // savers (they no-op on empty), but one refactor away from writing an all-zero doc
                    // over good data.
                    logger.warn(`[AsyncReports:${group}] ${svc.serviceName}: all ${rows.length} report(s) FAILED — skipping save`);
                }

                const ok = reportsUsable && !saveError;
                apiResults[svc.serviceName] = {
                    success: ok,
                    error: ok
                        ? null
                        : (saveError ? `save failed: ${saveError}`
                            : (allRevoked ? `${integration} permission revoked — seller must re-authorize`
                                : `all ${integration} reports failed`)),
                    // Set ONLY when reports arrived and persisting them threw: we HAD the data and
                    // lost it. Read by _canMarkDailyComplete to block stamping the day — no later run
                    // will fill that hole, because these engine rows are terminal and tomorrow's run
                    // covers tomorrow's window. Deliberately absent when every report failed: nothing
                    // was measured, so nothing was lost, and success:false already carries that.
                    ...(saveError ? { dataLoss: true } : {}),
                };
            }

            await this._logApiResultsToSession(phaseData.sessionId, apiResults, userId, Region, Country, phaseData.phase || 'scheduled');
            if (sliceKeys.length) {
                await this._writePhaseSlices(group, sliceKeys, { userId, country: Country, region: Region, apiData: apiResults });
            }

            // SP-API phases (sched_batch_1_2) are judged by their own services. _adsOutcomeOk needs
            // an ads key, which an SP-API phase never produces, so it reported every such run as
            // "PPC metrics failed: unknown error".
            if (integration === 'SP-API') {
                const ownOk = services.some(svc => apiResults[svc.serviceName]?.success === true);
                return {
                    success: ownOk,
                    error: ownOk ? null : 'No SP-API reports returned data',
                    dataForNextPhase: { ...POLL_STATE_ENDED, apiResults },
                };
            }
            const anySucceeded = Object.values(apiResults).some(r => r && r.success === true);
            const outcomeOk = this._adsOutcomeOk(apiResults);
            return {
                success: outcomeOk || Object.keys(apiResults).length === 0,
                error: outcomeOk ? null
                    : (anySucceeded ? `PPC metrics failed: ${apiResults.ppcMetricsAggregated?.error || 'unknown error'}`
                        : 'No ads services returned data'),
                dataForNextPhase: { ...POLL_STATE_ENDED, apiResults },
            };
        } catch (error) {
            logger.error(`[AsyncReports:${group}] Failed for user ${userId}:`, error);
            // Carry the failure FORWARD for the same reason as the inline ads phase: finalize
            // decides whether to stamp lastDailyUpdate by checking whether any ads key is present
            // in apiResults. Returning without dataForNextPhase leaves them absent, which finalize
            // reads as "no ads service ran" — benign — and it stamps the day complete, skipping the
            // account until tomorrow with no ads data. Keys come from `services` so each caller of
            // this shared runner (sched_ads, sched_ads_catchup, batch_4) reports only its own.
            const failedResults = {};
            for (const svc of (services || [])) {
                if (svc && svc.serviceName) {
                    failedResults[svc.serviceName] = { success: false, error: `Ads phase failed: ${error.message}` };
                }
            }
            return {
                success: false,
                error: error.message,
                statusCode: 500,
                dataForNextPhase: { ...POLL_STATE_ENDED, apiResults: { ...(phaseData.apiResults || {}), ...failedResults } }
            };
        }
    }

    /**
     * Non-blocking finance sync — the Sales Report half of `syncFinanceData` driven by the async
     * engine instead of an inline poll loop.
     *
     * Why this is not `_runAsyncAdsPhase`: that runner submits every spec at once and finishes in
     * one terminal pass. Finance cannot. The cursor is `max(FinanceSyncLog.date where
     * status:'success' and provisional !== true)`, and the ONLY thing that moves it is a chunk
     * succeeding. Submit chunks 1–5 together and let 5 finish before 2 fails, and the cursor jumps
     * over chunk 2's days — they are never re-requested and sit at $0 permanently. Submitting many
     * reports at once is also precisely the queue-jamming this change exists to stop.
     *
     * So: ONE chunk in flight, oldest-first, and the walk STOPS at the first failure.
     *
     * State carried across reschedules in phaseData:
     *   financeAsyncStarted  — false on the first tick (plan + submit), true on every re-check
     *   financeWindow        — the FROZEN window; see planFinanceSync for why it is never recomputed
     *   financeChunks        — the FROZEN chunk list
     *   financeChunkIndex    — which chunk is in flight
     *   financeTick          — monotonic re-entry counter; see the comment at its declaration
     *   financeEmptyRetries  — { paramsKey: count } — at most ONE re-submit per chunk
     *   financeAggregate     — running step1 totals, reported on the final tick
     */
    static async _runAsyncFinancePhase({
        userId, Region, Country, phaseData,
        group = 'sched_finance',
        forceDates = null, backfillDays = 30, maxIncrementalDays = null, resyncDays = 0,
        pollConfig = null, sliceKeys = [],
    }) {
        const { runAsyncAdsReports } = require('../AmazonAds/asyncReportEngine.js');
        const AsyncReportRequest = require('../../models/amazon-ads/AsyncReportRequestModel.js');
        const {
            createTokenManager, financeSalesReportAsync, planFinanceSync, runFinanceSyncTail,
            recordSyncFailure, classifySyncFailure, classifyChunkSkip, PROVISIONAL_SETTLE_DAYS,
        } = require('../Sp_API/FinanceService.js');
        const FinanceSyncLog = require('../../models/finance/FinanceSyncLogModel.js');
        const mongoose = require('mongoose');

        // Deliberately SHORTER intervals than the other two async families, same ~4h ceiling:
        //
        //   ads (sched_ads)          1h    initial / 15min / 16  = ~4h  (reports really take 40min-4h)
        //   SP-API (sched_batch_1_2) 15min  initial / 15min / 16  = ~4h
        //   finance (here)           90s    initial /  5min / 48  = ~4h
        //
        // Finance is an SP-API report, so 15/15/16 would be the house style. It deviates because
        // finance walks its chunks SEQUENTIALLY — chunk N+1 is not submitted until chunk N lands —
        // so the initial delay is paid once PER CHUNK. At 15min a 10-chunk backfill has a 150-min
        // floor before Amazon has done any work; at 5min it is 50. batch_1_2 submits its reports
        // once per run and has no equivalent cost, which is why it can afford the longer wait.
        //
        // The 4h ceiling is the part that matters for the bug this exists to fix (Amazon parking a
        // report IN_QUEUE for hours), and it matches both siblings.
        //
        // The FIRST check is deliberately much shorter than the repeat interval, which is the
        // opposite of the ads path. Most finance reports are ready in 1-2 min, and because chunks
        // are walked sequentially the initial delay is paid ONCE PER CHUNK — at 5min a 10-chunk
        // backfill idles 50min before Amazon has done anything, at 90s it idles 15. The repeat
        // interval stays long because by then the report is genuinely slow and polling is waste.
        const INITIAL_DELAY_MS = pollConfig?.initialDelayMs ?? parseInt(process.env.FINANCE_INITIAL_POLL_DELAY_MS || '90000', 10);
        const POLL_DELAY_MS = pollConfig?.pollDelayMs ?? parseInt(process.env.FINANCE_POLL_DELAY_MS || '300000', 10);
        const MAX_POLL = pollConfig?.maxPollAttempts ?? parseInt(process.env.FINANCE_MAX_POLL_ATTEMPTS || '48', 10);
        // Delay between finishing chunk N and submitting chunk N+1 — short, it is just a worker
        // hand-off, not a wait on Amazon.
        const CHUNK_HANDOFF_MS = parseInt(process.env.FINANCE_CHUNK_HANDOFF_MS || '5000', 10);
        // A 60-day backlog must not be walked by a single phase invocation holding a pipeline open.
        // The cursor advances per chunk, so whatever is left resumes on the next daily run.
        const MAX_CHUNKS_PER_RUN = parseInt(process.env.FINANCE_MAX_CHUNKS_PER_RUN || '10', 10);

        const stage = phaseData.financeAsyncStarted ? 'POLL' : 'SUBMIT';
        logger.info(`[AsyncFinance:${group}] Starting (stage=${stage}) for user ${userId}, ${Country}-${Region}`);

        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            if (!ctx.AccessToken || !ctx.RefreshToken) {
                logger.warn(`[AsyncFinance:${group}] SP-API tokens unavailable — skipping`, { userId, Country, Region });
                // Record financeSync exactly as the inline path does. With no key at all, finalize
                // read finance as not OK forever, so an Ads-only account was never stamped complete.
                const financeSync = this._missingTokenResult(userId, 'SP-API token not available', !ctx.RefreshToken, 'sp_not_connected');
                return { success: false, error: 'SP-API tokens unavailable', dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), financeSync } } };
            }

            // The refresh token's own credential set (old or new): a token only works with the credentials that made it.
            const { clientId, clientSecret } = await require('../Sp_API/credentialSets.js').credentialsForToken(userId, ctx.RefreshToken);
            const tokenManager = createTokenManager({
                accessToken: ctx.AccessToken, refreshToken: ctx.RefreshToken, clientId, clientSecret,
            });

            // ── Plan ONCE, then freeze. Recomputing on a poll tick is the infinite-reschedule bug. ──
            let window = phaseData.financeWindow || null;
            let chunks = phaseData.financeChunks || null;
            let latestSyncDate = phaseData.financeLatestSyncDate || null;
            if (!phaseData.financeAsyncStarted || !window || !chunks) {
                const plan = await planFinanceSync({
                    userId, country: Country, regionModel: Region,
                    backfillDays, forceDates, maxIncrementalDays, resyncDays,
                });
                window = plan.window;
                chunks = plan.chunks;
                latestSyncDate = plan.latestSyncDate;
                logger.info(`[AsyncFinance:${group}] ${window.note} → ${chunks.length} chunk(s)`);
            }

            // In 'up_to_date' mode the window has no start/end — the inline path scopes the
            // relationship sync to the cursor day instead, so match that.
            const plannedLatest = window.endDate || latestSyncDate;

            const finishRun = async (extra = {}) => {
                // Tail runs ONCE, on the last tick: Step 2 needs every chunk's pending orders in
                // place, and re-walking them per chunk would be pure waste.
                const tailStart = window.startDate || plannedLatest;
                const tailEnd = window.endDate || plannedLatest;
                let step2 = null;
                try {
                    step2 = await runFinanceSyncTail({
                        userId, country: Country, regionModel: Region,
                        startDate: tailStart, endDate: tailEnd,
                        refreshToken: ctx.RefreshToken, clientId, clientSecret, tokenManager,
                    });
                } catch (tailErr) {
                    // The tail refines data that is already written; failing it must not un-succeed
                    // chunks that landed.
                    logger.error(`[AsyncFinance:${group}] tail failed for user ${userId}: ${tailErr.message}`);
                }
                return { step2, ...extra };
            };

            // Nothing to fetch — still run the tail, exactly as syncFinanceData's up_to_date branch does.
            if (window.mode === 'up_to_date' || chunks.length === 0) {
                const { step2 } = await finishRun();
                const apiResults = { ...(phaseData.apiResults || {}), financeSync: { success: true, error: null } };
                await this._writeFinanceSlice({ userId, Country, Region, group, sliceKeys, summary: { status: 'up_to_date', startDate: null, endDate: null }, apiResults, phaseData });
                logger.info(`[AsyncFinance:${group}] up_to_date for user ${userId}; backfill resolved=${step2?.resolved ?? 0}`);
                return { success: true, error: null, dataForNextPhase: { apiResults } };
            }

            // ── One MONOTONIC tick counter for the whole phase chain. ──
            // The worker builds the re-enqueue jobId as `…-poll${reschedule.pollAttempt || 1}`, and
            // BullMQ silently DROPS an add whose jobId already exists. Resetting this to 0 per chunk
            // (the natural thing to do, since each chunk polls from scratch) makes the chunk N→N+1
            // hand-off collide with chunk N+1's first poll — the enqueue vanishes and the finance
            // chain stalls forever with no error. It must only ever increase.
            // The engine's own poll cap is `pollAttempts` on the per-chunk row, so it is unaffected
            // by this counter never resetting.
            const tick = (phaseData.financeTick || 0) + 1;
            const chunkIndex = phaseData.financeChunkIndex || 0;
            const chunk = chunks[chunkIndex];
            const paramsKey = `${chunk.startDate}_${chunk.endDate}`;
            const runDate = chunk.endDate;   // per-chunk row scope → chunk N+1 starts with zero rows

            const specs = financeSalesReportAsync.buildSpecs({
                userId, country: Country, regionModel: Region, tokenManager, chunk,
            });

            // First time THIS run reaches this chunk: clear ANY row already stored under the same
            // key, whatever its status, so the engine submits a fresh report — exactly what the
            // inline path does on every run. The key (group + runDate=chunk.endDate + paramsKey) is
            // a DATA range, not a run, so earlier runs leave rows that collide with this one:
            //
            //   • DONE — the engine treats an existing terminal row as already finished and neither
            //     submits nor writes anything. Re-checks of old days were therefore silent no-ops.
            //     Chunks are cut on a 3-day grid from the window start, and the window moves one day
            //     a day, so the same keys recur: on account 6a57b823571ceb9266953c30 the 30-day deep
            //     re-sync fetched only its newest chunk every day for weeks, every older chunk
            //     matching a DONE row from the daily catch-up. 17 Oct–2 Nov stayed as first written
            //     and read 1.4–3.4% above Data Kiosk (cancellations never picked up). The daily
            //     14-day re-check (resyncDays) has the same exposure.
            //   • FAILED — reused as-is, it made no new Amazon attempt yet still added a failure to
            //     the date's retry count on every hourly retry, burning the cap ~4x faster.
            //
            // Later ticks of the same chunk in this run skip this (financeStartedChunks), so the
            // run's own report is never thrown away mid-poll.
            const startedChunks = phaseData.financeStartedChunks || [];
            if (!startedChunks.includes(paramsKey)) {
                await AsyncReportRequest.deleteMany({
                    userId: String(userId), country: Country, region: Region, runDate, group, phase: 'finance', paramsKey,
                });
            }

            const engineRes = await runAsyncAdsReports({
                userId, country: Country, region: Region, runDate, group, specs,
                phase: 'finance',
                initialDelayMs: INITIAL_DELAY_MS, pollDelayMs: POLL_DELAY_MS, maxPollAttempts: MAX_POLL,
                pollAttempt: tick,
            });

            const carry = {
                financeAsyncStarted: true,
                financeTick: tick,
                financeWindow: window,
                financeChunks: chunks,
                financeLatestSyncDate: latestSyncDate,
                financeChunkIndex: chunkIndex,
                financeStartedChunks: startedChunks.includes(paramsKey) ? startedChunks : [...startedChunks, paramsKey],
                financeEmptyRetries: phaseData.financeEmptyRetries || {},
                financeAggregate: phaseData.financeAggregate || { salesOrders: 0, skuDocs: 0, overheadDocs: 0, pendingOrders: 0 },
                // Chunks abandoned mid-walk. Threaded through every reschedule (including the NO_DATA
                // re-submit) so the terminal tick can report them — a silent skip would recreate the
                // original invisible-failure bug in a new form.
                financeSkippedChunks: phaseData.financeSkippedChunks || [],
                apiResults: { ...(phaseData.apiResults || {}) },
            };

            // ── Still generating: release the worker, re-check later. This is the whole point. ──
            if (!engineRes.done) {
                return {
                    success: true,
                    reschedule: { ...engineRes.reschedule, pollAttempt: tick },
                    dataForNextPhase: { ...carry },
                };
            }

            const rows = await AsyncReportRequest.find({
                userId: String(userId), country: Country, region: Region, runDate, group, phase: 'finance', paramsKey,
            }).lean();
            const row = rows[0] || null;

            // ── FAILED: skip past a dead chunk, otherwise stop the walk here. ──
            // Stopping is the DEFAULT and it is deliberate: the cursor is max(FinanceSyncLog.date),
            // so letting the walk jump a chunk we still intend to retry would strand those days at
            // $0 forever. But that reasoning only holds for a window still under retry. A chunk
            // whose dates have all burned FINANCE_MAX_DATE_RETRIES is already abandoned — the
            // sweeper excludes it and computeNextRetryAfter returns null for it — and stopping there
            // starved every LATER chunk in the same job. In production that meant a 30-day deep
            // re-sync never got past chunk 6 of 10 for days, so 2026-07-23→08-03 were never
            // attempted at all. `classifyChunkSkip` fails closed, so anything it cannot read stops.
            if (!row || row.status === 'FAILED') {
                const note = row ? (row.note || 'report failed') : 'no engine row for chunk';
                const err = new Error(note);
                const errorKind = classifySyncFailure(err);
                logger.error(`[AsyncFinance:${group}] chunk ${chunkIndex + 1}/${chunks.length} (${paramsKey}) FAILED for user ${userId}: ${note}`);
                try {
                    await recordSyncFailure({
                        FinanceSyncLogModel: FinanceSyncLog,
                        userObjectId: new mongoose.Types.ObjectId(String(userId)),
                        country: Country, region: Region,
                        from: chunk.startDate, to: chunk.endDate,
                        err, errorKind,
                    });
                } catch (logErr) {
                    logger.error(`[AsyncFinance:${group}] recordSyncFailure failed: ${logErr.message}`);
                }

                // Classified AFTER recordSyncFailure so the attempt just made is counted — otherwise
                // the final failure that tips a date over the cap would never be seen as capped.
                // `!row` never skips: no report was even tracked, which is an engine-level anomaly
                // rather than an exhausted window, and skipping it would hide that.
                //
                // Belt-and-braces around the classifier itself. It already fails closed internally,
                // but this whole block IS the failure path — and the lesson from recordSyncFailure
                // (whose own E11000 made every failure invisible for a day) is that a failure handler
                // which can itself throw takes the real error down with it. Here that would mean
                // losing dataForNextPhase AND skipping finishRun(), so the Step 2 tail would never
                // run and chunks that DID land would keep estimated fees. Degrade to "stop" instead.
                let skipReason = null;
                if (row) {
                    try {
                        skipReason = typeof classifyChunkSkip === 'function'
                            ? await classifyChunkSkip({
                                userObjectId: new mongoose.Types.ObjectId(String(userId)),
                                country: Country, region: Region,
                                from: chunk.startDate, to: chunk.endDate,
                            })
                            : null;
                    } catch (skipErr) {
                        logger.warn(`[AsyncFinance:${group}] chunk-skip check failed (${skipErr.message}); stopping the walk, which is the safe default.`);
                        skipReason = null;
                    }
                }

                if (skipReason) {
                    const nextIndex = chunkIndex + 1;
                    const skipped = [
                        ...(phaseData.financeSkippedChunks || []),
                        { paramsKey, reason: skipReason, note: String(note).slice(0, 200) },
                    ];
                    // Consequence spelled out per reason — they are very different. `capped` means we
                    // have permanently given up on real money; `already_success` means we skipped a
                    // redundant re-fetch and lost nothing.
                    const consequence = skipReason === 'capped'
                        ? `Dates ${chunk.startDate}→${chunk.endDate} are GIVEN UP ON and keep their estimated/absent fees ` +
                          `— see diagnoseDailySchedule section 8, and reset consecutiveFailures once the cause is fixed.`
                        : `Dates ${chunk.startDate}→${chunk.endDate} already hold successful data, so nothing is lost.`;
                    logger.warn(
                        `[AsyncFinance:${group}] chunk ${chunkIndex + 1}/${chunks.length} (${paramsKey}) FAILED and is ` +
                        `${skipReason} — SKIPPING to chunk ${nextIndex + 1}/${chunks.length} so later chunks are not ` +
                        `starved. ${consequence} Cause: ${note}`
                    );
                    if (nextIndex < chunks.length && nextIndex < MAX_CHUNKS_PER_RUN) {
                        // Reuse the MONOTONIC tick — a burnt pollAttempt makes BullMQ silently drop
                        // the enqueue and the chain stalls with no error. Do NOT run finishRun() here;
                        // the tail belongs to the terminal tick only.
                        return {
                            success: true,
                            reschedule: { delayMs: CHUNK_HANDOFF_MS, pollAttempt: tick },
                            dataForNextPhase: {
                                ...carry,
                                financeChunkIndex: nextIndex,
                                financeSkippedChunks: skipped,
                                financeEmptyRetries: phaseData.financeEmptyRetries || {},
                            },
                        };
                    }
                    // The skipped chunk was the last one (or hit the per-run cap): fall through to
                    // the terminal path so the tail still runs exactly once.
                    const { step2: tailStep2 } = await finishRun();
                    const apiResults = { ...(phaseData.apiResults || {}), financeSync: { success: true, error: null } };
                    await this._writeFinanceSlice({
                        userId, Country, Region, group, sliceKeys,
                        summary: {
                            status: 'completed_with_skips',
                            startDate: window.startDate, endDate: window.endDate,
                            skippedChunks: skipped,
                        },
                        apiResults, phaseData,
                    });
                    logger.warn(
                        `[AsyncFinance:${group}] finished with ${skipped.length} skipped chunk(s) ` +
                        `(${skipped.map((s) => s.paramsKey).join(', ')}); backfill resolved=${tailStep2?.resolved ?? 0}`
                    );
                    return { success: true, dataForNextPhase: { apiResults } };
                }

                const { step2 } = await finishRun();
                const apiResults = { ...(phaseData.apiResults || {}), financeSync: { success: false, error: note } };
                await this._writeFinanceSlice({ userId, Country, Region, group, sliceKeys, summary: { status: 'failed', startDate: window.startDate, endDate: window.endDate, skippedChunks: phaseData.financeSkippedChunks || [] }, apiResults, phaseData });
                logger.warn(`[AsyncFinance:${group}] stopped at chunk ${chunkIndex + 1}/${chunks.length} (still retryable — attempts below the cap${row ? '' : ', or no engine row'}); ${chunkIndex} chunk(s) completed, backfill resolved=${step2?.resolved ?? 0}`);
                return { success: false, error: note, dataForNextPhase: { apiResults } };
            }

            // ── Empty report: allow exactly ONE re-submit, and only for a chunk recent enough
            //    that "no data" is more likely a slow report than a genuinely empty window.
            //    Old windows legitimately come back empty; re-requesting them forever is what
            //    congests the seller's report queue.
            const emptyRetries = { ...(phaseData.financeEmptyRetries || {}) };
            if (row.status === 'NO_DATA' && (emptyRetries[paramsKey] || 0) < 1) {
                // Marketplace-local: the chunk dates being aged against are marketplace-local day
                // keys, so "today" has to be too or the age is off by a day for distant markets.
                const todayPac = marketplaceTodayStr(Country);
                const ageDays = Math.round((new Date(`${todayPac}T00:00:00.000Z`) - new Date(`${chunk.startDate}T00:00:00.000Z`)) / 86400000);
                if (ageDays <= PROVISIONAL_SETTLE_DAYS) {
                    emptyRetries[paramsKey] = (emptyRetries[paramsKey] || 0) + 1;
                    // Deleting the row makes the engine see zero rows next tick and SUBMIT afresh.
                    await AsyncReportRequest.deleteOne({ _id: row._id });
                    logger.info(`[AsyncFinance:${group}] chunk ${paramsKey} returned no data (age ${ageDays}d) — re-submitting once`);
                    return {
                        success: true,
                        reschedule: { delayMs: CHUNK_HANDOFF_MS, pollAttempt: tick },
                        dataForNextPhase: { ...carry, financeEmptyRetries: emptyRetries },
                    };
                }
            }

            // ── Chunk done. Accumulate and advance. ──
            const res = row.result || {};
            const aggregate = {
                salesOrders: (carry.financeAggregate.salesOrders || 0) + (res.salesOrders || 0),
                skuDocs: (carry.financeAggregate.skuDocs || 0) + (res.skuDocs || 0),
                overheadDocs: (carry.financeAggregate.overheadDocs || 0) + (res.overheadDocs || 0),
                pendingOrders: (carry.financeAggregate.pendingOrders || 0) + (res.pendingOrders || 0),
            };
            const nextIndex = chunkIndex + 1;
            logger.info(`[AsyncFinance:${group}] chunk ${chunkIndex + 1}/${chunks.length} (${paramsKey}) ${row.status}; skuDocs=${res.skuDocs ?? 0}`);

            if (nextIndex < chunks.length && nextIndex < MAX_CHUNKS_PER_RUN) {
                return {
                    success: true,
                    reschedule: { delayMs: CHUNK_HANDOFF_MS, pollAttempt: tick },
                    dataForNextPhase: { ...carry, financeChunkIndex: nextIndex, financeEmptyRetries: emptyRetries, financeAggregate: aggregate },
                };
            }

            // ── Last chunk (or the per-run cap): tail, slice, done. ──
            if (nextIndex < chunks.length) {
                logger.warn(`[AsyncFinance:${group}] hit FINANCE_MAX_CHUNKS_PER_RUN=${MAX_CHUNKS_PER_RUN} after ${nextIndex}/${chunks.length} chunks; the remaining ${chunks.length - nextIndex} resume next run (cursor has advanced).`);
            }
            const { step2 } = await finishRun();
            const skippedChunks = carry.financeSkippedChunks || [];
            const summary = {
                // A run that abandoned a window is NOT plainly 'completed' — the dashboard slice is
                // the only place this surfaces to a reader, so the distinction has to live in it.
                status: skippedChunks.length ? 'completed_with_skips' : 'completed',
                startDate: window.startDate,
                endDate: chunks[nextIndex - 1].endDate,
                skippedChunks,
            };
            const apiResults = { ...(phaseData.apiResults || {}), financeSync: { success: true, error: null } };
            await this._writeFinanceSlice({ userId, Country, Region, group, sliceKeys, summary, apiResults, phaseData });
            logger.info(`[AsyncFinance:${group}] Completed for user ${userId}`, {
                chunksCompleted: nextIndex, chunksTotal: chunks.length,
                chunksSkipped: skippedChunks.length,
                skuDocs: aggregate.skuDocs, resolved: step2?.resolved ?? 0,
            });
            return { success: true, error: null, dataForNextPhase: { apiResults } };
        } catch (error) {
            logger.error(`[AsyncFinance:${group}] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Finance slice write, matching what the inline finance phase produces so the dashboard sees
     * the same shape from either path. Non-fatal: a slice failure must not fail a sync whose data
     * is already persisted.
     */
    static async _writeFinanceSlice({ userId, Country, Region, group, sliceKeys, summary, apiResults, phaseData }) {
        try {
            await this._logApiResultsToSession(phaseData.sessionId, apiResults, userId, Region, Country, phaseData.phase || 'scheduled');
            if (sliceKeys && sliceKeys.length) {
                await this._writePhaseSlices(group, sliceKeys, { userId, country: Country, region: Region, apiData: apiResults });
            }
            if (summary && summary.status !== 'failed') {
                await dashboardSliceService.writeSlice({
                    userId, country: Country, region: Region,
                    sliceKey: SLICE_KEYS.FINANCE,
                    producedByPhase: group,
                    data: {
                        services: { financeSync: { success: true, error: null } },
                        counts: { ran: 1, succeeded: 1, failed: 0 },
                        errors: [],
                        sync: summary,
                        producedAt: new Date().toISOString(),
                    },
                });
            }
        } catch (err) {
            logger.error(`[AsyncFinance:${group}] slice write failed for user ${userId}: ${err.message}`);
        }
    }

    /**
     * Phase: ADS_CATCHUP (one-shot, NOT chained)
     *
     * Enqueued by `freshnessSweeper` for accounts with missing past PPC days.
     * Fetches all four PPC report services for a single `catchupDate` and writes
     * to the same `PPCMetrics` / `SponsoredAds` / `adsKeywordsPerformance`
     * collections that the daily `sched_ads` phase writes to.
     *
     * Why it's a separate phase (instead of overloading sched_ads):
     *  - `sched_ads` is part of PHASE_ORDER and chains to BATCH_4 → CALC → FINALIZE.
     *    A catch-up should NOT trigger calc/finalize for an old day.
     *  - This phase is absent from PHASE_ORDER, so `getNextPhase` returns null
     *    and the worker stops after running it.
     *
     * Internal logic guarantee:
     *  - Calls the existing 4 ads service functions with the catchupDate as
     *    both startDate and endDate. Those functions handle their own report
     *    creation, polling, parsing, and per-date upsert writes. NO ads code
     *    is modified by this phase.
     *
     * Expected phaseData shape (one of):
     *   { catchupDate: 'YYYY-MM-DD' }                     — a single missing day (the sweeper)
     *   { catchupRange: { startDate, endDate } }          — up to 31 days (the weekly deep pass)
     * plus optionally `onlyServices: ['ppcMetricsAggregated', …]` to run just those services (the
     * deep pass runs only PPCMetrics — see freshnessSweeper's ADS WEEKLY DEEP RE-SYNC note).
     */
    static async executeAdsCatchupPhase(userId, Region, Country, phaseData = {}) {
        const range = this._adsCatchupRange(phaseData);
        const catchupDate = range && range.startDate === range.endDate ? range.startDate : (range ? `${range.startDate}…${range.endDate}` : phaseData?.catchupDate);
        logger.info(`[ScheduledIntegration:AdsCatchupPhase] Starting for user ${userId}, ${Country}-${Region}, date=${catchupDate}`);

        if (!range) {
            const err = `Invalid catch-up window: catchupDate=${phaseData?.catchupDate} catchupRange=${JSON.stringify(phaseData?.catchupRange)}. Expected YYYY-MM-DD, or a range of at most 31 days.`;
            logger.error(`[ScheduledIntegration:AdsCatchupPhase] ${err}`);
            return { success: false, error: err };
        }
        const { startDate: rangeStart, endDate: rangeEnd } = range;
        const only = Array.isArray(phaseData?.onlyServices) && phaseData.onlyServices.length ? new Set(phaseData.onlyServices) : null;
        const wants = (name) => !only || only.has(name);

        // Central fetch (ESF_SHARED_ADS=owner): days Bid Bison already holds are not asked again (see _adsFromBidBison).
        if (!phaseData.adsAsyncStarted && await this._adsFromBidBison(userId, Region, Country, phaseData, range)) {
            return { success: true, error: null };
        }

        // P8: non-blocking catch-up — same 4 ads services via the async engine, scoped to
        // the catch-up group + the single catchupDate. Re-runs itself via a delayed job and
        // does NOT chain (getNextPhase(sched_ads_catchup) === null). Inline path is fallback.
        if (adsAsyncEnabledFor(userId)) {
            const services = [
                require('../AmazonAds/GetPPCMetrics.js').adsAsync,
                require('../AmazonAds/GetPPCProductWise.js').adsAsync,
                require('../AmazonAds/GetWastedSpendKeywords.js').adsAsync,
                require('../AmazonAds/GetDateWiseSpendKeywords.js').adsAsync,
            ].filter((svc) => wants(svc.serviceName));
            return this._runAsyncAdsPhase({
                userId, Region, Country, phaseData, group: 'sched_ads_catchup', services,
                dateRange: { startDate: rangeStart, endDate: rangeEnd },
            });
        }

        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const { AdsAccessToken, AdsRefreshToken, ProfileId } = ctx;

            if (!AdsAccessToken || !ProfileId) {
                logger.warn(`[ScheduledIntegration:AdsCatchupPhase] No ads token/profile — skipping`, { userId, Country, Region });
                return { success: false, error: 'Ads token/profile unavailable' };
            }

            // Lazy-require the ads service modules so a syntax error in one
            // can't break unrelated phases at module-load time.
            const { getPPCMetrics } = require('../AmazonAds/GetPPCMetrics.js');
            const { getPPCSpendsBySKU } = require('../AmazonAds/GetPPCProductWise.js');
            const { getKeywordPerformanceReport } = require('../AmazonAds/GetWastedSpendKeywords.js');
            const { getPPCSpendsDateWise } = require('../AmazonAds/GetDateWiseSpendKeywords.js');

            const dateOpts = { startDate: rangeStart, endDate: rangeEnd };
            const results = {};

            // Each service is wrapped so a failure of one doesn't abort the
            // others — analogous to Promise.allSettled in fetchScheduledApiData.
            const safeRun = async (label, fn) => {
                try {
                    const value = await fn();
                    results[label] = { success: true, error: null };
                    return value;
                } catch (err) {
                    logger.warn(`[ScheduledIntegration:AdsCatchupPhase] ${label} failed for ${catchupDate}: ${err.message}`);
                    results[label] = { success: false, error: err.message };
                    return null;
                }
            };

            const inlineRuns = [
                ['ppcMetricsAggregated', () =>
                    getPPCMetrics(AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, rangeStart, rangeEnd, true)
                ],
                ['ppcSpendsBySKU', () =>
                    tokenManager.wrapAdsFunction(getPPCSpendsBySKU, userId, ctx.RefreshToken, AdsRefreshToken)(
                        AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, dateOpts
                    )
                ],
                ['adsKeywordsPerformanceData', () =>
                    tokenManager.wrapAdsFunction(getKeywordPerformanceReport, userId, ctx.RefreshToken, AdsRefreshToken)(
                        AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, dateOpts
                    )
                ],
                ['ppcSpendsDateWise', () =>
                    tokenManager.wrapAdsFunction(getPPCSpendsDateWise, userId, ctx.RefreshToken, AdsRefreshToken)(
                        AdsAccessToken, ProfileId, userId, Country, Region, AdsRefreshToken, dateOpts
                    )
                ],
            ];
            await Promise.all(inlineRuns.filter(([label]) => wants(label)).map(([label, fn]) => safeRun(label, fn)));

            const anySucceeded = Object.values(results).some(r => r?.success === true);
            const succeededCount = Object.values(results).filter(r => r?.success === true).length;

            logger.info(`[ScheduledIntegration:AdsCatchupPhase] Completed for user ${userId}, date=${catchupDate}`, {
                succeededCount,
                totalServices: Object.keys(results).length,
                anySucceeded
            });

            return {
                success: anySucceeded,
                error: anySucceeded ? null : 'All ads services failed during catch-up',
                catchupDate,
                results
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:AdsCatchupPhase] Failed for user ${userId}, date=${catchupDate}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase: FINANCE_CATCHUP (one-shot, NOT chained)
     *
     * Enqueued by the finance reconciliation sweeper for accounts with missing /
     * provisional / zero finance days. Re-fetches the requested day(s) via the
     * SAME proven path as the test route — `syncFinanceData({ forceDates })` —
     * so each day is recomputed and rewritten correctly. No new calculation.
     *
     * `phaseData.catchupDates` = array of 'YYYY-MM-DD'. We re-fetch the single
     * span [min … max]; re-fetching any already-correct days in between is
     * harmless (idempotent — the same calc reproduces the same value) and costs
     * one Sales Report call regardless of span. The sweeper bounds the span.
     *
     * Absent from PHASE_ORDER → getNextPhase returns null → never chains onward.
     */
    static async executeFinanceCatchupPhase(userId, Region, Country, phaseData = {}) {
        const dates = Array.isArray(phaseData?.catchupDates) ? phaseData.catchupDates.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) : [];
        logger.info(`[ScheduledIntegration:FinanceCatchupPhase] Starting for user ${userId}, ${Country}-${Region}, dates=${dates.length}`);

        if (dates.length === 0) {
            logger.warn('[ScheduledIntegration:FinanceCatchupPhase] No valid catchupDates provided');
            return { success: false, error: 'No valid catchupDates' };
        }

        try {
            const sorted = [...dates].sort();
            const forceStart = sorted[0];
            // ★ Anchor the END of the re-fetch window to YESTERDAY (marketplace-local), not
            //   the latest broken day. Amazon's GET_FLAT_FILE_ALL_ORDERS_DATA_BY_
            //   ORDER_DATE report only returns an OLD order-date when the request
            //   window extends toward the present — a single-old-day window (e.g.
            //   2026-05-28 → 2026-05-28) comes back EMPTY, so the catch-up could
            //   never actually restore an aged-out day. Extending the end to
            //   yesterday makes the report return the old day's data, so the
            //   catch-up RESTORES it instead of fetching nothing. (Verified: a
            //   range fetch returns the day; a single-old-day fetch returns 0.)
            //
            //   Marketplace-local rather than Pacific, so this agrees with the day keys
            //   FinanceService writes and with the catch-up dates the sweeper produced.
            const yesterdayPac = marketplaceYesterdayStr(Country);
            const latestBroken = sorted[sorted.length - 1];
            const forceEnd = latestBroken > yesterdayPac ? latestBroken : yesterdayPac;

            // P8: same non-blocking path as the daily finance phase, same per-account gate. The
            // frozen window is simply the forced range, so the catch-up chunks and walks
            // identically. A DISTINCT group keeps its engine rows from colliding with sched_finance
            // on a shared runDate.
            if (financeAsyncEnabledFor(userId)) {
                const res = await this._runAsyncFinancePhase({
                    userId, Region, Country, phaseData,
                    group: 'sched_finance_catchup',
                    forceDates: [forceStart, forceEnd],
                });
                return { ...res, forceStart, forceEnd };
            }

            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            if (!ctx.AccessToken || !ctx.RefreshToken) {
                logger.warn('[ScheduledIntegration:FinanceCatchupPhase] No SP-API tokens — skipping', { userId, Country, Region });
                return { success: false, error: 'SP-API tokens unavailable' };
            }

            const { syncFinanceData } = require('../Sp_API/FinanceService.js');
            const result = await syncFinanceData({
                userId,
                country: Country,
                regionModel: Region,
                refreshToken: ctx.RefreshToken,
                accessToken: ctx.AccessToken,
                // No clientId/clientSecret: syncFinanceData uses the refresh token's own credential set.
                forceDates: [forceStart, forceEnd],
            });

            logger.info(`[ScheduledIntegration:FinanceCatchupPhase] Completed for user ${userId}`, {
                forceStart, forceEnd,
                status: result?.status,
                salesOrders: result?.step1?.salesOrders,
                skuDocs: result?.step1?.skuDocs,
            });
            return { success: true, forceStart, forceEnd, status: result?.status || null };
        } catch (error) {
            logger.error(`[ScheduledIntegration:FinanceCatchupPhase] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * LEGACY Phase: BATCH_3_4 (combined)
     *
     * Kept ONLY to drain in-flight `sched_batch_3_4` jobs that existed at deploy time
     * (their pipelines were enqueued before the split). New pipelines never enqueue
     * this phase — `sched_batch_1_2` now chains to `sched_batch_3`.
     *
     * Filter includes `'finance'` so legacy jobs still get finance synced before
     * advancing to `sched_calc_review` (see `LEGACY_NEXT_PHASE` in scheduledPhases.js).
     *
     * Safe to delete once the queue is verified empty of `sched_batch_3_4` jobs:
     *   redis-cli -n 0 KEYS 'bullmq:user-data-processing:*sched_batch_3_4*'
     */
    static async executeScheduledBatch3And4Phase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:Batch3And4Phase][LEGACY] Starting for user ${userId}, ${Country}-${Region}`);
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: [3, 'finance', 4]
            });

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            logger.info(`[ScheduledIntegration:Batch3And4Phase][LEGACY] Completed for user ${userId}`, { servicesRun: Object.keys(phaseApiResults).length });
            return {
                success: true,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:Batch3And4Phase][LEGACY] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase: BATCH_3 (new, post-split)
     *
     * Runs shipment, brand, adGroups, MCP SalesOnly, MCP BuyBox.
     * Excludes Finance Sync (moved to its own `sched_finance` phase).
     * Typical duration: ~3-5 min. Releases the worker slot before Finance Sync polling.
     */
    static async executeScheduledBatch3Phase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:Batch3Phase] Starting for user ${userId}, ${Country}-${Region}`);
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: [3]
            });

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            // DashboardSlice write (additive, non-fatal): "mcp" slice rolls up shipment,
            // brand, adGroups, MCP SalesOnly and MCP BuyBox into one summary doc.
            await this._writePhaseSlices(
                'sched_batch_3',
                [SLICE_KEYS.MCP],
                { userId, country: Country, region: Region, apiData }
            );

            logger.info(`[ScheduledIntegration:Batch3Phase] Completed for user ${userId}`, { servicesRun: Object.keys(phaseApiResults).length });
            return {
                success: true,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:Batch3Phase] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase: FINANCE (new, post-split)
     *
     * Isolated execution of `syncFinanceData` ONLY. This phase polls Amazon for
     * 10-25 minutes (Sales Report + Finance API). Isolating it means the worker
     * slot it pins doesn't block any other batch services — batch 3 has already
     * released its slot, and batch 4 (keywords) gets its own slot from a different
     * worker via the next BullMQ job hop.
     *
     * If Finance Sync fails, the pipeline still advances to `sched_batch_4`
     * (worker.js never fails the pipeline on a single phase failure).
     */
    static async executeScheduledFinancePhase(userId, Region, Country, phaseData = {}) {
        // P8: non-blocking finance. The inline path below polls Amazon in a loop and abandons the
        // report at the cap — which for accounts whose reports sit IN_QUEUE for 30+ min means the
        // day is never fetched AND a duplicate report is queued on the next attempt. The async
        // path submits once, releases the worker, and re-checks on a delayed job.
        //
        // Gated by FINANCE_ASYNC_ENABLED (+ optional FINANCE_ASYNC_USER_IDS allowlist), NOT by
        // ADS_ASYNC_ENABLED: that one switch also flips batch_1_2, ads, batch_4 and ads_catchup for
        // every account, so it cannot be used to soak-test finance on a single account.
        // Inline remains the fallback; unset the flag to roll back.
        if (financeAsyncEnabledFor(userId)) {
            return this._runAsyncFinancePhase({
                userId, Region, Country, phaseData,
                group: 'sched_finance',
                sliceKeys: [SLICE_KEYS.FINANCE],
                // Same window as the inline path — without it resyncDays defaulted to 0 and late
                // refunds/cancellations were only picked up by the deep-resync sweep days later.
                ...FINANCE_DAILY_SYNC_OPTS,
            });
        }

        logger.info(`[ScheduledIntegration:FinancePhase] Starting for user ${userId}, ${Country}-${Region}`);
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: ['finance']
            });

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            // DashboardSlice write (additive, non-fatal). The finance slice also records
            // the synced date range so finalize can show data-freshness on the dashboard.
            const financeRaw = apiData?.financeSync || null;
            const financeSummary = (financeRaw && financeRaw.success && financeRaw.data) ? {
                status: financeRaw.data.status || null,
                startDate: financeRaw.data.startDate || null,
                endDate: financeRaw.data.endDate || null
            } : null;
            await this._writePhaseSlices(
                'sched_finance',
                [SLICE_KEYS.FINANCE],
                {
                    userId,
                    country: Country,
                    region: Region,
                    // Inject the summary so _buildSlicePayload uses it via the financeSync entry
                    apiData
                }
            );
            // Augment the finance slice with the synced date range (cheap second write).
            if (financeSummary) {
                await dashboardSliceService.writeSlice({
                    userId,
                    country: Country,
                    region: Region,
                    sliceKey: SLICE_KEYS.FINANCE,
                    producedByPhase: 'sched_finance',
                    data: {
                        services: { financeSync: { success: true, error: null } },
                        counts: { ran: 1, succeeded: 1, failed: 0 },
                        errors: [],
                        sync: financeSummary,
                        producedAt: new Date().toISOString()
                    }
                });
            }

            // Honest phase status: success iff syncFinanceData returned success.
            // Finalize uses this to decide whether to stamp lastDailyUpdate (A.3).
            const financeSucceeded = !!(apiData?.financeSync?.success);
            const financeError = financeSucceeded ? null : (apiData?.financeSync?.error || 'Finance sync did not return success');

            logger.info(`[ScheduledIntegration:FinancePhase] Completed for user ${userId}`, {
                servicesRun: Object.keys(phaseApiResults).length,
                financeSucceeded,
                syncStatus: financeSummary?.status || null
            });
            return {
                success: financeSucceeded,
                error: financeError,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:FinancePhase] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase: BATCH_4 (new, post-split)
     *
     * Runs negativeKeywords, searchKeywords, keywordRecommendations.
     * In the legacy combined batch_3_4 these waited behind Finance Sync polling
     * for 10-25 min for no reason; now they start as soon as Batch 3 finishes
     * (worker slot freed) regardless of Finance phase state.
     */
    static async executeScheduledBatch4Phase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:Batch4Phase] Starting for user ${userId}, ${Country}-${Region}`);
        // Owner mode: when Bid Bison holds every search-term day of the window, SellerQI does not fetch its own; the quick
        // services (negative keywords, keyword recommendations) still run inline. Readers take those days from Bid Bison.
        const searchTermsFromBidBison = !phaseData.adsAsyncStarted
            && await this._searchTermsFromBidBison(userId, Region, Country, this._adsResyncWindow(Country));
        // P8: when enabled, run the only worker-holding poller in this phase (searchKeywords —
        // its inline poll loop is UNCAPPED) through the async engine, so the worker is released
        // during report generation and the poll is bounded. negativeKeywords + keyword
        // recommendations are quick non-polling calls, so they run inline on the first tick.
        if (adsAsyncEnabledFor(userId) && !searchTermsFromBidBison) {
            const services = [require('../AmazonAds/GetSearchKeywords.js').adsAsync];
            const inlineOnFirstTick = async (ctx) => {
                const dow = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();
                const apiData = await this.fetchScheduledApiData({
                    ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                    productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                    dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek: dow,
                    _batchFilter: [4], _excludeFunctions: ['searchKeywords']
                });
                const out = {};
                for (const [key, value] of Object.entries(apiData)) {
                    if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                        out[key] = { success: value.success, error: value.error || null };
                    }
                }
                return out;
            };
            return this._runAsyncAdsPhase({
                userId, Region, Country, phaseData, group: 'sched_batch_4', services,
                inlineOnFirstTick, sliceKeys: [SLICE_KEYS.KEYWORDS],
                // Same window as inline searchKeywords (it used to default to 30 days).
                dateRange: this._adsResyncWindow(Country),
            });
        }
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: [4], ...(searchTermsFromBidBison ? { _excludeFunctions: ['searchKeywords'] } : {})
            });
            if (searchTermsFromBidBison) apiData.searchKeywords = { success: true, error: null, data: null, source: 'bidbison' };

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            // DashboardSlice write (additive, non-fatal): "keywords" slice (neg/search/recs).
            await this._writePhaseSlices(
                'sched_batch_4',
                [SLICE_KEYS.KEYWORDS],
                { userId, country: Country, region: Region, apiData }
            );

            logger.info(`[ScheduledIntegration:Batch4Phase] Completed for user ${userId}`, { servicesRun: Object.keys(phaseApiResults).length });
            return {
                success: true,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:Batch4Phase] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase 4: CALC_REVIEW
     * Runs original batches 5, 6, 7 (calculations, review ingestion, review sender).
     * Also processes inactive listing items.
     */
    static async executeScheduledCalcReviewPhase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:CalcReviewPhase] Starting for user ${userId}, ${Country}-${Region}`);
        try {
            const ctx = await this._prepareForBatchPhase(userId, Region, Country, phaseData);
            const dayOfWeek = phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay();

            const apiData = await this.fetchScheduledApiData({
                ...ctx, marketplaceIds: ctx.marketplaceIds, userId, Country, Region,
                productData: { asinArray: ctx.productArrays.asinArray, skuArray: ctx.productArrays.skuArray, ProductDetails: [] },
                dataToSend: ctx.dataToSend, loggingHelper: null, dayOfWeek,
                _batchFilter: [5, 6, 7]
            });

            // Process inactive listing items (fetched from DB, not phaseData)
            const inactiveSkuArray = ctx.productArrays.inactiveSkuArray;
            const inactiveAsinArray = ctx.productArrays.inactiveAsinArray;
            if (inactiveSkuArray.length > 0) {
                logger.info('[ScheduledIntegration:CalcReviewPhase] Processing inactive SKUs', { count: inactiveSkuArray.length });
                await this.processInactiveListingItems(
                    ctx.AccessToken, inactiveSkuArray, inactiveAsinArray,
                    ctx.dataToSend, userId, ctx.Base_URI, Country, Region,
                    ctx.RefreshToken, ctx.AdsRefreshToken, null
                );
            }

            const phaseApiResults = {};
            for (const [key, value] of Object.entries(apiData)) {
                if (value && typeof value === 'object' && !Array.isArray(value) && 'success' in value) {
                    phaseApiResults[key] = { success: value.success, error: value.error || null };
                }
            }

            // Surface each service's exact outcome (incl. errors) on the logging page.
            await this._logApiResultsToSession(phaseData.sessionId, apiData, userId, Region, Country, phaseData.phase || 'scheduled');

            // DashboardSlice write (additive, non-fatal): "issues" slice rolls up the
            // calculator outputs (issue summary, productIssues, issuesData) + review
            // ingestion/sender. This is the last per-phase slice before finalize.
            await this._writePhaseSlices(
                'sched_calc_review',
                [SLICE_KEYS.ISSUES],
                { userId, country: Country, region: Region, apiData }
            );

            logger.info(`[ScheduledIntegration:CalcReviewPhase] Completed for user ${userId}`, { servicesRun: Object.keys(phaseApiResults).length });
            return {
                success: true,
                dataForNextPhase: { apiResults: { ...(phaseData.apiResults || {}), ...phaseApiResults } }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:CalcReviewPhase] Failed for user ${userId}:`, error);
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Phase 7: FINALIZE
     *
     * Two execution modes, controlled by env flag `USE_SLICE_ASSEMBLER`:
     *
     *   1. **Slice-assembler mode** (when `USE_SLICE_ASSEMBLER=true` AND slices
     *      meet `SLICE_MIN_FOR_ASSEMBLY`):
     *      - Read all DashboardSlice docs in a single Mongo query
     *      - Merge them into a dashboard object
     *      - Compute lightweight cross-slice metrics (health %, service totals)
     *      - Cache the merged dashboard at the standard `analyse_data:...` key
     *      - Write account history from slice rollups
     *      - SKIPS `Analyse()` — this is the "lightweight finalize" target
     *
     *   2. **Legacy mode** (default, or when slices are insufficient or assembler
     *      throws / returns failure):
     *      - Runs `Analyse()` as before, calls `analyseData()`, caches result,
     *      - Writes account history from Analyse output
     *      - Identical behaviour to pre-V2 finalize — guaranteed dashboard parity
     *
     * Rollout note: ship with `USE_SLICE_ASSEMBLER=false` (default). Verify
     * `db.dashboardslices.countDocuments()` grows per phase tick for ~24h. Once
     * slice payloads have been enriched to match the React dashboard contract,
     * flip the flag per environment. Slice assembler failures auto-fallback to
     * legacy, so an unexpected slice gap can't break finalize.
     */
    /**
     * Whether today may be stamped complete for this account.
     *
     * Split out of executeScheduledFinalizePhase purely so it can be unit-tested: this rule is the
     * only thing standing between a data hole and an account that silently skips itself for the rest
     * of the day (the May 22 hole). The enclosing phase is far too large to drive from a test.
     *
     * `anyAdsOk` deliberately stays `some`, not `every`: one permanently-broken ads service must not
     * starve the other three — the same starvation pattern already fixed twice on the finance side.
     * The one exception is ppcMetricsAggregated (see _adsOutcomeOk): it is the source of every
     * headline ad spend / ad sales / ACOS / TACoS figure, so a day where it failed is not complete.
     *
     * `adsDataLoss` is a different kind of signal and DOES block. It means a service fetched real data
     * and then failed to WRITE it. Stamping over that hides a hole no later run will fill, because the
     * async engine rows are terminal and tomorrow's run covers tomorrow's window. Blocking buys a real
     * retry — cheap, because the engine's stored `result` is reused, so the retry re-runs only the save
     * with no new Amazon reports — bounded by UserSchedulingService's MAX_DAILY_ATTEMPTS.
     *
     * Only `_runAsyncAdsPhase` ever sets `dataLoss`, so for every account on the inline path this
     * function is exactly equivalent to the code it replaced.
     *
     * @param {object} apiResults  merged per-service `{success, error, dataLoss?}` map
     */
    /**
     * Whether the ads services that ran produced a usable outcome.
     *
     * At least one ads service must have succeeded, AND ppcMetricsAggregated must have succeeded
     * whenever it ran. PPC metrics is the only source of the account-level ad spend / ad sales the
     * dashboard, ACOS and TACoS read. Before, any single service (e.g. the keyword report)
     * succeeding was enough, so a day whose PPC metrics fetch failed was stamped complete and the
     * missing spend was only noticed — if at all — by the freshness sweeper days later.
     *
     * Retries this triggers are bounded by UserSchedulingService's per-account daily attempt cap.
     *
     * @param {object} results  per-service `{success, error}` map
     */
    static _adsOutcomeOk(results) {
        const adsServiceKeys = ['ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise', 'ppcMetricsAggregated'];
        const anyAdsOk = adsServiceKeys.some(k => results?.[k]?.success === true);
        const ppc = results?.ppcMetricsAggregated;
        const ppcRan = !!(ppc && typeof ppc === 'object' && 'success' in ppc);
        return anyAdsOk && (!ppcRan || ppc.success === true);
    }

    static _canMarkDailyComplete(apiResults) {
        // A `skipped` result (CREDENTIAL_SKIP_MODE=on: the seller never connected that API) is
        // not a failure to retry — no retry can change it. Finance skipped counts as done, and a
        // skipped ads service does not count as "ran". Before this, an account with no Ads
        // connection carried four `success:false` ads keys, so adsRan was true, the day was never
        // stamped, and the account was re-run every tick up to the daily attempt cap.
        const financeOk = !!(apiResults?.financeSync?.success || apiResults?.financeSync?.skipped === true);
        const adsServiceKeys = ['ppcSpendsBySKU', 'adsKeywordsPerformanceData', 'ppcSpendsDateWise', 'ppcMetricsAggregated'];
        const anyAdsOk = adsServiceKeys.some(k => apiResults?.[k]?.success === true);
        const adsRan = adsServiceKeys.some(k => apiResults?.[k] && typeof apiResults[k] === 'object' && 'success' in apiResults[k] && apiResults[k].skipped !== true);
        const adsDataLoss = adsServiceKeys.some(k => apiResults?.[k]?.dataLoss === true);
        // Treat ads as "ok" when no ads service ran at all (e.g. user has no ads connection) — we only
        // block on ads failures that actually surfaced from an attempted fetch.
        const adsOk = !adsRan || this._adsOutcomeOk(apiResults);
        return {
            canMarkComplete: financeOk && adsOk && !adsDataLoss,
            financeOk, anyAdsOk, adsRan, adsDataLoss,
        };
    }

    static async executeScheduledFinalizePhase(userId, Region, Country, phaseData = {}) {
        logger.info(`[ScheduledIntegration:FinalizePhase] Starting for user ${userId}, ${Country}-${Region}`);
        // Owner mode: the analysis, tasks and snapshots built below read Bid Bison's newest days, not a cached answer from before.
        await require('../Platform/OwnerAds.js').forgetAccount(userId, Country, Region).catch(() => {});

        const trackingEntryId = phaseData.trackingEntryId;
        const apiResults = phaseData.apiResults || {};

        try {
            // Build a summary from accumulated apiResults across all phases (used by both modes)
            const successful = [];
            const failed = [];
            const skipped = [];
            for (const [key, result] of Object.entries(apiResults)) {
                if (result.success) { successful.push(key); }
                // Never attempted (seller not connected; CREDENTIAL_SKIP_MODE=on). Left out of the
                // total too, so a run whose every ATTEMPTED service succeeded closes `completed`.
                else if (result.skipped === true) { skipped.push(key); }
                else { failed.push({ service: key, error: result.error || 'Unknown error' }); }
            }
            const totalServices = successful.length + failed.length;
            const overallSuccess = successful.length > 0;
            const successPercentage = totalServices > 0 ? Math.round((successful.length / totalServices) * 100) : 0;

            logger.info(`[ScheduledIntegration:FinalizePhase] Service summary`, {
                totalServices, successful: successful.length, failed: failed.length, skipped: skipped.length, successPercentage: `${successPercentage}%`
            });

            // Complete DataFetchTracking (mode-agnostic — same in both paths)
            if (trackingEntryId) {
                try {
                    if (failed.length === 0 && successful.length > 0) {
                        await DataFetchTrackingService.completeTracking(trackingEntryId);
                    } else if (failed.length > 0 && successful.length > 0) {
                        // Compare-and-set on `status: 'started'`, matching markCompleted/markFailed.
                        // A read-modify-write here would resurrect a doc that a supersede or the
                        // stalled sweep had already closed, producing a `partial` row still
                        // carrying `autoClosedStale: true`.
                        const DataFetchTracking = require('../../models/system/DataFetchTrackingModel');
                        const updated = await DataFetchTracking.findOneAndUpdate(
                            { _id: trackingEntryId, status: 'started' },
                            { $set: { status: 'partial', errorMessage: `Partial: ${failed.length}/${totalServices} failed` } },
                            { new: true }
                        );
                        if (!updated) {
                            logger.warn('[ScheduledIntegration:FinalizePhase] Tracking entry already closed by someone else; leaving it alone', { trackingEntryId });
                        }
                    } else {
                        await DataFetchTrackingService.failTracking(trackingEntryId, 'All services failed');
                    }
                } catch (te) { logger.warn('[ScheduledIntegration:FinalizePhase] Tracking completion error', { error: te.message }); }
            }

            if (overallSuccess) {
                await this.handleSuccess(userId, Country, Region);
            }

            // ============== Mode selection ==============
            const useAssembler = process.env.USE_SLICE_ASSEMBLER === 'true';
            let assemblerMode = 'legacy';
            let assemblerSummary = null;

            if (useAssembler) {
                try {
                    const sliceCheck = await dashboardSliceService.hasMinimumSlices(userId, Country, Region);
                    logger.info('[ScheduledIntegration:FinalizePhase] Slice readiness check', {
                        sliceCount: sliceCheck.count,
                        threshold: dashboardSliceService.SLICE_MIN_FOR_ASSEMBLY,
                        ready: sliceCheck.ready,
                        sliceKeys: sliceCheck.sliceKeys
                    });
                    if (sliceCheck.ready) {
                        const sliced = await this._finalizeFromSlices(userId, Country, Region, sliceCheck);
                        if (sliced && sliced.success) {
                            assemblerMode = 'sliced';
                            assemblerSummary = sliced;
                        } else {
                            logger.warn('[ScheduledIntegration:FinalizePhase] Slice assembler returned non-success; falling back to Analyse()');
                        }
                    }
                } catch (assemblerError) {
                    logger.error('[ScheduledIntegration:FinalizePhase] Slice assembler threw; falling back to Analyse()', {
                        error: assemblerError?.message,
                        stack: assemblerError?.stack
                    });
                }
            }

            // ============== Legacy mode (Analyse-based) ==============
            // Runs when the flag is off, slices are insufficient, or assembler failed.
            if (assemblerMode !== 'sliced') {
            // Run Analyse once (used for both account history and Redis cache)
            const { AnalyseService } = require('../main/Analyse.js');
            const analysisResult = await AnalyseService.Analyse(userId, Country, Region);
            if (analysisResult.status !== 200) {
                logger.warn(`[ScheduledIntegration:FinalizePhase] Analysis returned non-200`, { status: analysisResult.status, userId });
            }

            // Add account history using the already-computed analysis data
            try {
                const { addAccountHistory } = require('../History/addAccountHistory.js');
                const { analyseData } = require('../Calculations/DashboardCalculation.js');
                if (analysisResult.status === 200 && analysisResult.message) {
                    const calcResult = await analyseData(analysisResult.message, userId, { forceTaskReconcile: true });
                    // analyseData is what rebuilds tasks, so this is where the derived AI
                    // views have to be refreshed — this phased path, not the legacy
                    // monolithic run, is what production actually executes.
                    await this.refreshAiViews(userId, Country, Region, {
                        tasksRebuilt: calcResult?.tasksRebuilt === true,
                        rebuildMinIntervalHours: calcResult?.taskAiRefreshMinIntervalHours || 0,
                        dayOfWeek: phaseData.dayOfWeek !== undefined ? phaseData.dayOfWeek : new Date().getDay()
                    });
                    if (calcResult?.dashboardData) {
                        const dd = calcResult.dashboardData;
                        const totalIssues = (dd.TotalRankingerrors || 0) + (dd.totalErrorInConversion || 0) +
                            (dd.totalErrorInAccount || 0) + (dd.totalProfitabilityErrors || 0) +
                            (dd.totalSponsoredAdsErrors || 0) + (dd.totalInventoryErrors || 0);
                        const healthScore = analysisResult.message.AccountData?.getAccountHealthPercentge?.Percentage || 0;
                        const histCounts = summarizeProducts(dd.TotalProduct);
                        await addAccountHistory(userId, Country, Region, healthScore,
                            histCounts.products, dd.numberOfProductsWithIssues ?? (dd.productWiseError?.length || 0), totalIssues, histCounts.listings,
                            { ahrScore: analysisResult.message.AccountData?.getAccountHealthPercentge?.ahrScore });
                    }
                }
            } catch (historyError) {
                logger.error('[ScheduledIntegration:FinalizePhase] Account history error', { error: historyError.message, userId });
            }

            // The pages cache their answers for up to an hour: drop this marketplace's cached pages so
            // the first visit after the daily run shows today's data. (This used to write the whole
            // analysis to a key nothing reads, MBs per account per day.)
            try {
                const { clearAnalyseCache } = require('../../middlewares/redisCache.js');
                await clearAnalyseCache(userId, Country, Region);
                logger.info(`[ScheduledIntegration:FinalizePhase] Cleared cached pages for ${userId} ${Country}-${Region}`);
                // Sellers with several marketplaces open on the "All marketplaces" Dashboard, which
                // builds a snapshot per marketplace (seconds each). Build this one now, in the
                // background, so their first visit of the day reads it from the cache.
                const { listOwnedMarketplaces } = require('../../utils/marketplaceAccess.js');
                Promise.resolve()
                    .then(async () => {
                        const owned = (await listOwnedMarketplaces(userId)).filter((m) => m.isConnected);
                        if (owned.length > 1) {
                            const { buildMarketplaceSnapshot } = require('../Calculations/MarketplaceComparisonService.js');
                            await buildMarketplaceSnapshot(userId, Country, Region, null, { useCache: false });
                        }
                    })
                    .catch((warmError) => logger.warn('[ScheduledIntegration:FinalizePhase] Snapshot pre-build failed', { error: warmError.message }));
            } catch (cacheError) {
                logger.error('[ScheduledIntegration:FinalizePhase] Cache clear error', { error: cacheError.message });
                }
            }

            // Mark daily update complete — but ONLY when the critical data
            // phases (finance + at least one ads service) actually returned
            // data. If they didn't, leave lastDailyUpdate untouched so the
            // hourly cron tick will retry this account on the next run.
            //
            // Without this gate, a phase that failed to produce data would
            // still flip lastDailyUpdate to "today", and `getUsersNeedingDailyUpdate`
            // would skip the account for the rest of the day — the exact
            // silent-skip behaviour that caused May 22's data hole.
            const { UserSchedulingService } = require('../BackgroundJobs/UserSchedulingService.js');
            const gate = this._canMarkDailyComplete(apiResults);

            if (gate.canMarkComplete) {
                await UserSchedulingService.markDailyUpdateComplete(userId, Country, Region);
                logger.info(`[ScheduledIntegration:FinalizePhase] Marked daily update complete for ${userId} ${Country}-${Region}`);
            } else {
                logger.warn(`[ScheduledIntegration:FinalizePhase] Skipping markDailyUpdateComplete — finance/ads did not return data; next cron tick will retry.`, {
                    userId, country: Country, region: Region,
                    financeOk: gate.financeOk, anyAdsOk: gate.anyAdsOk, adsRan: gate.adsRan,
                    adsDataLoss: gate.adsDataLoss,
                });
            }

            // CREDENTIAL_SKIP_MODE=dry_run: what `on` would have decided for this run. Counted
            // in production before the gate acts; changes nothing.
            const wouldSkipped = Object.entries(apiResults).filter(([, r]) => r && r.wouldSkip === true).map(([k]) => k);
            if (wouldSkipped.length > 0) {
                const asOn = {};
                for (const [k, r] of Object.entries(apiResults)) asOn[k] = r && r.wouldSkip === true ? { ...r, skipped: true } : r;
                const wouldGate = this._canMarkDailyComplete(asOn);
                logger.info(`[ScheduledIntegration:FinalizePhase] [credential dry_run] ${userId} ${Country}-${Region}`, {
                    wouldSkipCount: wouldSkipped.length,
                    wouldSkipped,
                    stampsCompleteNow: gate.canMarkComplete,
                    wouldStampComplete: wouldGate.canMarkComplete,
                });
            }

            // End logging session
            if (phaseData.sessionId) {
                try {
                    const LoggingHelperClass = require('../../utils/LoggingHelper.js');
                    await LoggingHelperClass.endSessionById(phaseData.sessionId, 'completed');
                } catch (le) { logger.warn('[ScheduledIntegration:FinalizePhase] Session end error', { error: le.message }); }
            }

            logger.info(`[ScheduledIntegration:FinalizePhase] Completed for user ${userId}, ${Country}-${Region}`, { mode: assemblerMode });
            return {
                success: true,
                summary: {
                    overallSuccess,
                    successPercentage,
                    totalServices,
                    successful: successful.length,
                    failed: failed.length,
                    finalizeMode: assemblerMode,
                    assembler: assemblerSummary
                }
            };
        } catch (error) {
            logger.error(`[ScheduledIntegration:FinalizePhase] Failed for user ${userId}:`, error);
            if (trackingEntryId) {
                try { await DataFetchTrackingService.failTracking(trackingEntryId, error.message); } catch (_) {}
            }
            if (phaseData.sessionId) {
                try { const LH = require('../../utils/LoggingHelper.js'); await LH.endSessionById(phaseData.sessionId, 'failed'); } catch (_) {}
            }
            return { success: false, error: error.message, statusCode: 500 };
        }
    }

    /**
     * Finalize implementation that reads DashboardSlice docs and merges them
     * into a dashboard payload WITHOUT calling Analyse().
     *
     * This is gated behind `USE_SLICE_ASSEMBLER=true` in the parent method.
     * Returns `{ success: false }` on any internal error so the parent can
     * fall back to the legacy Analyse() path.
     */
    static async _finalizeFromSlices(userId, country, region, sliceCheck) {
        logger.info('[ScheduledIntegration:FinalizePhase:Sliced] Assembling dashboard from slices', {
            userId, country, region, sliceCount: sliceCheck.count
        });

        const slices = await dashboardSliceService.readAllSlices(userId, country, region);
        if (!slices || Object.keys(slices).length === 0) {
            logger.warn('[ScheduledIntegration:FinalizePhase:Sliced] readAllSlices returned empty — falling back');
            return { success: false, reason: 'no_slices' };
        }

        // Merge: dashboard is a map of sliceKey → slice.data
        const dashboard = { ...slices };

        // Lightweight cross-slice metrics
        let totalServicesRun = 0;
        let totalServicesFailed = 0;
        const allErrors = [];
        for (const slice of Object.values(slices)) {
            if (!slice || typeof slice !== 'object') continue;
            if (slice.counts) {
                totalServicesRun += (slice.counts.ran || 0);
                totalServicesFailed += (slice.counts.failed || 0);
            }
            if (Array.isArray(slice.errors)) {
                allErrors.push(...slice.errors);
            }
        }
        const healthPercentage = totalServicesRun > 0
            ? Math.round(((totalServicesRun - totalServicesFailed) / totalServicesRun) * 100)
            : 0;

        const listings = slices.listings || {};
        // Products = distinct ASINs of this marketplace (same definition as the Dashboard / Your Products);
        // the slice's active+inactive counts left out Incomplete listings and counted duplicates.
        let totalProducts = 0;
        let totalListings = 0;
        try {
            const sellerDoc = await Seller.findOne({ User: userId })
                .select('sellerAccount.country sellerAccount.region sellerAccount.products.asin sellerAccount.products.status sellerAccount.products.quantity')
                .lean();
            const acct = (sellerDoc?.sellerAccount || []).find(a => a.country === country && a.region === region);
            const counts = summarizeProducts(acct?.products || []);
            totalProducts = counts.products;
            totalListings = counts.listings;
        } catch (countError) {
            logger.warn('[ScheduledIntegration:FinalizePhase:Sliced] product count lookup failed', { error: countError?.message });
            totalProducts = (listings.activeProductCount || 0) + (listings.inactiveProductCount || 0);
            totalListings = totalProducts;
        }

        dashboard._slicedMeta = {
            sliceCount: sliceCheck.count,
            sliceKeys: sliceCheck.sliceKeys,
            totalServicesRun,
            totalServicesFailed,
            healthPercentage,
            assembledAt: new Date().toISOString(),
            assemblerVersion: 1
        };

        // Write to the canonical Redis cache key so dashboard reads pick it up.
        // (If the slice contract isn't yet rich enough for the React app, set
        //  USE_SLICE_ASSEMBLER=false — the legacy Analyse path will resume.)
        try {
            const { getRedisClient } = require('../../config/redisConn.js');
            const redisClient = getRedisClient();
            const cacheKey = `analyse_data:${userId}:${country}:${region}:null`;
            await redisClient.setEx(cacheKey, 3600, JSON.stringify(dashboard));
            logger.info(`[ScheduledIntegration:FinalizePhase:Sliced] Wrote sliced dashboard to ${cacheKey}`);
        } catch (cacheError) {
            logger.error('[ScheduledIntegration:FinalizePhase:Sliced] Cache write failed', { error: cacheError?.message });
            return { success: false, reason: 'cache_write_failed' };
        }

        // Account history from slice rollups (lightweight)
        try {
            const { addAccountHistory } = require('../History/addAccountHistory.js');
            const issuesSlice = slices.issues || {};
            const productsWithErrors = (issuesSlice.counts && issuesSlice.counts.failed) || 0;
            await addAccountHistory(
                userId, country, region,
                healthPercentage, totalProducts, productsWithErrors, totalServicesFailed, totalListings,
                // This total is failed services, not open tasks: version 0 marks it as not comparable
                // (an entry without a version is judged by its date and would pass for open tasks).
                { countVersion: 0 }
            );
        } catch (historyError) {
            logger.error('[ScheduledIntegration:FinalizePhase:Sliced] Account history error', { error: historyError?.message });
            // History failure is non-fatal — sliced dashboard already cached.
        }

        return {
            success: true,
            mode: 'sliced',
            healthPercentage,
            totalProducts,
            totalServicesRun,
            totalServicesFailed,
            sliceCount: sliceCheck.count
        };
    }
}

module.exports = { ScheduledIntegration };

