const axios = require('axios');
const zlib = require('zlib');
const { promisify } = require('util');
const mongoose = require('mongoose');
const adsKeywordsPerformanceModel = require('../../models/amazon-ads/adsKeywordsPerformanceModel');
const gunzip = promisify(zlib.gunzip);
const { generateAdsAccessToken } = require('./GenerateToken.js');
const { toYyyyMmDd } = require('../../utils/metricDateKey.js');
const { resolveReportDateRange } = require('../../utils/reportDateRange.js');
const logger = require('../../utils/Logger');
const SharedAds = require('../Platform/SharedAds.js');
const SHARED_COLUMNS = ["date","keywordId","keyword","campaignName","adGroupName","matchType","impressions","clicks","cost","sales7d","purchases7d","unitsSoldClicks7d","campaignId","adGroupId","adKeywordStatus"];

/**
 * Keyword performance report → `adsKeywordsPerformance` (per-day upsert via metricDate).
 * Same stored rows back Campaign Audit **Wasted spend** and **Top performing** tabs (read path merges days).
 */
function mapKeywordPerformanceRow(row) {
    const dateRaw = row.date != null ? String(row.date) : '';
    const metricDay = toYyyyMmDd(dateRaw) || dateRaw.substring(0, 10) || null;
    return {
        date: metricDay,
        keywordId: Number(row.keywordId) || 0,
        // Legacy field name — the value is 7-day attributed sales. `sales7d` is the same value under
        // its real name; new readers should use it (see adsKeywordsPerformanceModel).
        attributedSales30d: parseFloat(row.sales7d) || 0,
        sales7d: parseFloat(row.sales7d) || 0,
        cost: parseFloat(row.cost) || 0,
        adGroupName: String(row.adGroupName || ''),
        matchType: String(row.matchType || ''),
        campaignId: Number(row.campaignId) || 0,
        clicks: parseInt(row.clicks, 10) || 0,
        impressions: parseInt(row.impressions, 10) || 0,
        keyword: String(row.keyword || ''),
        campaignName: String(row.campaignName || ''),
        adGroupId: Number(row.adGroupId) || 0,
        adKeywordStatus: row.adKeywordStatus != null ? String(row.adKeywordStatus) : undefined
    };
}

// Analyze raw buffer (for debugging)
function analyzeRawData(data) {
    const analysis = {
        length: data.length,
        isGzipped: false,
        isPrintable: true,
        firstBytes: [],
        sample: ''
    };

    for (let i = 0; i < Math.min(10, data.length); i++) {
        analysis.firstBytes.push(data[i]);
    }

    if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) {
        analysis.isGzipped = true;
    }

    let nonPrintableCount = 0;
    for (let i = 0; i < Math.min(100, data.length); i++) {
        if (data[i] < 32 || data[i] > 126) {
            nonPrintableCount++;
        }
    }
    analysis.isPrintable = nonPrintableCount < 20;

    try {
        analysis.sample = data.toString('utf-8', 0, Math.min(200, data.length));
    } catch (e) {
        analysis.sample = 'Unable to convert to string';
    }

    return analysis;
}

// Region base URIs
// Hard ceiling on report-status polling so a report wedged in PENDING/PROCESSING
// can't poll forever and hang the phase. At the cap we return FAILURE.
// Amazon publishes no hard SLA for v3 report generation; large reports can
// legitimately take a few hours. Default ceiling ~4h (one poll per 60s); tune
// via ADS_REPORT_MAX_POLL_ATTEMPTS without a redeploy.
const MAX_POLL_ATTEMPTS = parseInt(process.env.ADS_REPORT_MAX_POLL_ATTEMPTS || '240', 10);

const BASE_URIS = {
    'NA': 'https://advertising-api.amazon.com',
    'EU': 'https://advertising-api-eu.amazon.com',
    'FE': 'https://advertising-api-fe.amazon.com'
};

// Create keyword report
async function getKeywordReportId(accessToken, profileId, startDate, endDate, region, tokenRefreshCallback = null) {
    let currentAccessToken = accessToken;
    let hasRetried = false;

    while (true) {
        try {
            const baseUri = BASE_URIS[region];
            if (!baseUri) {
                throw new Error(`Invalid region: ${region}`);
            }

            const url = `${baseUri}/reporting/reports`;

            const headers = {
                'Authorization': `Bearer ${currentAccessToken}`,
                'Amazon-Advertising-API-Scope': profileId,
                'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
                'Content-Type': 'application/vnd.createasyncreportrequest.v3+json'
            };

            const body = {
                name: "Keyword Performance for Wasted Spend Analysis",
                startDate,
                endDate,
                configuration: {
                    adProduct: "SPONSORED_PRODUCTS",
                    reportTypeId: "spKeywords",
                    timeUnit: "DAILY",
                    format: "GZIP_JSON",
                    groupBy: ["adGroup"],
                    columns: [
                        "date",
                        "keywordId",
                        "keyword",
                        "campaignName",
                        "adGroupName",
                        "matchType",
                        "impressions",
                        "clicks",
                        "cost",
                        "sales7d",
                        "purchases7d",
                        "unitsSoldClicks7d",
                        "campaignId",
                        "adGroupId",
                        "adKeywordStatus"
                    ]
                }
            };

            const response = await axios.post(url, body, { headers });
            
            // Return the response data with the current token
            return { ...response.data, currentAccessToken };
            
        } catch (error) {
            // Handle 401 Unauthorized - refresh token and retry once
            if (error.response && error.response.status === 401 && !hasRetried && tokenRefreshCallback) {
                logger.debug(`⚠️ [GetWastedSpendKeywords] Token expired during getKeywordReportId, refreshing token...`);
                hasRetried = true;
                try {
                    const newToken = await tokenRefreshCallback();
                    if (newToken) {
                        currentAccessToken = newToken;
                        logger.debug(`✅ [GetWastedSpendKeywords] Token refreshed successfully, retrying getKeywordReportId...`);
                        continue;
                    } else {
                        throw new Error('Token refresh callback returned null/undefined');
                    }
                } catch (refreshError) {
                    logger.error('❌ [GetWastedSpendKeywords] Failed to refresh token:', refreshError.message);
                    throw new Error(`Token refresh failed: ${refreshError.message}`);
                }
            }

            if (error.response) {
                logger.error(`[GetWastedSpendKeywords] API error during getKeywordReportId: status ${error.response.status}`);
                // Preserve the original error structure for TokenManager to detect 401s
                const enhancedError = new Error(`Amazon Ads API Error: ${error.response.status} - ${JSON.stringify(error.response.data)}`);
                enhancedError.response = error.response;
                enhancedError.status = error.response.status;
                enhancedError.statusCode = error.response.status;
                throw enhancedError;
            } else if (error.request) {
                throw new Error('No response received from Amazon Ads API');
            } else {
                throw error;
            }
        }
    }
}

// Check report status with token refresh support
async function checkReportStatus(reportId, accessToken, profileId, region, tokenRefreshCallback) {
    const baseUri = BASE_URIS[region];
    if (!baseUri) {
        throw new Error(`Invalid region: ${region}`);
    }

    const url = `${baseUri}/reporting/reports/${reportId}`;
    let currentAccessToken = accessToken; // Use a mutable token variable
    let attempts = 0;

    while (true) {
        try {
            // Set up headers with current token
            const headers = {
                'Authorization': `Bearer ${currentAccessToken}`,
                'Amazon-Advertising-API-Scope': profileId,
                'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
                'Content-Type': 'application/json'
            };
            
            const response = await axios.get(url, { headers });
            const data = response.data;
            const status = data.status;

            // console.log(`Report ${reportId} status: ${status} (attempt ${attempts + 1})`);

            if (status === 'COMPLETED') {
                return { status: 'SUCCESS', location:data.url, reportId, finalAccessToken: currentAccessToken };
            } else if (status === 'FAILED') {
                return { status: 'FAILURE', reportId, error: 'Report generation failed' };
            } else if (status === 'PENDING' || status === 'PROCESSING') {
                if (attempts >= MAX_POLL_ATTEMPTS) {
                    logger.error(`❌ [GetWastedSpendKeywords] Report ${reportId} stuck in ${status} after ${attempts} polls (~${attempts} min); giving up`);
                    return { status: 'FAILURE', reportId, error: `Report timed out after ${attempts} polls while ${status}` };
                }
                attempts++;
                logger.debug(`⏳ [GetWastedSpendKeywords] Report still ${status}, waiting 60 seconds... (attempt ${attempts})`);
                await new Promise(res => setTimeout(res, 60000));
            } else {
                throw new Error(`Unknown report status: ${status}. Expected one of: COMPLETED, FAILED, PENDING, PROCESSING`);
            }
        } catch (error) {
            // Handle 401 Unauthorized - refresh token and continue polling
            if (error.response && error.response.status === 401) {
                logger.debug(`⚠️ Token expired during polling (attempt ${attempts + 1}), refreshing token...`);

                if (tokenRefreshCallback) {
                    try {
                        // Get a fresh token using the callback
                        const newToken = await tokenRefreshCallback();
                        if (newToken) {
                            currentAccessToken = newToken;
                            logger.debug(`✅ Token refreshed successfully, continuing to poll report ${reportId}`);
                            // Continue the loop with the new token
                            continue;
                        } else {
                            throw new Error('Token refresh callback returned null/undefined');
                        }
                    } catch (refreshError) {
                        logger.error('❌ Failed to refresh token during polling:', refreshError.message);
                        throw new Error(`Token refresh failed during polling: ${refreshError.message}`);
                    }
                } else {
                    // No token refresh callback provided, throw the error
                    throw new Error('Token expired during polling and no refresh callback provided');
                }
            } else if (error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT') {
                attempts++;
                logger.warn(`Network error, retrying... (attempt ${attempts})`);
                await new Promise(res => setTimeout(res, 60000));
            } else if (error.response) {
                logger.error(`[GetWastedSpendKeywords] API error checking report status: status ${error.response.status}`);
                // Preserve the original error structure for TokenManager to detect 401s
                const enhancedError = new Error(`Amazon Ads API Error: ${error.response.status} - ${JSON.stringify(error.response.data)}`);
                enhancedError.response = error.response;
                enhancedError.status = error.response.status;
                enhancedError.statusCode = error.response.status;
                throw enhancedError;
            } else {
                throw error;
            }
        }
    }
}

// Download and parse report data
async function downloadReportData(location, accessToken, profileId, tokenRefreshCallback = null) {
    if (SharedAds.isShared(location)) return SharedAds.takeRows(location, accessToken);
    let currentAccessToken = accessToken;
    let hasRetried = false;

    while (true) {
        try {
            const response = await axios.get(location, {
                responseType: 'arraybuffer',
                decompress: false
            });

            const inflatedBuffer = await gunzip(response.data);
            response.data = null; // free the compressed buffer ASAP
            const payloadText = inflatedBuffer.toString('utf8');
            const reportJson = JSON.parse(payloadText);
            // payloadText no longer needed — let GC reclaim it before returning

            // console.log('Successfully downloaded report:', {
            //     totalRows: reportJson.metadata?.totalRows ?? reportJson.length
            // });

            return reportJson;
        } catch (err) {
            // Handle 401 Unauthorized - refresh token and retry once
            if (err.response && err.response.status === 401 && !hasRetried && tokenRefreshCallback) {
                logger.debug(`⚠️ [GetWastedSpendKeywords] Token expired during download, refreshing token...`);
                hasRetried = true;
                try {
                    const newToken = await tokenRefreshCallback();
                    if (newToken) {
                        currentAccessToken = newToken;
                        logger.debug(`✅ [GetWastedSpendKeywords] Token refreshed successfully, retrying download...`);
                        continue;
                    } else {
                        throw new Error('Token refresh callback returned null/undefined');
                    }
                } catch (refreshError) {
                    logger.error('❌ [GetWastedSpendKeywords] Failed to refresh token during download:', refreshError.message);
                    throw new Error(`Token refresh failed during download: ${refreshError.message}`);
                }
            }

            if (err.response) {
                logger.error(`[GetWastedSpendKeywords] Download failed: status ${err.response.status}`);
                throw new Error(`Download failed: ${err.response.status} ${err.response.statusText}`);
            }
            logger.error('[GetWastedSpendKeywords] Download error:', err.message);
            throw err;
        }
    }
}

// Orchestrator function
// `options.startDate` / `options.endDate` (YYYY-MM-DD) override the default
// "yesterday-30 … yesterday" Pacific window. Used by the test controller so a
// caller can request a specific date range from Amazon.
async function getKeywordPerformanceReport(accessToken, profileId, userId, country, region, refreshToken = null, options = {}) {
    const { startDate, endDate, isCustom } = resolveReportDateRange({ ...options, country });

    logger.info('🚀 Starting keyword performance report generation', {
        profileId,
        userId,
        country,
        region,
        startDate,
        endDate,
        customDateRange: isCustom,
        hasRefreshToken: !!refreshToken
    });
    
    try {
        // Create token refresh callback
        const tokenRefreshCallback = refreshToken ? async () => {
            try {
                logger.debug('🔄 [GetWastedSpendKeywords] Refreshing Amazon Ads token...');
                const newToken = await generateAdsAccessToken(refreshToken);
                if (newToken) {
                    logger.debug('✅ [GetWastedSpendKeywords] Token refreshed successfully');
                    return newToken;
                } else {
                    throw new Error('Failed to generate new access token');
                }
            } catch (error) {
                logger.error('❌ [GetWastedSpendKeywords] Token refresh failed:', error.message);
                throw error;
            }
        } : null;

        const sharedArgs = { userId, profileId, region, accessToken, adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spKeywords', columns: SHARED_COLUMNS, from: startDate, to: endDate };
        const sharedId = await SharedAds.preload(sharedArgs);
        logger.debug('📝 Step 1: Creating report request...');
        const reportData = sharedId ? { reportId: sharedId } : await getKeywordReportId(accessToken, profileId, startDate, endDate, region, tokenRefreshCallback);

        if (!reportData || !reportData.reportId) {
            throw new Error('Failed to get report ID');
        }

        // Use the token from getKeywordReportId if it was refreshed
        let currentToken = reportData.currentAccessToken || accessToken;

        logger.info(`✅ Report ID received: ${reportData.reportId}`);

        logger.debug('⏳ Step 2: Polling report status (this may take a few minutes)...');
        const reportStatus = sharedId ? { status: 'SUCCESS', location: sharedId } : await checkReportStatus(reportData.reportId, currentToken, profileId, region, tokenRefreshCallback);
        logger.info(`📊 Report status: ${reportStatus.status}`);

        if (reportStatus.status === 'SUCCESS') {
            logger.info('✅ Report completed successfully, downloading from:', reportStatus.location);
            // Use the latest token if refreshed during polling
            const downloadToken = reportStatus.finalAccessToken || currentToken;
            
            // Download report data (with token refresh support)
            const reportContent = await downloadReportData(reportStatus.location, downloadToken, profileId, tokenRefreshCallback);
            if (!sharedId) SharedAds.compareOwn(sharedArgs, reportContent);

            // Extract data from report - handle both array and object formats
            let data = reportContent;
            if (reportContent && typeof reportContent === 'object' && !Array.isArray(reportContent)) {
                // If report has metadata, extract the data array
                if (reportContent.metadata && reportContent.data) {
                    data = reportContent.data;
                } else if (reportContent.reportData) {
                    data = reportContent.reportData;
                } else if (Array.isArray(reportContent.rows)) {
                    data = reportContent.rows;
                } else {
                    // If it's an object but not an array, try to find the data array
                    const possibleKeys = ['data', 'rows', 'keywords', 'items', 'results'];
                    for (const key of possibleKeys) {
                        if (Array.isArray(reportContent[key])) {
                            data = reportContent[key];
                            break;
                        }
                    }
                }
            }

            // Ensure data is an array
            if (!Array.isArray(data)) {
                logger.warn('⚠️ Report data is not an array, converting...', typeof data);
                data = Array.isArray(reportContent) ? reportContent : (data ? [data] : []);
            }

            logger.debug(`📊 Processing ${data.length} keyword records for storage (per-day upsert)`);

            const userIdObj = mongoose.Types.ObjectId.isValid(String(userId))
                ? new mongoose.Types.ObjectId(String(userId))
                : userId;

            const byDay = new Map();
            for (const row of data) {
                const mapped = mapKeywordPerformanceRow(row);
                const day = mapped.date;
                if (!day) continue;
                if (!byDay.has(day)) byDay.set(day, []);
                byDay.get(day).push(mapped);
            }

            for (const [metricDate, keywordsData] of byDay) {
                await adsKeywordsPerformanceModel.upsertKeywordsForDate(
                    userIdObj,
                    country,
                    region,
                    metricDate,
                    keywordsData
                );
            }

            const merged = await adsKeywordsPerformanceModel.findMergedKeywordsData(userIdObj, country, region, { ownDataOnly: true });
            logger.info(`✅ Stored keyword performance across ${byDay.size} day(s); merged row count: ${merged.length}`);

            return {
                success: true,
                reportId: reportStatus.reportId,
                location: reportStatus.location,
                data: {
                    userId: userIdObj,
                    country,
                    region,
                    keywordsData: merged
                }
            };
        } else {
            logger.error('❌ Report generation failed:', reportStatus.error);
            return {
                success: false,
                reportId: reportStatus.reportId,
                error: reportStatus.error
            };
        }
    } catch (error) {
        logger.error('Error in getKeywordPerformanceReport:', error.message);
        throw error;
    }
}

// ============================================================================
// P8: Non-blocking (async) adapters. Inline getKeywordPerformanceReport() above is the
// UNCHANGED fallback. Single report → self-contained finalize (download + extract + map
// + per-day upsert, identical to the inline path lines ~378-431). Amazon-facing → staging.
// ============================================================================

// Single-shot status. Amazon 'COMPLETED' → ready; 'FAILED' → failed; else PROCESSING.
async function checkWastedStatusOnce(reportId, accessToken, profileId, region) {
    const baseUri = BASE_URIS[region];
    if (!baseUri) throw new Error(`Invalid region: ${region}`);
    const headers = {
        'Authorization': `Bearer ${accessToken}`,
        'Amazon-Advertising-API-Scope': profileId,
        'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
        'Content-Type': 'application/json'
    };
    const response = await axios.get(`${baseUri}/reporting/reports/${reportId}`, { headers });
    const status = response.data.status;
    if (status === 'COMPLETED') return { ready: true, handle: { location: response.data.url } };
    if (status === 'FAILED') return { failed: true, note: 'report generation failed' };
    return 'PROCESSING';
}

function buildWastedSpendSpecs({ userId, country, region, accessToken, profileId, marketplaceId = '', startDate: sd = null, endDate: ed = null }) {
    const { startDate, endDate } = resolveReportDateRange(sd && ed ? { startDate: sd, endDate: ed } : { country });
    const sharedArgs = { userId, profileId, region, accessToken, adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spKeywords', columns: SHARED_COLUMNS, from: startDate, to: endDate };
    return [SharedAds.wrapSpec({
        service: 'adsKeywordsPerformanceData',
        paramsKey: 'default',
        params: { startDate, endDate },
        marketplaceId,
        submit: async () => {
            const r = await getKeywordReportId(accessToken, profileId, startDate, endDate, region, null);
            return (r && r.reportId) ? r.reportId : null;
        },
        checkStatusOnce: (reportId) => checkWastedStatusOnce(reportId, accessToken, profileId, region),
        // Self-contained: download + normalize + per-day upsert (same as inline path).
        finalize: async (handle) => {
            const reportContent = await downloadReportData(handle.location, accessToken, profileId, null);
            let data = reportContent;
            if (reportContent && typeof reportContent === 'object' && !Array.isArray(reportContent)) {
                if (reportContent.metadata && reportContent.data) data = reportContent.data;
                else if (reportContent.reportData) data = reportContent.reportData;
                else if (Array.isArray(reportContent.rows)) data = reportContent.rows;
                else {
                    for (const key of ['data', 'rows', 'keywords', 'items', 'results']) {
                        if (Array.isArray(reportContent[key])) { data = reportContent[key]; break; }
                    }
                }
            }
            if (!Array.isArray(data)) data = Array.isArray(reportContent) ? reportContent : (data ? [data] : []);

            const userIdObj = mongoose.Types.ObjectId.isValid(String(userId))
                ? new mongoose.Types.ObjectId(String(userId)) : userId;

            const byDay = new Map();
            for (const row of data) {
                const mapped = mapKeywordPerformanceRow(row);
                const day = mapped.date;
                if (!day) continue;
                if (!byDay.has(day)) byDay.set(day, []);
                byDay.get(day).push(mapped);
            }
            for (const [metricDate, keywordsData] of byDay) {
                await adsKeywordsPerformanceModel.upsertKeywordsForDate(userIdObj, country, region, metricDate, keywordsData);
            }
            return { empty: byDay.size === 0 };
        },
    }, sharedArgs)];
}

module.exports = {
    getKeywordPerformanceReport,
    // Central fetch (OwnerAds): Bid Bison's keyword rows go through the same mapping.
    mapKeywordPerformanceRow,
    // Shared with the weekly targets sync (AdsTargets.js), which downloads the same way.
    downloadReportData,
    adsAsync: {
        serviceName: 'adsKeywordsPerformanceData',
        buildSpecs: buildWastedSpendSpecs,
        saveFromRows: async () => ({ documentsSaved: 0 }), // finalize already saves per report
    },
};