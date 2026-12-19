const axios = require("axios");
const zlib = require("zlib");
const { promisify } = require('util');
const gunzip = promisify(zlib.gunzip);
const { parseAsync, yieldToEventLoop } = require('../../utils/asyncCsvParser');
const logger = require("../../utils/Logger");
const { ApiError } = require('../../utils/ApiError');
const { saveLedgerDetailViewData } = require('../Finance/LedgerDetailViewService.js');
const { getReportOptions, normalizeHeaders } = require('../../utils/ReportHeaderMapping');
const AppReports = require('../Platform/AppReports.js');

/**
 * GET_LEDGER_DETAIL_VIEW_DATA Report Service
 * 
 * Fetches detailed ledger data from Amazon SP-API
 * Used for calculating damaged and disposed inventory reimbursements
 * 
 * Key differences from GET_LEDGER_SUMMARY_VIEW_DATA:
 * - Contains transaction-level details with Reference IDs
 * - Includes Reason codes (6, 7, E, H, K, U for damaged; D for disposed)
 * - Has Unreconciled Quantity field (for damaged inventory)
 * - Has Disposition field (for disposed inventory filtering)
 * 
 * Date Range: Last 9 months (for Damaged/Disposed Inventory reimbursement calculations)
 */

const generateReport = async (accessToken, marketplaceIds, baseuri) => {
    try {
        // Fixed date range: Last 9 months (for Damaged/Disposed Inventory reimbursement calculations)
        // Custom date ranges are NOT supported - always uses 9 months
        const now = new Date();
        const EndTime = new Date(now);
        EndTime.setHours(23, 59, 59, 999); // End of today
        
        const StartTime = new Date(now);
        StartTime.setMonth(StartTime.getMonth() - AppReports.windowMonths()); // 9 unless ESF_REFUNDS_WINDOW_MONTHS
        StartTime.setHours(0, 0, 0, 0); // Start of 9 months ago
        
        const reportType = "GET_LEDGER_DETAIL_VIEW_DATA";
        const requestBody = {
            reportType: reportType,
            marketplaceIds: marketplaceIds,
            dataStartTime: StartTime.toISOString(),
            dataEndTime: EndTime.toISOString()
        };
        
        // Add reportOptions to request English headers (for non-English marketplaces)
        const reportOptions = getReportOptions(reportType);
        if (reportOptions) {
            requestBody.reportOptions = reportOptions;
        }

        const requestHeaders = {
            "x-amz-access-token": accessToken,
            "Content-Type": "application/json",
        };

        const response = await axios.post(
            `https://${baseuri}/reports/2021-06-30/reports`,
            requestBody,
            {
                headers: requestHeaders,
            }
        );

        return response.data.reportId;
    } catch (error) {
        const errorData = error.response ? error.response.data : null;
        logger.error("Error generating GET_LEDGER_DETAIL_VIEW_DATA report:", errorData || error.message);
        
        // Check if it's an authorization error
        if (errorData && errorData.errors && Array.isArray(errorData.errors)) {
            const authError = errorData.errors.find(err => 
                err.code === 'Unauthorized' || 
                err.message?.toLowerCase().includes('access denied') ||
                err.message?.toLowerCase().includes('unauthorized')
            );
            
            if (authError) {
                const errorMessage = `Access denied to GET_LEDGER_DETAIL_VIEW_DATA report. This report may require specific permissions or may not be available for your seller account. Error: ${authError.message}`;
                logger.error(errorMessage);
                throw new Error(errorMessage);
            }
        }
        
        throw new Error(`Failed to generate report: ${errorData ? JSON.stringify(errorData) : error.message}`);
    }
};

const checkReportStatus = async (accessToken, reportId, baseuri) => {
    try {
        const response = await axios.get(
            `https://${baseuri}/reports/2021-06-30/reports/${reportId}`,
            {
                headers: { "x-amz-access-token": accessToken },
            }
        );

        const status = response.data.processingStatus;
        const reportDocumentId = response.data.reportDocumentId || null;

        logger.info(`[GET_LEDGER_DETAIL_VIEW_DATA] Report Status: ${status}`);

        switch (status) {
            case "DONE":
                logger.info(`[GET_LEDGER_DETAIL_VIEW_DATA] Report Ready! Document ID: ${reportDocumentId}`);
                return reportDocumentId;

            case "FATAL":
                logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Report failed with a fatal error.");
                return false;

            case "CANCELLED":
                logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Report was cancelled by Amazon.");
                return false;

            case "IN_PROGRESS":
                return null;

            case "IN_QUEUE":
                return null;

            case "DONE_NO_DATA":
                logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Report completed but contains no data.");
                return false;

            case "FAILED":
                logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Report failed for an unknown reason.");
                return false;

            default:
                logger.error(`[GET_LEDGER_DETAIL_VIEW_DATA] Unknown report status: ${status}`);
                return false;
        }
    } catch (error) {
        logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Error checking report status:", error.response ? error.response.data : error.message);
        throw new Error("Failed to check report status");
    }
};

const getReportLink = async (accessToken, reportDocumentId, baseuri) => {
    try {
        const response = await axios.get(
            `https://${baseuri}/reports/2021-06-30/documents/${reportDocumentId}`,
            { headers: { "x-amz-access-token": accessToken } }
        );

        if (!response.data.url) {
            throw new Error("No valid report URL found");
        }

        return response.data.url;
    } catch (error) {
        logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Error downloading report:", error.response ? error.response.data : error.message);
        throw new Error("Failed to download report");
    }
};

const getReport = async (accessToken, marketplaceIds, userId, baseuri, country, region) => {
    if (!accessToken || !marketplaceIds) {
        throw new ApiError(400, "Credentials are missing");
    }

    if (!userId || !country || !region) {
        throw new ApiError(400, "userId, country, and region are required");
    }

    // Validate baseuri to prevent DNS errors (userId being passed as baseuri)
    if (!baseuri || typeof baseuri !== 'string' || baseuri.length < 10 || !baseuri.includes('amazon')) {
        logger.error("Invalid baseuri detected in GET_LEDGER_DETAIL_VIEW_DATA", { 
            baseuri, 
            userId, 
            baseuriType: typeof baseuri 
        });
        throw new ApiError(400, `Invalid baseuri: ${baseuri}. Expected Amazon SP-API endpoint.`);
    }

    try {
        logger.info("GET_LEDGER_DETAIL_VIEW_DATA starting");
        
        // Fixed 9-month date range - no custom dates accepted
        // Central fetch: Refunzo owns this report; read the one it already fetched when ESF_SHARED_REFUNDS is shared.
        if (await AppReports.ownerSkip(userId, country, region, 'ledger_detail')) {
            return { success: true, message: "Refunzo has this report: read from Refunzo, Amazon not asked", owner: true };
        }
        const shared = await AppReports.sharedDocument(userId, country, region, 'ledger_detail');
        if (shared) {
            const done = await AppReports.useShared(shared, (docId) => _processLedgerDetailDocument(accessToken, docId, baseuri, userId, country, region, { shared: true }));
            if (done) return done;
        }

        const reportId = await generateReport(accessToken, marketplaceIds, baseuri);
        if (!reportId) {
            logger.error(new ApiError(408, "GET_LEDGER_DETAIL_VIEW_DATA Report generation failed"));
            return {
                success: false,
                message: "Report generation failed"
            };
        }

        let reportDocumentId = null;
        let retries = 30;

        while (!reportDocumentId && retries > 0) {
            logger.debug(`[GET_LEDGER_DETAIL_VIEW_DATA] Checking report status... (Retries left: ${retries})`);
            await new Promise((resolve) => setTimeout(resolve, 20000));
            reportDocumentId = await checkReportStatus(accessToken, reportId, baseuri);
            if (reportDocumentId === false) {
                return {
                    success: false,
                    message: "Error in generating the report",
                };
            }
            retries--;
        }

        if (!reportDocumentId) {
            logger.error(new ApiError(408, "[GET_LEDGER_DETAIL_VIEW_DATA] Report did not complete within 10 minutes"));
            return {
                success: false,
                message: "Report did not complete within 10 minutes",
            };
        }

        const out = await _processLedgerDetailDocument(accessToken, reportDocumentId, baseuri, userId, country, region);
        await AppReports.compareWithShared(userId, country, region, 'ledger_detail', out?.data, (docId) => _readLedgerDetailRows(accessToken, docId, baseuri));
        return out;

    } catch (error) {
        logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Error in getReport:", error.message);
        throw new ApiError(500, error.message);
    }
};

// Extracted post-poll step (download → parse TSV → save). Shared by inline + P8 async.
// Downloads and reads the document (no save): shared by the save below and by the Refunzo compare (AppReports).
async function _readLedgerDetailRows(accessToken, reportDocumentId, baseuri) {
        const reportUrl = await getReportLink(accessToken, reportDocumentId, baseuri);

        const fullReport = await axios({
            method: "GET",
            url: reportUrl,
            responseType: "arraybuffer",
        });

        if (!fullReport || !fullReport.data) {
            throw new ApiError(500, "Internal server error in generating the report");
        }

        // Convert TSV to JSON
        logger.info("[GET_LEDGER_DETAIL_VIEW_DATA] Converting TSV to JSON...");
        logger.info(`[GET_LEDGER_DETAIL_VIEW_DATA] Raw data size: ${fullReport.data.length} bytes`);

        return _rowsFromBuffer(fullReport.data);
}

/** The rows SellerQI keeps from a report file's bytes (gzip or plain): parsed and keys normalized. Also used for the
 * lines Refunzo keeps (central fetch direct read), so both give the same rows. */
async function _rowsFromBuffer(buffer) {
        const refinedData = await convertTSVToJson(buffer);
        
        // Map field names to match schema (replace spaces/hyphens with underscores)
        const mappedData = refinedData.map(item => {
            const mappedItem = {};
            for (const [key, value] of Object.entries(item)) {
                // Normalize key: lowercase, replace hyphens and spaces with underscores
                const normalizedKey = key.toLowerCase().replace(/-/g, '_').replace(/\s+/g, '_');
                mappedItem[normalizedKey] = value;
            }
            return mappedItem;
        });

        return mappedData;
}

async function _processLedgerDetailDocument(accessToken, reportDocumentId, baseuri, userId, country, region, options = {}) {
        let mappedData = await _readLedgerDetailRows(accessToken, reportDocumentId, baseuri);
        // A report Refunzo fetched covers 12 months: keep SellerQI's own window.
        if (options.shared) mappedData = AppReports.keepWindow(mappedData);
        try {
            // One document per row instead of the whole report in one — see
            // Services/Finance/LedgerDetailViewService.js. The embedded-array write reached
            // 14.91MB / 32,175 rows in production and failed outright past MongoDB's 16MB ceiling.
            // `recordId` is now the fetch's batchId, which is its stable identifier.
            const saveResult = await saveLedgerDetailViewData(userId, country, region, mappedData);

            if (!saveResult || saveResult.success !== true) {
                logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Failed to save ledger detail data to database");
                throw new ApiError(500, "Failed to save data to database");
            }

            logger.info("[GET_LEDGER_DETAIL_VIEW_DATA] Data saved successfully");
            logger.info("GET_LEDGER_DETAIL_VIEW_DATA ended");
            return {
                success: true,
                message: "Report fetched and saved successfully",
                data: mappedData,
                recordId: saveResult.recordId,
                totalRecords: mappedData.length
            };
        } catch (dbError) {
            logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Database error:", dbError.message);
            if (dbError.name === 'ValidationError') {
                logger.error("[GET_LEDGER_DETAIL_VIEW_DATA] Validation errors:", dbError.errors);
            }
            throw new ApiError(500, `Database error: ${dbError.message}`);
        }
}

/**
 * Convert TSV buffer to JSON using async streaming parser.
 * Uses async parsing to prevent blocking the event loop during large file processing.
 */
async function convertTSVToJson(tsvBuffer) {
    try {
        const records = await parseAsync(tsvBuffer, {
            delimiter: '\t',
            columns: true,
            reportType: 'GET_LEDGER_DETAIL_VIEW_DATA'
        });

        return records;

    } catch (error) {
        logger.error('[GET_LEDGER_DETAIL_VIEW_DATA] TSV parsing failed', { 
            error: error.message 
        });

        // Fallback to legacy parsing
        try {
            return await convertTSVToJsonLegacy(tsvBuffer);
        } catch (fallbackError) {
            logger.error('[GET_LEDGER_DETAIL_VIEW_DATA] Fallback parsing also failed', { 
                error: fallbackError.message 
            });
            throw error;
        }
    }
}

async function convertTSVToJsonLegacy(tsvBuffer) {
    let decompressedData;
    const firstBytes = tsvBuffer.slice(0, 2);
    if (firstBytes[0] === 0x1f && firstBytes[1] === 0x8b) {
        decompressedData = await gunzip(tsvBuffer);
    } else {
        decompressedData = tsvBuffer;
    }
    
    const tsv = decompressedData.toString("utf-8");
    const rows = tsv.split("\n").filter(row => row.trim() !== "");
    
    if (rows.length <= 1) return [];

    const headers = rows[0].split("\t").map(h => {
        let header = h.trim();
        if (header.startsWith('"') && header.endsWith('"')) {
            header = header.slice(1, -1);
        }
        return header;
    });

    return rows.slice(1).map((row) => {
        const values = row.split("\t");
        const obj = {};
        headers.forEach((header, index) => {
            let value = values[index] ? values[index].trim() : "";
            if (value.startsWith('"') && value.endsWith('"')) {
                value = value.slice(1, -1);
            }
            const cleanHeader = header.toLowerCase().replace(/-/g, "_").replace(/\s+/g, "_");
            obj[cleanHeader] = value;
        });
        return obj;
    });
}

// P8: Non-blocking async adapter — reuses _processLedgerDetailDocument (same code as inline).
const { checkSpApiStatusOnce } = require('./spApiReportAdapter.js');
getReport.spApiAsync = {
    serviceName: 'ledgerDetailViewData',
    buildSpecs: ({ userId, country, region, accessToken, baseuri, marketplaceIds }) => ([{
        service: 'ledgerDetailViewData',
        paramsKey: 'default',
        params: {},
        marketplaceId: '',
        submit: async () => {
            if (await AppReports.ownerSkip(userId, country, region, 'ledger_detail')) return AppReports.OWNER_HANDLE;
            const shared = await AppReports.sharedDocument(userId, country, region, 'ledger_detail');
            return shared ? AppReports.handleOf(shared) : await generateReport(accessToken, marketplaceIds, baseuri);
        },
        checkStatusOnce: (reportId) => (AppReports.isHandle(reportId)
            ? AppReports.handleStatus(reportId)
            : checkSpApiStatusOnce(accessToken, reportId, baseuri)),
        finalize: async (handle) => {
            if (handle.owner) return { empty: false }; // Refunzo's copy is read directly
            if (handle.sharedId) {
                const done = await AppReports.useSharedById(handle.sharedId, handle.reportDocumentId,
                    (docId) => _processLedgerDetailDocument(accessToken, docId, baseuri, userId, country, region, { shared: true }));
                // Refunzo's document could not be read with SellerQI's token: ask Amazon now, as before
                if (!done) await getReport(accessToken, marketplaceIds, userId, baseuri, country, region);
                return { empty: false };
            }
            const out = await _processLedgerDetailDocument(accessToken, handle.reportDocumentId, baseuri, userId, country, region);
            await AppReports.compareWithShared(userId, country, region, 'ledger_detail', out?.data, (docId) => _readLedgerDetailRows(accessToken, docId, baseuri));
            return { empty: false };
        },
    }]),
    saveFromRows: async () => ({ documentsSaved: 0 }),
};

getReport._readLedgerDetailRows = _readLedgerDetailRows;
module.exports = getReport;
module.exports.rowsFromBuffer = _rowsFromBuffer;

