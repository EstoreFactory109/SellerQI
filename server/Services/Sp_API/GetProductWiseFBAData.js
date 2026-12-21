/**
 * GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA — Amazon's per-SKU FBA fee estimate: size
 * tier, dimensions, weight and the expected fulfilment fee.
 *
 * Every column is stored as Amazon sends it (ProductWiseFBADataService keeps the
 * last 3 batches), so the "FBA fee increase or size tier change" task compares
 * this week's snapshot with last week's without any header mapping to drift.
 *
 * Runs weekly on the schedule (ScheduleConfig 'fbaFeeEstimatesData'). The inline
 * path uses the shared bounded create -> poll -> download cycle, and the async
 * adapter lets the report engine poll it without holding a worker.
 */

const logger = require("../../utils/Logger");
const { parseAsync } = require('../../utils/asyncCsvParser');
// Use service layer for saving data (handles 16MB limit with separate collection)
const { saveProductWiseFBAData } = require('../inventory/ProductWiseFBADataService');
const { getReportOptions } = require('../../utils/ReportHeaderMapping');
const {
    runSpApiReportInline,
    createSpApiReport,
    checkSpApiStatusOnceNoDataOnCancel,
    downloadSpApiDocument,
} = require('./spApiReportAdapter.js');

const REPORT_TYPE = "GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA";
// Days of fee estimates asked of Amazon. 30 = as before. ESF_FEES_WINDOW_DAYS (up to 365)
// widens it to the 12 months Refunzo uses, so the file shared with Refunzo lists the same SKUs.
const WINDOW_DAYS = (() => {
    const n = Number.parseInt(process.env.ESF_FEES_WINDOW_DAYS || '', 10);
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 365) : 30;
})();

// The file shared with Refunzo always covers the 12 months Refunzo asks Amazon for itself (its reportRange), whatever
// the weekly snapshot's window is, so it lists the same SKUs as Refunzo's own fees report.
const REFUNZO_WINDOW_DAYS = 365;

const requestBody = (marketplaceIds, now = new Date(), days = WINDOW_DAYS) => {
    const end = new Date(now.getTime() - 2 * 60 * 1000);
    const body = {
        reportType: REPORT_TYPE,
        marketplaceIds,
        dataStartTime: new Date(end.getTime() - days * 86400000).toISOString(),
        dataEndTime: end.toISOString(),
    };
    // English headers for non-English marketplaces
    const reportOptions = getReportOptions(REPORT_TYPE);
    if (reportOptions) body.reportOptions = reportOptions;
    return body;
};

/** Report body -> rows, every column kept as-is (blank for missing). Exported for tests. */
const parseFeeRows = async (buffer) => {
    const records = await parseAsync(buffer, { delimiter: '\t', columns: true, reportType: 'GetProductWiseFBAData' });
    return (records || []).map((item) => {
        const row = {};
        for (const key of Object.keys(item)) row[key] = item[key] || "";
        return row;
    });
};

/** Central fetch: hand Amazon's own fees file to Refunzo (only when switched on; never throws). */
const share = (userId, country, region, marketplaceIds, body, buffer, rows) => require('../Platform/SharedReports.js').keep({
    userId, type: 'fees', country, region,
    marketplaceId: Array.isArray(marketplaceIds) ? marketplaceIds[0] : marketplaceIds,
    from: body.dataStartTime, to: body.dataEndTime, buffer, rows,
});

const save = async (userId, country, region, rows) => {
    if (rows.length === 0) {
        logger.info(`[${REPORT_TYPE}] report contains no rows`, { userId, country, region });
        return { success: true, message: "Report completed successfully but contains no data", data: [] };
    }
    const saveResult = await saveProductWiseFBAData(userId, country, region, rows);
    if (!saveResult || !saveResult.success) {
        logger.error(`[${REPORT_TYPE}] could not be stored`, { userId, country, region });
        return { success: false, message: "Error saving report to database" };
    }
    logger.info(`[${REPORT_TYPE}] stored ${rows.length} row(s)`, { userId, country, region });
    return {
        success: true,
        message: "Report fetched and saved successfully",
        data: { userId, country, region, itemCount: saveResult.itemCount, batchId: saveResult.batchId },
    };
};

const getReport = async (accessToken, marketplaceIds, userId, baseuri, country, region) => {
    logger.info(`${REPORT_TYPE} starting`, { userId, country, region });
    if (!accessToken || !marketplaceIds) {
        return { success: false, message: "Credentials are missing" };
    }

    const body = requestBody(marketplaceIds);
    const result = await runSpApiReportInline({ accessToken, baseuri, body, retries: 1 });
    if (result.status === 'FAILED') {
        logger.error(`${REPORT_TYPE} failed: ${result.note}`, { userId, country, region });
        return { success: false, message: result.note };
    }

    try {
        const rows = result.status === 'NO_DATA' ? [] : await parseFeeRows(result.buffer);
        return await save(userId, country, region, rows);
    } catch (error) {
        logger.error(`${REPORT_TYPE} could not be parsed or stored: ${error.message}`, { userId, country, region });
        return { success: false, message: error.message };
    }
};

getReport.spApiAsync = {
    serviceName: 'fbaFeeEstimatesData',
    buildSpecs: ({ userId, country, region, accessToken, baseuri, marketplaceIds }) => {
        const body = requestBody(marketplaceIds);
        return [{
            service: 'fbaFeeEstimatesData',
            paramsKey: 'default',
            params: {},
            marketplaceId: '',
            submit: async () => await createSpApiReport(accessToken, baseuri, body),
            checkStatusOnce: (reportId) => checkSpApiStatusOnceNoDataOnCancel(accessToken, reportId, baseuri),
            finalize: async (handle) => {
                // No document: nothing to store. An empty batch would wipe last week's
                // snapshot out of the 3 kept, and with it the comparison.
                if (!handle?.reportDocumentId) return { empty: true };
                const buffer = await downloadSpApiDocument(accessToken, handle.reportDocumentId, baseuri);
                const rows = await parseFeeRows(buffer);
                await save(userId, country, region, rows);
                return { empty: rows.length === 0 };
            },
        }];
    },
    saveFromRows: async () => ({ documentsSaved: 0 }),
};

/**
 * Central fetch: Refunzo asks for a fees report (12 months) in every daily run. SellerQI's own weekly snapshot (Sunday,
 * WINDOW_DAYS) feeds the "FBA fee increase or size tier change" task, which compares week with week, so it is left as
 * it was and shares nothing. This daily step fetches Refunzo's 12 months only to share them, and stores nothing.
 * Amazon is asked only when the file has a reader: fees sharing is on (ESF_SHARE_REPORTS has `fees`) and the person
 * has a Refunzo account (data-only included).
 */
const wantsDailyFile = async (userId) => {
    const SharedReports = require('../Platform/SharedReports.js');
    if (!SharedReports.enabledFor('fees')) return false;
    return (await SharedReports.readersOf(userId, 'fees').catch(() => [])).length > 0;
};
const NOT_NEEDED = 'skip|fees-not-needed';
const NOT_NEEDED_RESULT = { success: true, skipped: true, message: 'No Refunzo account to share fees with: Amazon not asked' };

const getReportForRefunzo = async (accessToken, marketplaceIds, userId, baseuri, country, region, deps = {}) => {
    const wants = deps.wantsDailyFile || wantsDailyFile;
    if (!(await wants(userId))) return NOT_NEEDED_RESULT;
    if (!accessToken || !marketplaceIds) return { success: false, message: "Credentials are missing" };
    const body = requestBody(marketplaceIds, new Date(), REFUNZO_WINDOW_DAYS);
    const result = await (deps.runInline || runSpApiReportInline)({ accessToken, baseuri, body, retries: 1 });
    if (result.status === 'FAILED') {
        logger.error(`${REPORT_TYPE} (daily file for Refunzo) failed: ${result.note}`, { userId, country, region });
        return { success: false, message: result.note };
    }
    try {
        const rows = result.status === 'NO_DATA' ? [] : await parseFeeRows(result.buffer);
        if (rows.length > 0) await (deps.share || share)(userId, country, region, marketplaceIds, body, result.buffer, rows.length);
        return { success: true, message: `${rows.length} fee row(s) shared with Refunzo; not stored (SellerQI's own snapshot is the weekly one)` };
    } catch (error) {
        logger.error(`${REPORT_TYPE} (daily file for Refunzo) could not be parsed: ${error.message}`, { userId, country, region });
        return { success: false, message: error.message };
    }
};

getReportForRefunzo.spApiAsync = {
    serviceName: 'fbaFeesForRefunzo',
    buildSpecs: ({ userId, country, region, accessToken, baseuri, marketplaceIds }, deps = {}) => {
        const body = requestBody(marketplaceIds, new Date(), REFUNZO_WINDOW_DAYS);
        return [{
            service: 'fbaFeesForRefunzo',
            paramsKey: 'default',
            params: {},
            marketplaceId: '',
            submit: async () => ((await (deps.wantsDailyFile || wantsDailyFile)(userId))
                ? await (deps.create || createSpApiReport)(accessToken, baseuri, body)
                : NOT_NEEDED),
            checkStatusOnce: (reportId) => (reportId === NOT_NEEDED
                ? { ready: true, handle: { skipped: true } }
                : (deps.checkStatus || checkSpApiStatusOnceNoDataOnCancel)(accessToken, reportId, baseuri)),
            finalize: async (handle) => {
                if (handle?.skipped || !handle?.reportDocumentId) return { empty: true };
                const buffer = await (deps.download || downloadSpApiDocument)(accessToken, handle.reportDocumentId, baseuri);
                const rows = await parseFeeRows(buffer);
                if (rows.length > 0) await (deps.share || share)(userId, country, region, marketplaceIds, body, buffer, rows.length);
                return { empty: rows.length === 0 };
            },
        }];
    },
    saveFromRows: async () => ({ documentsSaved: 0 }),
};

module.exports = getReport;
module.exports.getReportForRefunzo = getReportForRefunzo;
module.exports.parseFeeRows = parseFeeRows;
module.exports.requestBody = requestBody;
module.exports.REFUNZO_WINDOW_DAYS = REFUNZO_WINDOW_DAYS;
module.exports.REPORT_TYPE = REPORT_TYPE;
