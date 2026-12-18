const axios = require('axios');
const zlib = require('zlib');
const { promisify } = require('util');
const { generateAdsAccessToken } = require('./GenerateToken');
const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel');
const logger = require('../../utils/Logger');
const { getAdsReportDateRange } = require('../../utils/reportDateRange');
const { addDaysToDateStr } = require('../../utils/marketplaceTimezone');
const SharedAds = require('../Platform/SharedAds.js');

const gunzip = promisify(zlib.gunzip);

// axios has no default timeout — a socket that connects but never responds hangs the
// caller forever, with nothing for BullMQ's stalled-job detection to reclaim (a keep-alive
// timer just kept renewing the job's lock). Every bare axios call in this file gets one of
// these explicit budgets; downloads get the wider one since they legitimately take longer.
const PPC_REQUEST_TIMEOUT_MS = 30000;
const PPC_DOWNLOAD_TIMEOUT_MS = 120000;

// Base URIs for different regions
const BASE_URIS = {
    'NA': 'https://advertising-api.amazon.com',
    'EU': 'https://advertising-api-eu.amazon.com',
    'FE': 'https://advertising-api-fe.amazon.com'
};

// Report types for different campaign types
// SP: explicit attribution windows (sales7d / purchases7d / unitsSoldClicks7d, plus 1d/14d/30d)
// SB/SD/ST: one window — sales / purchases / unitsSoldClicks (Amazon naming per report type)
const CAMPAIGN_TYPES = {
    SPONSORED_PRODUCTS: {
        adProduct: 'SPONSORED_PRODUCTS',
        reportTypeId: 'spCampaigns',
        // SP Seller Central default = 7-day attribution
        // sales7d ALREADY includes halo (all products purchased after ad click)
        // attributedSalesSameSku7d = only the advertised product
        defaultSalesMetric: 'sales7d',
        columns: [
            "date",
            "campaignId",
            "campaignName",
            "campaignStatus",
            "cost",
            "impressions",
            "clicks",
            // Sales (includes halo — all products purchased after click)
            "sales1d",
            "sales7d",
            "sales14d",
            "sales30d",
            // Sales SAME SKU only (advertised product)
            "attributedSalesSameSku1d",
            "attributedSalesSameSku7d",
            "attributedSalesSameSku14d",
            "attributedSalesSameSku30d",
            // Purchases (orders)
            "purchases1d",
            "purchases7d",
            "purchases14d",
            "purchases30d",
            // Units sold (advertised product)
            "unitsSoldClicks1d",
            "unitsSoldClicks7d",
            "unitsSoldClicks14d",
            "unitsSoldClicks30d",
            // Units sold SAME SKU
            "unitsSoldSameSku1d",
            "unitsSoldSameSku7d",
            "unitsSoldSameSku14d",
            "unitsSoldSameSku30d"
        ]
    },
    SPONSORED_BRANDS: {
        adProduct: 'SPONSORED_BRANDS',
        reportTypeId: 'sbCampaigns',
        // v3 sbCampaigns covers every SB ad format — product collection, store spotlight AND video —
        // so Sponsored Brands Video spend is already included here (no separate SBV report needed).
        // SB Seller Central default = 14-day attribution
        // SB uses 'sales' (not sales14d), 'purchases' (not purchases14d), 'unitsSoldClicks' (not unitsSoldClicks14d)
        defaultSalesMetric: 'sales',
        columns: [
            "date",
            "campaignId",
            "campaignName",
            "campaignStatus",
            "cost",
            "impressions",
            "clicks",
            "sales",
            "salesClicks",
            "purchases",
            "purchasesClicks",
            "unitsSoldClicks",
            "newToBrandSales",
            "newToBrandPurchases",
            "newToBrandUnitsSold",
            "detailPageViews",
            "brandedSearches"
        ]
    },
    SPONSORED_DISPLAY: {
        adProduct: 'SPONSORED_DISPLAY',
        reportTypeId: 'sdCampaigns',
        // SD Seller Central default = 14-day attribution
        // SD uses 'sales' (not sales14d), 'purchases' (not purchases14d), 'unitsSoldClicks' (not unitsSoldClicks14d)
        defaultSalesMetric: 'sales',
        columns: [
            "date",
            "campaignId",
            "campaignName",
            "campaignStatus",
            "cost",
            "impressions",
            "clicks",
            "sales",
            "salesClicks",
            "purchases",
            "purchasesClicks",
            "unitsSoldClicks",
            "newToBrandSales",
            "newToBrandPurchases",
            "newToBrandUnitsSold",
            "detailPageViews"
        ]
    },
    SPONSORED_TELEVISION: {
        adProduct: 'SPONSORED_TELEVISION',
        reportTypeId: 'stCampaigns',
        // ST reports one attribution figure, like SB/SD: 'sales', 'purchases', 'unitsSoldClicks'.
        // Accounts not running Sponsored TV get a 400/404 from createReport, which is the documented
        // "not available for this seller" skip — a measured zero, not a failure.
        // Column names match the stCampaigns set BidBison runs in production (ts_pipeline advApi.ts).
        defaultSalesMetric: 'sales',
        columns: [
            "date",
            "campaignId",
            "campaignName",
            "campaignStatus",
            "cost",
            "impressions",
            "clicks",
            "sales",
            "salesClicks",
            "purchases",
            "purchasesClicks",
            "unitsSold",
            "unitsSoldClicks"
        ]
    }
};

// CAMPAIGN_TYPES key -> PPCMetrics breakdown/summary key. Every CAMPAIGN_TYPES entry MUST be here:
// a type without a mapping has its rows silently dropped by buildDailyMetricsDocuments.
const CAMPAIGN_TYPE_MAP = {
    SPONSORED_PRODUCTS: 'sponsoredProducts',
    SPONSORED_BRANDS: 'sponsoredBrands',
    SPONSORED_DISPLAY: 'sponsoredDisplay',
    SPONSORED_TELEVISION: 'sponsoredTelevision'
};

/** A zeroed breakdown entry for one campaign type (the shape PPCMetrics stores). */
const emptyTypeBreakdown = () => ({
    sales: 0, sales14d: 0, spend: 0, impressions: 0, clicks: 0, acos: 0, unitsSoldClicks1d: 0, purchases: 0
});

/** A zeroed breakdown for every campaign type. */
const emptyBreakdown = () => Object.fromEntries(
    Object.values(CAMPAIGN_TYPE_MAP).map((mapped) => [mapped, emptyTypeBreakdown()])
);

/** Empty campaign-summary lists for every campaign type. */
const emptySummaries = () => Object.fromEntries(
    Object.values(CAMPAIGN_TYPE_MAP).map((mapped) => [mapped, []])
);

/**
 * Create a report request for a specific campaign type
 */
// Amazon Ads API responds with 429 (and sometimes 400 "Throttled - Deprecated
// resource") when a tenant exceeds per-second request quota. The whole report
// call is idempotent at this stage (we haven't created a report yet), so it's
// safe to back off and retry. Capped to MAX_THROTTLE_RETRIES so a permanently-
// throttled endpoint doesn't hang the pipeline.
const MAX_THROTTLE_RETRIES = 4;
const THROTTLE_BASE_DELAY_MS = 5000;

// Hard ceiling on report-status polling. Without a cap a report wedged in
// PENDING/PROCESSING would poll forever and the phase would never resolve. At
// the cap we treat the report as FAILURE so the caller records an honest failure
// and the cron can retry later.
// Amazon publishes no hard SLA for v3 report generation; large reports can take
// a few hours. Default ~4h (one poll per 60s); tune via ADS_REPORT_MAX_POLL_ATTEMPTS.
const MAX_POLL_ATTEMPTS = parseInt(process.env.ADS_REPORT_MAX_POLL_ATTEMPTS || '240', 10);

function isAdsThrottleError(error) {
    if (!error?.response) return false;
    if (error.response.status === 429) return true;
    // The deprecated v2 endpoints sometimes return 400 with a "Throttled" body.
    const body = error.response.data;
    if (!body) return false;
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return /throttl/i.test(text);
}

// Distinguish a true Amazon-side advertiser-permission revocation (the
// user must re-authorize Amazon Ads on the dashboard) from a transient
// 401 (which the TokenManager auto-refresh path already handles) or a
// legitimate "not enabled" 400/404 ("this seller never had SB" etc.).
//
// Amazon's profile-revocation error reaches us as an `Error` object
// whose `.message` includes BOTH the 401 status AND either
// "does not have access to profile" or "Missing rights". Transient
// token expiry uses different wording ("access token you provided has
// expired"). So this matcher won't false-positive on token blips.
function isAuthRevokedError(error) {
    if (!error) return false;
    const msg = (error.message || String(error)).toString();
    if (!/401/.test(msg)) return false;
    return /does not have access to profile/i.test(msg)
        || /Missing rights/i.test(msg);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createReport(accessToken, profileId, region, campaignType, startDate, endDate, tokenRefreshCallback = null) {
    let currentAccessToken = accessToken;
    let hasRetried = false;
    let throttleRetries = 0;

    while (true) {
        try {
            const baseUri = BASE_URIS[region];
            if (!baseUri) {
                throw new Error(`Invalid region: ${region}. Valid regions are: ${Object.keys(BASE_URIS).join(', ')}`);
            }

            const url = `${baseUri}/reporting/reports`;
            const campaignConfig = CAMPAIGN_TYPES[campaignType];

            const headers = {
                'Authorization': `Bearer ${currentAccessToken}`,
                'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
                'Amazon-Advertising-API-Scope': profileId,
                'Content-Type': 'application/vnd.createasyncreportrequest.v3+json'
            };

            const timestamp = Date.now();
            const uniqueReportName = `PPC Metrics Report - ${campaignType} - ${timestamp}`;

            const body = {
                "name": uniqueReportName,
                "startDate": startDate,
                "endDate": endDate,
                "configuration": {
                    "adProduct": campaignConfig.adProduct,
                    "reportTypeId": campaignConfig.reportTypeId,
                    "format": "GZIP_JSON",
                    "groupBy": ["campaign"],
                    "columns": campaignConfig.columns,
                    "filters": [],
                    "timeUnit": "DAILY"
                }
            };

            // axios has no default timeout — a hung socket here hangs the caller forever.
            const response = await axios.post(url, body, { headers, timeout: PPC_REQUEST_TIMEOUT_MS });
            return { ...response.data, currentAccessToken };

        } catch (error) {
            // Handle 401 Unauthorized - refresh token and retry once
            if (error.response && error.response.status === 401 && !hasRetried && tokenRefreshCallback) {
                logger.debug(`⚠️ [GetPPCMetrics] Token expired during createReport for ${campaignType}, refreshing token...`);
                hasRetried = true;
                try {
                    const newToken = await tokenRefreshCallback();
                    if (newToken) {
                        currentAccessToken = newToken;
                        logger.debug(`✅ [GetPPCMetrics] Token refreshed successfully, retrying createReport...`);
                        continue;
                    } else {
                        throw new Error('Token refresh callback returned null/undefined');
                    }
                } catch (refreshError) {
                    logger.error('❌ [GetPPCMetrics] Failed to refresh token:', refreshError.message);
                    throw new Error(`Token refresh failed: ${refreshError.message}`);
                }
            }

            // ★ 429 / throttled — back off and retry instead of dropping the
            //   call. Important for the deprecated v2 endpoints that throttle
            //   aggressively. The throttle check comes BEFORE the 400/404 skip
            //   below so a 400-with-throttle-body doesn't get silently dropped.
            if (isAdsThrottleError(error) && throttleRetries < MAX_THROTTLE_RETRIES) {
                throttleRetries++;
                const delay = THROTTLE_BASE_DELAY_MS * Math.pow(3, throttleRetries - 1);
                logger.debug(`⏳ [GetPPCMetrics] Throttled creating report for ${campaignType} (retry ${throttleRetries}/${MAX_THROTTLE_RETRIES}). Waiting ${delay}ms…`);
                await sleep(delay);
                continue;
            }

            if (error.response) {
                logger.error(`[GetPPCMetrics] API error creating report for ${campaignType}: status ${error.response.status}`);

                // Some campaign types might not be available for this seller
                if (error.response.status === 400 || error.response.status === 404) {
                    logger.debug(`⚠️ [GetPPCMetrics] ${campaignType} not available for this seller, skipping...`);
                    return { reportId: null, skipped: true, campaignType };
                }

                const enhancedError = new Error(`Amazon Ads API Error: ${error.response.status} - ${JSON.stringify(error.response.data)}`);
                enhancedError.response = error.response;
                enhancedError.status = error.response.status;
                throw enhancedError;
            } else if (error.request) {
                throw new Error('No response received from Amazon Ads API');
            } else {
                throw error;
            }
        }
    }
}

/**
 * Check report status and wait for completion
 */
async function checkReportStatus(reportId, accessToken, profileId, region, tokenRefreshCallback = null) {
    try {
        const baseUri = BASE_URIS[region];
        if (!baseUri) {
            throw new Error(`Invalid region: ${region}`);
        }

        const url = `${baseUri}/reporting/reports/${reportId}`;
        let currentAccessToken = accessToken;
        let attempts = 0;
        let throttleRetries = 0;

        // Infinite loop - only exits on COMPLETED or FAILURE status
        while (true) {
            try {
                const headers = {
                    'Authorization': `Bearer ${currentAccessToken}`,
                    'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
                    'Amazon-Advertising-API-Scope': profileId,
                    'Content-Type': 'application/vnd.createasyncreportrequest.v3+json'
                };

                // No timeout here previously meant a hung socket produced neither a response nor
                // an error — this poll loop's own ECONNRESET/ETIMEDOUT retry branch below could
                // never fire, because axios never raises ETIMEDOUT without an explicit `timeout`.
                const response = await axios.get(url, { headers, timeout: PPC_REQUEST_TIMEOUT_MS });
                const { status } = response.data;
                const location = response.data.url;

                logger.info(`📊 [GetPPCMetrics] Report ${reportId} status: ${status} (attempt ${attempts + 1})`);

                if (status === 'COMPLETED') {
                    logger.info(`✅ [GetPPCMetrics] Report completed after ${attempts + 1} attempts`);
                    return {
                        status: 'COMPLETED',
                        location: location,
                        reportId: reportId,
                        finalAccessToken: currentAccessToken
                    };
                } else if (status === 'FAILURE') {
                    logger.error(`❌ [GetPPCMetrics] Report generation failed after ${attempts + 1} attempts`);
                    return {
                        status: 'FAILURE',
                        reportId: reportId,
                        error: 'Report generation failed'
                    };
                }

                if (status === 'PROCESSING' || status === 'PENDING') {
                    if (attempts >= MAX_POLL_ATTEMPTS) {
                        logger.error(`❌ [GetPPCMetrics] Report ${reportId} stuck in ${status} after ${attempts} polls (~${attempts} min); giving up`);
                        return { status: 'FAILURE', reportId, error: `Report timed out after ${attempts} polls while ${status}` };
                    }
                    // Log every 10 attempts (10 minutes) to track progress
                    if (attempts > 0 && attempts % 10 === 0) {
                        logger.debug(`⏳ [GetPPCMetrics] Report ${reportId} still ${status} after ${attempts} minutes, continuing to wait...`);
                    } else {
                    logger.debug(`⏳ [GetPPCMetrics] Report still ${status}, waiting 60 seconds...`);
                    }
                    await new Promise(resolve => setTimeout(resolve, 60000));
                    attempts++;
                } else {
                    throw new Error(`Unknown report status: ${status}`);
                }

            } catch (error) {
                if (error.response && error.response.status === 401 && tokenRefreshCallback) {
                    logger.debug(`⚠️ [GetPPCMetrics] Token expired during polling, refreshing token...`);
                    try {
                        const newToken = await tokenRefreshCallback();
                        if (newToken) {
                            currentAccessToken = newToken;
                            logger.debug(`✅ [GetPPCMetrics] Token refreshed successfully, continuing poll...`);
                            continue;
                        }
                    } catch (refreshError) {
                        throw new Error(`Token refresh failed during polling: ${refreshError.message}`);
                    }
                }

                if (error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT') {
                    logger.error(`Network error checking report status, retrying... (attempt ${attempts + 1})`);
                    await new Promise(resolve => setTimeout(resolve, 60000));
                    attempts++;
                    continue;
                }
                // ★ 429 throttle during status polling — back off and retry the
                //   same poll. Bounded by MAX_THROTTLE_RETRIES so we eventually
                //   give up (the report itself is still in flight on Amazon's
                //   side and a later poll will pick up where we left off).
                if (isAdsThrottleError(error) && throttleRetries < MAX_THROTTLE_RETRIES) {
                    throttleRetries++;
                    const delay = THROTTLE_BASE_DELAY_MS * Math.pow(3, throttleRetries - 1);
                    logger.debug(`⏳ [GetPPCMetrics] Throttled polling report ${reportId} (retry ${throttleRetries}/${MAX_THROTTLE_RETRIES}). Waiting ${delay}ms…`);
                    await sleep(delay);
                    continue;
                }
                throw error;
            }
        }

    } catch (error) {
        if (error.response) {
            const enhancedError = new Error(`Amazon Ads API Error: ${error.response.status} - ${JSON.stringify(error.response.data)}`);
            enhancedError.response = error.response;
            throw enhancedError;
        }
        throw error;
    }
}

/**
 * Download and parse report data
 */
async function downloadReportData(location, accessToken, profileId, tokenRefreshCallback = null) {
    let currentAccessToken = accessToken;
    let hasRetried = false;
    let throttleRetries = 0;

    while (true) {
        try {
            // Downloads can legitimately take longer than a status check, hence the wider budget —
            // but unbounded is still a hang risk if the connection stalls mid-transfer.
            const response = await axios.get(location, {
                responseType: 'arraybuffer',
                decompress: false,
                timeout: PPC_DOWNLOAD_TIMEOUT_MS
            });

            const inflatedBuffer = await gunzip(response.data);
            response.data = null; // free the compressed buffer ASAP
            const payloadText = inflatedBuffer.toString('utf8');
            const reportJson = JSON.parse(payloadText);
            // payloadText no longer needed — let GC reclaim it before returning
            return reportJson;

        } catch (err) {
            if (err.response && err.response.status === 401 && !hasRetried && tokenRefreshCallback) {
                logger.debug(`⚠️ [GetPPCMetrics] Token expired during download, refreshing token...`);
                hasRetried = true;
                try {
                    const newToken = await tokenRefreshCallback();
                    if (newToken) {
                        currentAccessToken = newToken;
                        logger.debug(`✅ [GetPPCMetrics] Token refreshed successfully, retrying download...`);
                        continue;
                    }
                } catch (refreshError) {
                    throw new Error(`Token refresh failed during download: ${refreshError.message}`);
                }
            }

            // ★ 429 throttle during report-document download — back off and
            //   retry. The pre-signed download URL stays valid throughout.
            if (isAdsThrottleError(err) && throttleRetries < MAX_THROTTLE_RETRIES) {
                throttleRetries++;
                const delay = THROTTLE_BASE_DELAY_MS * Math.pow(3, throttleRetries - 1);
                logger.debug(`⏳ [GetPPCMetrics] Throttled downloading report (retry ${throttleRetries}/${MAX_THROTTLE_RETRIES}). Waiting ${delay}ms…`);
                await sleep(delay);
                continue;
            }

            if (err.response) {
                throw new Error(`Download failed: ${err.response.status} ${err.response.statusText}`);
            }
            throw err;
        }
    }
}

/**
 * Process report data and aggregate metrics
 * Uses chunked processing with yields to prevent blocking the event loop
 */
async function processReportData(reportData, campaignType) {
    const config = CAMPAIGN_TYPES[campaignType];
    const defaultSalesMetric = config.defaultSalesMetric;
    
    const metrics = {
        totalSales: 0,      // uses defaultSalesMetric
        totalSpend: 0,
        totalImpressions: 0,
        totalClicks: 0,
        totalUnitsSoldClicks1d: 0,
        // All attribution window totals
        totalSales1d: 0,
        totalSales7d: 0,
        totalSales14d: 0,
        totalSales30d: 0,
        totalPurchases1d: 0,
        totalPurchases7d: 0,
        totalPurchases14d: 0,
        totalPurchases30d: 0,
        totalUnits1d: 0,
        totalUnits7d: 0,
        totalUnits14d: 0,
        totalUnits30d: 0,
        dateWiseData: {},
        campaigns: []
    };

    if (!reportData || !Array.isArray(reportData)) {
        return metrics;
    }

    // Process in chunks to yield to the event loop and allow lock renewal
    const CHUNK_SIZE = 500;
    for (let i = 0; i < reportData.length; i += CHUNK_SIZE) {
        const chunk = reportData.slice(i, i + CHUNK_SIZE);
        
        for (const row of chunk) {
            const spend = parseFloat(row.cost || 0);
            const impressions = parseInt(row.impressions || 0);
            const clicks = parseInt(row.clicks || 0);
            const date = row.date;

            // Extract all attribution windows
            // SP has explicit windows: sales1d, sales7d, sales14d, sales30d
            // SB/SD/ST use: sales (their only window), purchases, unitsSoldClicks
            const sales1d = parseFloat(row.sales1d || 0);
            const sales7d = parseFloat(row.sales7d || 0);
            const sales14d = parseFloat(row.sales14d || row.sales || 0);
            const sales30d = parseFloat(row.sales30d || 0);
            const purchases1d = parseFloat(row.purchases1d || 0);
            const purchases7d = parseFloat(row.purchases7d || 0);
            const purchases14d = parseFloat(row.purchases14d || row.purchases || 0);
            const purchases30d = parseFloat(row.purchases30d || 0);
            const units1d = parseInt(row.unitsSoldClicks1d || 0);
            const units7d = parseInt(row.unitsSoldClicks7d || 0);
            const units14d = parseInt(row.unitsSoldClicks14d || row.unitsSoldClicks || 0);
            const units30d = parseInt(row.unitsSoldClicks30d || 0);

            // Default metrics use the Seller Central default attribution window:
            //   SP: 7d — sales7d ALREADY includes halo (all products purchased after click)
            //   SB/SD/ST: 'sales' column is their only (default) window
            const defaultSales = parseFloat(row[defaultSalesMetric] || row.sales || 0);
            const defaultPurchases = campaignType === 'SPONSORED_PRODUCTS'
                ? purchases7d : purchases14d;
            const defaultUnits = campaignType === 'SPONSORED_PRODUCTS'
                ? units7d : units14d;

            metrics.totalSales += defaultSales;
            metrics.totalSpend += spend;
            metrics.totalImpressions += impressions;
            metrics.totalClicks += clicks;
            metrics.totalUnitsSoldClicks1d += defaultUnits;

            // Attribution window totals
            metrics.totalSales1d += sales1d;
            metrics.totalSales7d += sales7d;
            metrics.totalSales14d += sales14d;
            metrics.totalSales30d += sales30d;
            metrics.totalPurchases1d += purchases1d;
            metrics.totalPurchases7d += purchases7d;
            metrics.totalPurchases14d += purchases14d;
            metrics.totalPurchases30d += purchases30d;
            metrics.totalUnits1d += units1d;
            metrics.totalUnits7d += units7d;
            metrics.totalUnits14d += units14d;
            metrics.totalUnits30d += units30d;

            // Date-wise aggregation
            if (date) {
                if (!metrics.dateWiseData[date]) {
                    metrics.dateWiseData[date] = {
                        sales: 0, spend: 0, impressions: 0, clicks: 0,
                        // All windows
                        sales1d: 0, sales7d: 0, sales14d: 0, sales30d: 0,
                        purchases1d: 0, purchases7d: 0, purchases14d: 0, purchases30d: 0,
                        units1d: 0, units7d: 0, units14d: 0, units30d: 0,
                        unitsSoldClicks1d: 0,
                        // Orders on the default window (SP purchases7d, others purchases)
                        purchases: 0
                    };
                }
                const d = metrics.dateWiseData[date];
                d.sales += defaultSales;
                d.spend += spend;
                d.impressions += impressions;
                d.clicks += clicks;
                d.unitsSoldClicks1d += defaultUnits;
                d.purchases += defaultPurchases;
                d.sales1d += sales1d;
                d.sales7d += sales7d;
                d.sales14d += sales14d;
                d.sales30d += sales30d;
                d.purchases1d += purchases1d;
                d.purchases7d += purchases7d;
                d.purchases14d += purchases14d;
                d.purchases30d += purchases30d;
                d.units1d += units1d;
                d.units7d += units7d;
                d.units14d += units14d;
                d.units30d += units30d;
            }

            // Campaign-level data
            if (row.campaignId) {
                metrics.campaigns.push({
                    date: date || null,
                    campaignId: row.campaignId,
                    campaignName: row.campaignName,
                    campaignStatus: row.campaignStatus,
                    sales: defaultSales,
                    spend: spend,
                    impressions: impressions,
                    clicks: clicks,
                    unitsSoldClicks1d: defaultUnits,
                    purchases: defaultPurchases,
                    sales1d, sales7d, sales14d, sales30d,
                    purchases1d, purchases7d, purchases14d, purchases30d,
                    units1d, units7d, units14d, units30d
                });
            }
        }
        
        // Yield to event loop after each chunk to allow lock renewal
        if (i + CHUNK_SIZE < reportData.length) {
            await new Promise(resolve => setImmediate(resolve));
        }
    }

    return metrics;
}

/**
 * Merge per-row campaign snapshots into one row per campaignId (sums across dates).
 */
function aggregateCampaignRows(rows) {
    if (!rows || !rows.length) return [];
    const map = new Map();
    for (const row of rows) {
        const id = row.campaignId != null ? String(row.campaignId) : '';
        if (!id) continue;
        if (!map.has(id)) {
            map.set(id, {
                campaignId: row.campaignId,
                campaignName: row.campaignName || '',
                campaignStatus: row.campaignStatus || '',
                sales: 0,
                sales14d: 0,
                spend: 0,
                impressions: 0,
                clicks: 0,
                unitsSoldClicks1d: 0,
                purchases: 0
            });
        }
        const agg = map.get(id);
        agg.sales += Number(row.sales) || 0;
        agg.sales14d += Number(row.sales14d) || 0;
        agg.purchases += Number(row.purchases) || 0;
        agg.spend += Number(row.spend) || 0;
        agg.impressions += Number(row.impressions) || 0;
        agg.clicks += Number(row.clicks) || 0;
        agg.unitsSoldClicks1d += Number(row.unitsSoldClicks1d) || 0;
    }
    return Array.from(map.values());
}

/**
 * Combine metrics from all campaign types
 */
function combineMetrics(reportResults, startDate, endDate) {
    const combined = {
        dateRange: {
            startDate: startDate,
            endDate: endDate
        },
        totalSales: 0,
        totalSpend: 0,
        totalImpressions: 0,
        totalClicks: 0,
        totalUnitsSoldClicks1d: 0,
        overallAcos: 0,
        overallRoas: 0,
        ctr: 0,
        cpc: 0,
        dateWiseMetrics: {},
        campaignTypeBreakdown: {
            sponsoredProducts: { sales: 0, spend: 0, impressions: 0, clicks: 0, acos: 0, unitsSoldClicks1d: 0 },
            sponsoredBrands: { sales: 0, spend: 0, impressions: 0, clicks: 0, acos: 0, unitsSoldClicks1d: 0 },
            sponsoredDisplay: { sales: 0, spend: 0, impressions: 0, clicks: 0, acos: 0, unitsSoldClicks1d: 0 },
            sponsoredTelevision: { sales: 0, spend: 0, impressions: 0, clicks: 0, acos: 0, unitsSoldClicks1d: 0 }
        },
        processedCampaignTypes: [],
        campaignSummaries: {
            sponsoredProducts: [],
            sponsoredBrands: [],
            sponsoredDisplay: [],
            sponsoredTelevision: []
        }
    };

    const campaignTypeMap = CAMPAIGN_TYPE_MAP;

    reportResults.forEach(({ campaignType, metrics, skipped, authRevoked }) => {
        if (skipped) {
            // Differentiate the two skip causes so the log doesn't conflate
            // a true "not enabled for this seller" with a 401 profile-permission
            // revocation. The aggregate check at the end of getPPCMetrics
            // promotes the all-auth-revoked case into a hard failure.
            const reason = authRevoked
                ? 'auth revoked (Amazon Ads profile permission)'
                : 'not available for this seller';
            logger.debug(`⏭️ Skipping ${campaignType} - ${reason}`);
            return;
        }

        const mappedType = campaignTypeMap[campaignType];
        combined.processedCampaignTypes.push(campaignType);

        combined.totalSales += metrics.totalSales;
        combined.totalSpend += metrics.totalSpend;
        combined.totalImpressions += metrics.totalImpressions;
        combined.totalClicks += metrics.totalClicks;
        combined.totalUnitsSoldClicks1d += metrics.totalUnitsSoldClicks1d || 0;

        if (mappedType) {
            combined.campaignTypeBreakdown[mappedType] = {
                sales: metrics.totalSales,
                spend: metrics.totalSpend,
                impressions: metrics.totalImpressions,
                clicks: metrics.totalClicks,
                unitsSoldClicks1d: metrics.totalUnitsSoldClicks1d || 0,
                acos: metrics.totalSales > 0 
                    ? parseFloat(((metrics.totalSpend / metrics.totalSales) * 100).toFixed(2)) 
                    : 0
            };
            combined.campaignSummaries[mappedType] = aggregateCampaignRows(metrics.campaigns || []);
        }

        // Merge date-wise data
        Object.keys(metrics.dateWiseData).forEach(date => {
            if (!combined.dateWiseMetrics[date]) {
                combined.dateWiseMetrics[date] = {
                    date: date,
                    sales: 0,
                    spend: 0,
                    impressions: 0,
                    clicks: 0,
                    unitsSoldClicks1d: 0,
                    acos: 0,
                    roas: 0,
                    ctr: 0,
                    cpc: 0
                };
            }
            
            combined.dateWiseMetrics[date].sales += metrics.dateWiseData[date].sales;
            combined.dateWiseMetrics[date].spend += metrics.dateWiseData[date].spend;
            combined.dateWiseMetrics[date].impressions += metrics.dateWiseData[date].impressions;
            combined.dateWiseMetrics[date].clicks += metrics.dateWiseData[date].clicks;
            combined.dateWiseMetrics[date].unitsSoldClicks1d += metrics.dateWiseData[date].unitsSoldClicks1d || 0;
        });
    });

    // Calculate overall metrics
    if (combined.totalSales > 0) {
        combined.overallAcos = parseFloat(((combined.totalSpend / combined.totalSales) * 100).toFixed(2));
        combined.overallRoas = parseFloat((combined.totalSales / combined.totalSpend).toFixed(2));
    }

    if (combined.totalImpressions > 0) {
        combined.ctr = parseFloat(((combined.totalClicks / combined.totalImpressions) * 100).toFixed(2));
    }

    if (combined.totalClicks > 0) {
        combined.cpc = parseFloat((combined.totalSpend / combined.totalClicks).toFixed(2));
    }

    // Calculate date-wise ACOS, ROAS, CTR, CPC
    Object.keys(combined.dateWiseMetrics).forEach(date => {
        const dayMetrics = combined.dateWiseMetrics[date];
        
        if (dayMetrics.sales > 0) {
            dayMetrics.acos = parseFloat(((dayMetrics.spend / dayMetrics.sales) * 100).toFixed(2));
            dayMetrics.roas = parseFloat((dayMetrics.sales / dayMetrics.spend).toFixed(2));
        }
        
        if (dayMetrics.impressions > 0) {
            dayMetrics.ctr = parseFloat(((dayMetrics.clicks / dayMetrics.impressions) * 100).toFixed(2));
        }
        
        if (dayMetrics.clicks > 0) {
            dayMetrics.cpc = parseFloat((dayMetrics.spend / dayMetrics.clicks).toFixed(2));
        }
    });

    // Convert dateWiseMetrics object to sorted array
    combined.dateWiseMetrics = Object.values(combined.dateWiseMetrics)
        .sort((a, b) => new Date(a.date) - new Date(b.date));

    return combined;
}

/**
 * Build one metrics payload per calendar day for DB storage (one document per metricDate).
 */
function buildDailyMetricsDocuments(reportResults, profileId) {
    const allDates = new Set();
    reportResults.forEach(({ metrics }) => {
        if (metrics?.dateWiseData && typeof metrics.dateWiseData === 'object') {
            Object.keys(metrics.dateWiseData).forEach((d) => allDates.add(d));
        }
    });

    const sortedDates = Array.from(allDates).sort((a, b) => a.localeCompare(b));
    const dailyDocs = [];

    for (const d of sortedDates) {
        const breakdown = emptyBreakdown();
        const processedSet = new Set();
        const summaries = emptySummaries();

        reportResults.forEach(({ campaignType, metrics, skipped }) => {
            if (skipped || !metrics) return;
            const mapped = CAMPAIGN_TYPE_MAP[campaignType];
            if (!mapped) return;

            const day = metrics.dateWiseData && metrics.dateWiseData[d];
            if (!day) return;

            processedSet.add(campaignType);
            breakdown[mapped] = {
                sales: day.sales || 0,
                // 14-day attributed sales: SP's sales14d; for SB/SD/ST processReportData already
                // falls back to their single `sales` figure.
                sales14d: day.sales14d || 0,
                spend: day.spend || 0,
                impressions: day.impressions || 0,
                clicks: day.clicks || 0,
                unitsSoldClicks1d: day.unitsSoldClicks1d || 0,
                purchases: day.purchases || 0,
                acos:
                    day.sales > 0
                        ? parseFloat(((day.spend / day.sales) * 100).toFixed(2))
                        : 0
            };

            const rowsForDay = (metrics.campaigns || []).filter((c) => c.date === d);
            summaries[mapped] = aggregateCampaignRows(rowsForDay);
        });

        dailyDocs.push({
            metricDate: d,
            profileId,
            dateRange: { startDate: d, endDate: d },
            // One formula for the fresh and the merged path — see summariseBreakdown.
            summary: summariseBreakdown(breakdown),
            campaignTypeBreakdown: breakdown,
            processedCampaignTypes: Array.from(processedSet),
            campaignSummaries: summaries,
            dateWiseMetrics: []
        });
    }

    return dailyDocs;
}

/** All campaign-type keys, i.e. what "we measured everything" means. */
const ALL_CAMPAIGN_TYPE_KEYS = Object.keys(CAMPAIGN_TYPES);

/**
 * Recompute a day's `summary` from its (possibly merged) breakdown.
 *
 * Used by buildDailyMetricsDocuments above AND by the merge/zeroing paths, so the fresh path and the
 * merged path can never disagree by a rounding step.
 */
function summariseBreakdown(breakdown) {
    const parts = Object.values(breakdown || {});
    const totalSales = parts.reduce((s, p) => s + (p?.sales || 0), 0);
    const totalSpend = parts.reduce((s, p) => s + (p?.spend || 0), 0);
    const totalImpressions = parts.reduce((s, p) => s + (p?.impressions || 0), 0);
    const totalClicks = parts.reduce((s, p) => s + (p?.clicks || 0), 0);
    const totalUnits = parts.reduce((s, p) => s + (p?.unitsSoldClicks1d || 0), 0);
    const totalSales14d = parts.reduce((s, p) => s + (p?.sales14d || 0), 0);
    const totalPurchases = parts.reduce((s, p) => s + (p?.purchases || 0), 0);
    return {
        totalSales,
        totalSales14d,
        totalSpend,
        totalImpressions,
        totalClicks,
        totalUnitsSoldClicks1d: totalUnits,
        // Orders on the default window. Never written before, so the PPC "orders" KPI read 0.
        totalPurchases,
        overallAcos: totalSales > 0 ? parseFloat(((totalSpend / totalSales) * 100).toFixed(2)) : 0,
        overallRoas: totalSpend > 0 ? parseFloat((totalSales / totalSpend).toFixed(2)) : 0,
        ctr: totalImpressions > 0 ? parseFloat(((totalClicks / totalImpressions) * 100).toFixed(2)) : 0,
        cpc: totalClicks > 0 ? parseFloat((totalSpend / totalClicks).toFixed(2)) : 0,
    };
}

/**
 * Overlay one day's freshly-measured campaign types onto whatever is already stored.
 *
 * WHY THIS EXISTS
 * `upsertMetricsForDate` writes a WHOLE-DOC `$set` (PPCMetricsModel.js:145, `...metricsData`), and
 * `buildDailyMetricsDocuments` starts every day from `emptyBreakdown()` and fills only the types it
 * actually has (`:793 if (skipped || !metrics) return;`). So writing a doc built from SP+SB while SD
 * FAILED overwrites the stored `sponsoredDisplay` figures with ZEROS — and zeroes SD's share of
 * totalSpend/totalSales/acos/roas with them. Ad spend silently under-reports for every affected day.
 *
 * `usableTypes` is what we MEASURED. The distinction that makes this correct is:
 *   - a type that is usable but empty  -> legitimately writes zeros (a real "no spend" day)
 *   - a type that FAILED               -> keeps whatever is already stored
 * Conflating those in either direction is a bug: treat failed-as-empty and you destroy real data
 * (today); treat empty-as-failed and stale rows survive forever and over-report spend.
 *
 * @param {object} freshDoc      one entry from buildDailyMetricsDocuments (without metricDate)
 * @param {object|null} existingDoc  what is currently stored for that date, if anything
 * @param {string[]} usableTypes CAMPAIGN_TYPES keys that were actually measured
 */
function mergeDailyMetricsDoc(freshDoc, existingDoc, usableTypes) {
    const usable = new Set(usableTypes || []);
    // Complete measurement: nothing to preserve, so this is exactly today's behaviour.
    if (ALL_CAMPAIGN_TYPE_KEYS.every((t) => usable.has(t))) return freshDoc;

    const breakdown = { ...(freshDoc.campaignTypeBreakdown || {}) };
    const summaries = { ...(freshDoc.campaignSummaries || {}) };
    const preserved = [];

    for (const type of ALL_CAMPAIGN_TYPE_KEYS) {
        if (usable.has(type)) continue;
        const mapped = CAMPAIGN_TYPE_MAP[type];
        if (!mapped) continue;
        // No existing doc -> the fresh zeros stand. Honest: we have never had data for this day.
        const priorBreakdown = existingDoc?.campaignTypeBreakdown?.[mapped];
        if (priorBreakdown) {
            breakdown[mapped] = priorBreakdown;
            preserved.push(type);
        }
        const priorSummary = existingDoc?.campaignSummaries?.[mapped];
        if (priorSummary) summaries[mapped] = priorSummary;
    }

    return {
        ...freshDoc,
        campaignTypeBreakdown: breakdown,
        campaignSummaries: summaries,
        // Recomputed from the MERGED breakdown, or the totals would still exclude the preserved types.
        summary: summariseBreakdown(breakdown),
        processedCampaignTypes: Array.from(new Set([
            ...(freshDoc.processedCampaignTypes || []),
            ...(existingDoc?.processedCampaignTypes || []).filter((t) => preserved.includes(t)),
        ])),
    };
}

/**
 * Write each day's doc, preserving campaign types that were not measured this run.
 *
 * Shared by the inline and async paths so both get the same protection. Reads the existing doc ONLY
 * when the write is partial, so the healthy case costs no extra query.
 *
 * @param {string[]} [usableTypes] defaults to every type, i.e. today's unguarded behaviour
 */
async function upsertDailyMetricsDocs(userIdStr, country, region, dailyDocs, usableTypes = ALL_CAMPAIGN_TYPE_KEYS) {
    const complete = ALL_CAMPAIGN_TYPE_KEYS.every((t) => (usableTypes || []).includes(t));
    let documentsSaved = 0;
    let savedRecord = null;

    for (const doc of dailyDocs) {
        const { metricDate, ...payload } = doc;
        let toWrite = payload;
        if (!complete) {
            const existing = await PPCMetrics.findByMetricDate(userIdStr, country, region, metricDate);
            toWrite = mergeDailyMetricsDoc(payload, existing, usableTypes);
        }
        savedRecord = await PPCMetrics.upsertMetricsForDate(userIdStr, country, region, metricDate, toWrite);
        documentsSaved += 1;
    }

    if (!complete) {
        const missing = ALL_CAMPAIGN_TYPE_KEYS.filter((t) => !(usableTypes || []).includes(t));
        logger.warn(
            `[GetPPCMetrics] PARTIAL save for ${country}-${region}: measured [${(usableTypes || []).join(', ') || 'none'}], ` +
            `preserved existing data for [${missing.join(', ')}] across ${documentsSaved} day(s). ` +
            `Those types' stored figures were kept rather than overwritten with zeros.`
        );
    }
    // savedRecord is returned so the inline caller's `recordId` field keeps its old value.
    return { documentsSaved, savedRecord };
}

/**
 * Write an all-zero document for each day in `window` that has no PPCMetrics document yet.
 *
 * WHY. buildDailyMetricsDocuments only creates documents for dates Amazon returned rows for, so a
 * genuine zero-spend day never got a document. The freshness sweeper treats "no document" as
 * "missing day" and re-enqueued a catch-up for it every tick until the BullMQ job dedup gave up.
 *
 * ONLY call this when every campaign type was MEASURED (succeeded or legitimately not available).
 * If any type FAILED we do not know the day was zero, and a zero document would hide a real gap.
 *
 * Accounts with no ads documents at all in the window are left alone, so an account that has never
 * advertised keeps showing "no data" instead of a wall of $0 days. Existing documents are never
 * touched — `$setOnInsert` semantics via the find-then-insert below.
 */
async function fillZeroSpendDays(userIdStr, country, region, profileId, window) {
    if (!window?.startDate || !window?.endDate || window.startDate > window.endDate) return { documentsSaved: 0 };

    const existing = await PPCMetrics.find({
        userId: String(userIdStr),
        country,
        region,
        metricDate: { $gte: window.startDate, $lte: window.endDate },
    }).select({ metricDate: 1, _id: 0 }).lean();
    if (!existing.length) return { documentsSaved: 0 };

    const present = new Set(existing.map((d) => d.metricDate));
    let documentsSaved = 0;
    for (let d = window.startDate; d <= window.endDate; d = addDaysToDateStr(d, 1)) {
        if (present.has(d)) continue;
        const breakdown = emptyBreakdown();
        await PPCMetrics.upsertMetricsForDate(String(userIdStr), country, region, d, {
            profileId,
            dateRange: { startDate: d, endDate: d },
            summary: summariseBreakdown(breakdown),
            campaignTypeBreakdown: breakdown,
            campaignSummaries: emptySummaries(),
            processedCampaignTypes: [],
            dateWiseMetrics: [],
        });
        documentsSaved += 1;
    }

    if (documentsSaved > 0) {
        logger.info(
            `[GetPPCMetrics] Wrote ${documentsSaved} zero-spend day(s) for ${country}-${region} ` +
            `in ${window.startDate}…${window.endDate}: every campaign type was measured and returned no rows.`
        );
    }
    return { documentsSaved };
}

/**
 * Main function to get PPC metrics
 * @param {string} accessToken - Amazon Ads access token
 * @param {string} profileId - Amazon Ads profile ID
 * @param {string} userId - User ID
 * @param {string} country - Country code
 * @param {string} region - Region (NA, EU, FE)
 * @param {string} refreshToken - Refresh token for token refresh
 * @param {string} startDate - Start date (YYYY-MM-DD) - optional, defaults to 30 days ago
 * @param {string} endDate - End date (YYYY-MM-DD) - optional, defaults to yesterday
 * @param {boolean} saveToDatabase - Whether to save the data to database - defaults to true
 */
async function getPPCMetrics(accessToken, profileId, userId, country, region, refreshToken = null, startDate = null, endDate = null, saveToDatabase = true) {
    logger.info(`🚀 [GetPPCMetrics] Starting PPC metrics fetch for user: ${userId}, country: ${country}, region: ${region}`);

    try {
        // Add a small delay to prevent rapid successive requests
        await new Promise(resolve => setTimeout(resolve, 1000));

        // Create token refresh callback
        const tokenRefreshCallback = refreshToken ? async () => {
            try {
                logger.debug('🔄 [GetPPCMetrics] Refreshing Amazon Ads token...');
                const newToken = await generateAdsAccessToken(refreshToken);
                if (newToken) {
                    logger.debug('✅ [GetPPCMetrics] Token refreshed successfully');
                    return newToken;
                } else {
                    throw new Error('Failed to generate new access token');
                }
            } catch (error) {
                logger.error('❌ [GetPPCMetrics] Token refresh failed:', error.message);
                throw error;
            }
        } : null;

        // Calculate dates if not provided: 30 days ending on the last SETTLED marketplace day.
        // Amazon Ads buckets report dates in the marketplace's timezone (Pacific for NA);
        // getAdsReportDateRange resolves it DST-correctly via utils/marketplaceTimezone and holds
        // back the day that just ended until its ads data has settled (ADS_SETTLE_HOURS).
        const defaultRange = getAdsReportDateRange(30, country);
        const calculatedEndDate = endDate || defaultRange.endDate;
        const calculatedStartDate = startDate || defaultRange.startDate;

        logger.info(`📅 [GetPPCMetrics] Date range: ${calculatedStartDate} to ${calculatedEndDate}`);

        // Central fetch step 4 (ESF_SHARED_ADS=shared): campaign types whose reports BidBison already has for every day
        // of the window are read from those reports; Amazon is asked only for the others.
        let campaignTypes = Object.keys(CAMPAIGN_TYPES);
        const sharedResults = [];
        if (SharedAds.mode() === 'shared' && userId) {
            const reader = sharedReader(accessToken, profileId, region);
            const left = [];
            for (const campaignType of campaignTypes) {
                const rows = await SharedAds.sharedRows(sharedArgs(campaignType, userId, profileId, calculatedStartDate, calculatedEndDate), reader);
                if (rows) sharedResults.push({ campaignType, skipped: false, metrics: await processReportData(rows, campaignType) });
                else left.push(campaignType);
            }
            if (sharedResults.length) logger.info(`[GetPPCMetrics] Used BidBison's reports for ${sharedResults.map((r) => r.campaignType).join(', ')}`);
            campaignTypes = left;
        }

        // Create reports for all campaign types in parallel
        const createReportPromises = campaignTypes.map(campaignType =>
            createReport(accessToken, profileId, region, campaignType, calculatedStartDate, calculatedEndDate, tokenRefreshCallback)
                .then(result => ({ campaignType, ...result }))
                .catch(error => {
                    logger.error(`❌ Error creating report for ${campaignType}:`, error.message);
                    // Tag auth-revoked errors so the aggregate logic at the end
                    // of this function can surface them as a real failure rather
                    // than silently logging $0 success. Other errors (legit
                    // 400/404 "not enabled", transient network blips) keep the
                    // existing "skipped, treat as zeroes" behaviour so partial
                    // data is still preserved across campaign types.
                    return {
                        campaignType,
                        reportId: null,
                        skipped: true,
                        error: error.message,
                        authRevoked: isAuthRevokedError(error)
                    };
                })
        );

        const reportCreationResults = await Promise.all(createReportPromises);
        logger.info(`📝 [GetPPCMetrics] Created ${reportCreationResults.filter(r => r.reportId).length} reports`);

        // Wait for reports and download data
        const reportResults = [...sharedResults];
        let currentToken = accessToken;

        for (const reportResult of reportCreationResults) {
            if (reportResult.skipped || !reportResult.reportId) {
                reportResults.push({
                    campaignType: reportResult.campaignType,
                    skipped: true,
                    // Carry the auth-revoked flag forward from createReport's
                    // .catch so the aggregate check at the end of the function
                    // can detect "every campaign type had its profile rejected".
                    authRevoked: reportResult.authRevoked === true,
                    error: reportResult.error,
                    metrics: { totalSales: 0, totalSpend: 0, totalImpressions: 0, totalClicks: 0, totalUnitsSoldClicks1d: 0, dateWiseData: {}, campaigns: [] }
                });
                continue;
            }

            // Update current token if it was refreshed during report creation
            if (reportResult.currentAccessToken) {
                currentToken = reportResult.currentAccessToken;
            }

            try {
                // Check report status
                const reportStatus = await checkReportStatus(
                    reportResult.reportId, 
                    currentToken, 
                    profileId, 
                    region, 
                    tokenRefreshCallback
                );

                if (reportStatus.status === 'COMPLETED') {
                    // Update token if refreshed during status check
                    if (reportStatus.finalAccessToken) {
                        currentToken = reportStatus.finalAccessToken;
                    }

                    // Download report data
                    const reportData = await downloadReportData(
                        reportStatus.location, 
                        currentToken, 
                        profileId, 
                        tokenRefreshCallback
                    );

                    // Process the report data
                    const metrics = await processReportData(reportData, reportResult.campaignType);
                    await SharedAds.compareWithShared(sharedArgs(reportResult.campaignType, userId, profileId, calculatedStartDate, calculatedEndDate),
                        reportData, sharedReader(currentToken, profileId, region));
                    
                    reportResults.push({
                        campaignType: reportResult.campaignType,
                        skipped: false,
                        metrics: metrics
                    });
                } else {
                    logger.error(`❌ [GetPPCMetrics] Report failed for ${reportResult.campaignType}`);
                    reportResults.push({ 
                        campaignType: reportResult.campaignType, 
                        skipped: true,
                        error: reportStatus.error,
                        metrics: { totalSales: 0, totalSpend: 0, totalImpressions: 0, totalClicks: 0, totalUnitsSoldClicks1d: 0, dateWiseData: {}, campaigns: [] }
                    });
                }
            } catch (error) {
                logger.error(`❌ [GetPPCMetrics] Error processing ${reportResult.campaignType}:`, error.message);
                reportResults.push({
                    campaignType: reportResult.campaignType,
                    skipped: true,
                    error: error.message,
                    authRevoked: isAuthRevokedError(error),
                    metrics: { totalSales: 0, totalSpend: 0, totalImpressions: 0, totalClicks: 0, totalUnitsSoldClicks1d: 0, dateWiseData: {}, campaigns: [] }
                });
            }
        }

        // ─────────────────────────────────────────────────────────────
        // Auth-revoked aggregate check
        //
        // If EVERY campaign-type report failed with a 401 "does not have
        // access to profile" error, the seller's Amazon Ads advertiser
        // permission has been revoked upstream. Without this throw the
        // function would silently log "$0 sales / $0 spend / Saved 0
        // documents" and return success — the phase wrapper would then
        // mark the run as succeeded, lastDailyUpdate would stamp, and
        // the same broken account would silently waste a slot every
        // day forever.
        //
        // We only escalate when EVERY result is auth-revoked. Partial
        // failures (e.g. one campaign type 401-revoked, others fetched
        // fine) still use the existing "skipped, count zero" behaviour
        // so legitimate partial data is preserved.
        //
        // Throwing here propagates up through the outer try/catch
        // (re-thrown at the catch block below) → the wrapper in
        // fetchScheduledApiData marks `success: false` for this service
        // → AdsPhase's `anyAdsSucceeded` becomes false if no other ads
        // service succeeded → A.3 finalize gate skips
        // markDailyUpdateComplete → the cron retries (up to the
        // per-account daily cap), then caps out. Honest signal end-to-end.
        const everyResultAuthRevoked =
            reportResults.length > 0 &&
            reportResults.every(r => r && r.authRevoked === true);
        if (everyResultAuthRevoked) {
            const sampleError = reportResults.find(r => r && r.error)?.error || '(no error message captured)';
            const err = new Error(
                `Amazon Ads profile permission revoked for user ${userId} (${country}-${region}). ` +
                `All ${reportResults.length} campaign-type reports returned 401. ` +
                `The seller needs to re-authorize Amazon Ads. Sample upstream error: ${sampleError}`
            );
            err.authRevoked = true;
            throw err;
        }

        // Combine all metrics
        const combinedMetrics = combineMetrics(reportResults, calculatedStartDate, calculatedEndDate);

        // Save one document per calendar day
        let savedRecord = null;
        let documentsSaved = 0;
        if (saveToDatabase) {
            try {
                const dailyDocs = buildDailyMetricsDocuments(reportResults, profileId);
                const userIdStr = userId?.toString() || userId;
                logger.info(`💾 [GetPPCMetrics] Saving ${dailyDocs.length} per-day metric documents...`);

                // Which campaign types we actually MEASURED this run. `skipped` with NO `error` is
                // createReport's documented 400/404 "campaign type not available for this seller"
                // case (:246-249) — a legitimate zero. `skipped` WITH an `error` is a genuine
                // failure, and its stored figures must be preserved rather than overwritten with the
                // zeros buildDailyMetricsDocuments filled in.
                const usableTypes = reportResults
                    .filter((r) => !r.skipped || !r.error)
                    .map((r) => r.campaignType)
                    .filter(Boolean);

                ({ documentsSaved, savedRecord } = await upsertDailyMetricsDocs(userIdStr, country, region, dailyDocs, usableTypes));

                // Every type measured -> any day still without a document was a real zero-spend day.
                if (ALL_CAMPAIGN_TYPE_KEYS.every((t) => usableTypes.includes(t))) {
                    const filled = await fillZeroSpendDays(userIdStr, country, region, profileId, {
                        startDate: calculatedStartDate,
                        endDate: calculatedEndDate,
                    });
                    documentsSaved += filled.documentsSaved;
                }

                logger.info(
                    `✅ [GetPPCMetrics] Saved ${documentsSaved} daily PPC metric document(s). Last ID: ${savedRecord?._id}`
                );
            } catch (saveError) {
                logger.error(`⚠️ [GetPPCMetrics] Failed to save metrics to database:`, saveError.message);
            }
        }

        return {
            success: true,
            message: 'PPC metrics fetched successfully',
            data: combinedMetrics,
            metadata: {
                userId: userId,
                country: country,
                region: region,
                profileId: profileId,
                processedAt: new Date().toISOString(),
                savedToDatabase: documentsSaved > 0,
                documentsSaved,
                recordId: savedRecord?._id?.toString() || null
            }
        };

    } catch (error) {
        logger.error('❌ [GetPPCMetrics] Error:', error.message);
        
        if (error.message.includes('425')) {
            throw new Error('Duplicate request detected by Amazon Ads API. Please wait a moment before retrying.');
        }
        
        throw error;
    }
}

// ============================================================================
// P8: Non-blocking (async) report adapters for the ADS phase.
//
// These split the inline create→poll→download of getPPCMetrics() (above, UNCHANGED
// and still the fallback) into pieces the asyncReportEngine can drive across BullMQ
// delayed jobs, so the worker is NOT held during Amazon's report generation:
//   - buildPpcMetricsSpecs(): one spec per campaign type; each spec's submit() CREATES
//     a report, checkStatusOnce() does ONE status GET (no loop), finalize() downloads
//     + processes ONE report and returns its metrics (no save).
//   - savePpcMetricsFromResults(): merges all campaign types into per-day docs and
//     upserts them — called once by the phase after every report is terminal.
//
// NOTE: the create/download/process internals (createReport, downloadReportData,
// processReportData, buildDailyMetricsDocuments) are reused verbatim, so the DATA
// produced is identical to the inline path — only the orchestration/timing differs.
// These functions are Amazon-facing and must be validated in staging.
// ============================================================================

// Central fetch step 4: what SellerQI asks BidBison for, and how it reads BidBison's reports from Amazon (same Ads app).
function sharedArgs(campaignType, userId, profileId, from, to) {
    const config = CAMPAIGN_TYPES[campaignType];
    return { userId, profileId, adProduct: config.adProduct, reportTypeId: config.reportTypeId, columns: config.columns, from, to };
}
function sharedReader(accessToken, profileId, region) {
    return {
        status: (reportId) => checkPpcReportStatusOnce(reportId, accessToken, profileId, region),
        download: (location) => downloadReportData(location, accessToken, profileId, null),
    };
}
// Rows read from BidBison's reports at submit time, kept for finalize (same process, at most an hour).
const SHARED_HANDLE = 'shared-ads:';
const sharedRowsCache = new Map();
const SHARED_CACHE_MS = 3_600_000;
function keepSharedRows(rows) {
    const now = Date.now();
    for (const [k, v] of sharedRowsCache) if (v.at < now - SHARED_CACHE_MS) sharedRowsCache.delete(k);
    const id = `${SHARED_HANDLE}${now.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    sharedRowsCache.set(id, { rows, at: now });
    return id;
}

const ZERO_METRICS = { totalSales: 0, totalSpend: 0, totalImpressions: 0, totalClicks: 0, totalUnitsSoldClicks1d: 0, dateWiseData: {}, campaigns: [] };

// Default 30-day marketplace-local range ending on the last settled day (identical logic to getPPCMetrics).
function _ppcDefaultDateRange(country) {
    return getAdsReportDateRange(30, country);
}

// Single-shot status check (no polling loop). Returns:
//   'PROCESSING' | { ready:true, handle:{location} } | { failed:true, note }
async function checkPpcReportStatusOnce(reportId, accessToken, profileId, region) {
    const baseUri = BASE_URIS[region];
    if (!baseUri) throw new Error(`Invalid region: ${region}`);
    const url = `${baseUri}/reporting/reports/${reportId}`;
    const headers = {
        'Authorization': `Bearer ${accessToken}`,
        'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
        'Amazon-Advertising-API-Scope': profileId,
        'Content-Type': 'application/vnd.createasyncreportrequest.v3+json'
    };
    const response = await axios.get(url, { headers, timeout: PPC_REQUEST_TIMEOUT_MS });
    const status = response.data.status;
    const location = response.data.url;
    if (status === 'COMPLETED') return { ready: true, handle: { location } };
    if (status === 'FAILURE') return { failed: true, note: 'report generation failed' };
    return 'PROCESSING'; // PENDING/PROCESSING → re-checked next tick
}

/**
 * Download, process, and PERSIST one campaign type's report.
 *
 * WHY THIS SAVES INSTEAD OF RETURNING THE DATA. This used to return
 * `{ empty, result: metrics }`, and the engine stashed `result` on the AsyncReportRequest row so
 * a later `saveFromRows` could combine SP/SB/SD. `metrics.campaigns` holds one entry per campaign
 * PER DAY across the whole 31-day window, so that row grew without bound: measured 2026-08-21,
 * ppcMetricsAggregated rows reached 10.00MB and the write then failed outright with
 * ERR_OUT_OF_RANGE past MongoDB's 16MB ceiling — discarding the report it had just fetched, on
 * every run, for the largest account.
 *
 * Saving per type here is safe because the per-day merge already supports partial writes:
 * `mergeDailyMetricsDoc` preserves the campaign types NOT named in `usableTypes`, and recomputes
 * `summary` from the MERGED breakdown, so three single-type saves compose into the same document
 * three combined ones did.
 */
async function finalizePpcReport(handle, accessToken, profileId, campaignType, { userId, country, region, startDate, endDate } = {}) {
    let reportData;
    if (handle?.shared) {
        // Read from BidBison's reports at submit time; if this process no longer holds them, read them again.
        reportData = sharedRowsCache.get(handle.shared)?.rows
            || await SharedAds.sharedRows(sharedArgs(campaignType, userId, profileId, startDate, endDate), sharedReader(accessToken, profileId, region));
        sharedRowsCache.delete(handle.shared);
        if (!reportData) throw new Error("BidBison's Ads report could not be read again; the next run asks Amazon");
    } else {
        reportData = await downloadReportData(handle.location, accessToken, profileId, null);
        if (startDate && endDate) {
            await SharedAds.compareWithShared(sharedArgs(campaignType, userId, profileId, startDate, endDate), reportData, sharedReader(accessToken, profileId, region));
        }
    }
    const metrics = await processReportData(reportData, campaignType);
    const empty = !metrics || ((metrics.campaigns || []).length === 0 && Object.keys(metrics.dateWiseData || {}).length === 0);

    // Persist this type alone. `usable: true` because the report ran: an empty result is a real
    // measured zero for this type, which is exactly what NO_DATA means downstream.
    if (userId && country && region) {
        await savePpcMetricsFromResults(userId, country, region, profileId, [
            { campaignType, metrics: metrics || ZERO_METRICS, usable: true },
        ]);
    }

    // No `result`: the engine deliberately persists nothing but status. See asyncReportEngine.js.
    return { empty };
}

/**
 * Write measured zeros for campaign types whose report ran but produced nothing.
 *
 * WHY THIS IS SEPARATE. A type can reach NO_DATA without `finalize` ever running — `submit`
 * returning null (e.g. the type is not enabled on the account) makes the engine mark the row
 * NO_DATA directly. Before this change `saveFromRows` covered that case, because it saw every
 * row's status at the end and wrote zeros for the measured-but-empty types. With saving moved
 * into finalize, those types would instead keep their previously-stored figures forever — the
 * precise bug the FAILED-vs-NO_DATA distinction was introduced to fix. So the zeroing survives
 * here, needing only statuses and the report window, never the report data.
 *
 * Scoped to days that ALREADY have a document, which is the same set the combined save used to
 * touch (the days the successful types supplied). It never invents a day.
 */
async function zeroUnmeasuredTypesForWindow(userIdStr, country, region, campaignTypes, window) {
    if (!campaignTypes.length || !window?.startDate || !window?.endDate) return { documentsSaved: 0 };

    const existing = await PPCMetrics.find({
        userId: String(userIdStr),
        country,
        region,
        metricDate: { $gte: window.startDate, $lte: window.endDate },
    }).lean();
    if (!existing.length) return { documentsSaved: 0 };

    const mappedTypes = campaignTypes.map((t) => CAMPAIGN_TYPE_MAP[t]).filter(Boolean);
    let documentsSaved = 0;

    for (const doc of existing) {
        const breakdown = { ...(doc.campaignTypeBreakdown || {}) };
        let changed = false;
        for (const mapped of mappedTypes) {
            const prior = breakdown[mapped];
            // Already zero => nothing to write. Avoids rewriting every day on every run.
            if (prior && (prior.sales || prior.spend || prior.impressions || prior.clicks || prior.unitsSoldClicks1d)) {
                breakdown[mapped] = emptyTypeBreakdown();
                changed = true;
            }
        }
        if (!changed) continue;

        const summaries = { ...(doc.campaignSummaries || {}) };
        for (const mapped of mappedTypes) summaries[mapped] = [];

        await PPCMetrics.upsertMetricsForDate(String(userIdStr), country, region, doc.metricDate, {
            profileId: doc.profileId,
            dateRange: doc.dateRange || { startDate: doc.metricDate, endDate: doc.metricDate },
            campaignTypeBreakdown: breakdown,
            campaignSummaries: summaries,
            // Recomputed from the zeroed breakdown, same rule as mergeDailyMetricsDoc.
            summary: summariseBreakdown(breakdown),
            processedCampaignTypes: (doc.processedCampaignTypes || []).filter((t) => !campaignTypes.includes(t)),
            dateWiseMetrics: [],
        });
        documentsSaved += 1;
    }

    if (documentsSaved > 0) {
        logger.info(
            `[GetPPCMetrics] Zeroed [${campaignTypes.join(', ')}] across ${documentsSaved} day(s) for ` +
            `${country}-${region}: the report(s) ran and returned no spend.`
        );
    }
    return { documentsSaved };
}

// Build one asyncReportEngine spec per campaign type. Each spec is a closure that
// binds the fresh per-tick access token (so no in-process token-refresh loop needed).
function buildPpcMetricsSpecs({ userId, country, accessToken, profileId, region, marketplaceId = '', startDate = null, endDate = null }) {
    const range = (startDate && endDate) ? { startDate, endDate } : _ppcDefaultDateRange(country);
    return Object.keys(CAMPAIGN_TYPES).map((campaignType) => ({
        service: 'ppcMetricsAggregated',
        paramsKey: campaignType,
        params: { campaignType, startDate: range.startDate, endDate: range.endDate },
        marketplaceId,
        submit: async () => {
            if (SharedAds.mode() === 'shared' && userId) {
                const rows = await SharedAds.sharedRows(sharedArgs(campaignType, userId, profileId, range.startDate, range.endDate), sharedReader(accessToken, profileId, region));
                if (rows) return keepSharedRows(rows);
            }
            try {
                const r = await createReport(accessToken, profileId, region, campaignType, range.startDate, range.endDate, null);
                return (r && r.reportId) ? r.reportId : null; // null → engine marks NO_DATA (e.g. type not enabled)
            } catch (err) {
                // Tag structurally so the flag survives onto the row — the same escalation the inline
                // path performs at :1164-1178. Relying on the persisted `note` instead would be
                // fragile: it is bounded by describeError's cap.
                if (isAuthRevokedError(err)) err.authRevoked = true;
                throw err;
            }
        },
        checkStatusOnce: (reportId) => (String(reportId).startsWith(SHARED_HANDLE)
            ? Promise.resolve({ ready: true, handle: { shared: String(reportId) } })
            : checkPpcReportStatusOnce(reportId, accessToken, profileId, region)),
        finalize: async (handle) => {
            try {
                return await finalizePpcReport(handle, accessToken, profileId, campaignType, { userId, country, region, startDate: range.startDate, endDate: range.endDate });
            } catch (err) {
                if (isAuthRevokedError(err)) err.authRevoked = true;
                throw err;
            }
        },
    }));
}

// Combine per-campaign-type results (read back from the AsyncReportRequest rows) into
// per-day documents and upsert them. `perTypeResults`: [{ campaignType, metrics }].
async function savePpcMetricsFromResults(userId, country, region, profileId, perTypeResults) {
    const reportResults = perTypeResults.map((r) => ({
        campaignType: r.campaignType,
        skipped: !r.metrics,
        metrics: r.metrics || ZERO_METRICS,
    }));
    const dailyDocs = buildDailyMetricsDocuments(reportResults, profileId);
    const userIdStr = userId?.toString() || userId;

    // Which types we actually MEASURED, as opposed to which returned rows. A caller that does not
    // supply `usable` falls back to "has metrics", which is the old behaviour for anything that
    // cannot tell the difference.
    const usableTypes = perTypeResults
        .filter((r) => (r.usable !== undefined ? r.usable : !!r.metrics))
        .map((r) => r.campaignType)
        .filter(Boolean);

    const { documentsSaved } = await upsertDailyMetricsDocs(userIdStr, country, region, dailyDocs, usableTypes);
    logger.info(`✅ [GetPPCMetrics:async] Saved ${documentsSaved} daily PPC metric document(s)`);
    return { documentsSaved };
}

/**
 * Uniform adapter contract used by the ADS phase registry (see executeScheduledAdsPhaseAsync).
 *
 * This no longer saves report data — each report persists itself in `finalize`, so by the time
 * this runs every DONE type is already stored. What is left is the one case finalize cannot
 * cover: a type that reached NO_DATA WITHOUT finalize running (`submit` returned null because
 * the type is not enabled on the account). Its stored figures must be zeroed, or an account that
 * stops running Sponsored Brands would keep showing its old Sponsored Brands numbers forever.
 *
 * FAILED is deliberately excluded: a failure means we do not know the true value, so the stored
 * figures are preserved rather than zeroed. Collapsing NO_DATA and FAILED together is the exact
 * bug that used to let a failed report wipe real data.
 *
 * Reads only `status` and `params` — never report data, which is why nothing has to be stashed on
 * the tracking row any more.
 */
async function savePpcMetricsFromRows(userId, country, region, profileId, rows) {
    // Every row of a run carries the same window; take it from the first row that has one.
    const withWindow = (rows || []).find((r) => r.params?.startDate && r.params?.endDate);
    const window = withWindow
        ? { startDate: withWindow.params.startDate, endDate: withWindow.params.endDate }
        : null;

    const noDataTypes = (rows || [])
        .filter((r) => r.status === 'NO_DATA')
        .map((r) => r.params?.campaignType)
        .filter(Boolean);

    let documentsSaved = 0;
    if (noDataTypes.length > 0) {
        ({ documentsSaved } = await zeroUnmeasuredTypesForWindow(userId, country, region, noDataTypes, window));
    }

    // Every campaign type measured (DONE or NO_DATA, none FAILED) -> fill real zero-spend days.
    const measuredTypes = new Set((rows || [])
        .filter((r) => r.status === 'DONE' || r.status === 'NO_DATA')
        .map((r) => r.params?.campaignType)
        .filter(Boolean));
    if (ALL_CAMPAIGN_TYPE_KEYS.every((t) => measuredTypes.has(t))) {
        const filled = await fillZeroSpendDays(userId?.toString() || userId, country, region, profileId, window);
        documentsSaved += filled.documentsSaved;
    }

    return { documentsSaved };
}

module.exports = {
    getPPCMetrics,
    CAMPAIGN_TYPES,
    BASE_URIS,
    // P8 async adapters (see block above)
    buildPpcMetricsSpecs,
    savePpcMetricsFromResults,
    zeroUnmeasuredTypesForWindow,
    fillZeroSpendDays,
    // The async path's only route to Mongo for this service, so it is worth driving directly in tests
    // rather than only through the adsAsync registry object below.
    savePpcMetricsFromRows,
    checkPpcReportStatusOnce,
    finalizePpcReport,
    // Partial-save protection. Exported for tests: the whole point is that a campaign type which
    // FAILED keeps its stored figures instead of being overwritten with the zeros
    // buildDailyMetricsDocuments fills in, and that is only provable by driving these directly.
    buildDailyMetricsDocuments,
    mergeDailyMetricsDoc,
    // Central fetch step 3: Platform/OwnerAds.js builds the same daily documents from Bid Bison's stored rows.
    processReportData,
    emptyBreakdown,
    emptySummaries,
    CAMPAIGN_TYPE_MAP,
    ALL_CAMPAIGN_TYPE_KEYS,
    upsertDailyMetricsDocs,
    summariseBreakdown,
    // The canonical revocation matcher — deliberately ONE definition. Its precision is the whole
    // point (see its docblock: it must not false-positive on a transient token blip), so a second
    // copy elsewhere would be free to drift into either a false alarm or a missed revocation.
    isAuthRevokedError,
    // Uniform registry contract
    adsAsync: {
        serviceName: 'ppcMetricsAggregated',
        // Accepts the full buildArgs incl. optional startDate/endDate (catch-up passes a
        // single date); buildPpcMetricsSpecs ignores the fields it doesn't need.
        buildSpecs: buildPpcMetricsSpecs,
        saveFromRows: savePpcMetricsFromRows,
    },
};