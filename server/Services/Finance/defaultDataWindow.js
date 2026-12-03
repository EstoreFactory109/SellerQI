/**
 * The marketplace's own default data window: the date range of its newest usable data fetch
 * (DataFetchTracking, 'completed' or 'partial'), which is the window the Dashboard opens on. With no
 * fetch on record it is the 30 days ending yesterday (UTC), the default of AsinFinanceWindowService.
 *
 * One helper so every figure on a page that has no date picker (the Your Products sales column and its
 * sold-products count) reads the SAME window as the Dashboard, instead of each page choosing its own.
 */
const logger = require('../../utils/Logger.js');

const ymd = (v) => (v ? String(v).slice(0, 10) : null);
const DEFAULT_WINDOW_DAYS = 30;

/** The 30 days ending yesterday (UTC) - the same default as AsinFinanceWindowService. */
function defaultWindow(now = new Date()) {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - DEFAULT_WINDOW_DAYS));
    return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
}

/**
 * @returns {Promise<{ startDate: string, endDate: string, tracked: boolean }>}
 *   tracked: true when the window comes from the marketplace's data fetch, false for the 30-day default.
 */
async function resolveDefaultDataWindow(userId, country, region) {
    try {
        const DataFetchTracking = require('../../models/system/DataFetchTrackingModel.js');
        const tracking = await DataFetchTracking.findOne({ User: userId, country, region, status: { $in: ['completed', 'partial'] } })
            .sort({ fetchedAt: -1 }).select('dataRange').lean();
        const startDate = ymd(tracking?.dataRange?.startDate);
        const endDate = ymd(tracking?.dataRange?.endDate);
        if (startDate && endDate) return { startDate, endDate, tracked: true };
    } catch (error) {
        logger.warn('[defaultDataWindow] data window lookup failed; using the default 30 days', { error: error.message });
    }
    return { ...defaultWindow(), tracked: false };
}

module.exports = { resolveDefaultDataWindow, defaultWindow };
