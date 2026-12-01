/**
 * How far back the ads pipeline re-reads Amazon's ads data, in ONE place — the nightly window
 * (ScheduledIntegration) and the weekly deep pass (freshnessSweeper) must be contiguous, so they
 * share these numbers.
 *
 *   nightly  : the last ADS_RESYNC_DAYS days ending on the last settled day (default 30; one Ads
 *              API report may span at most 31 days).
 *   deep pass: once a week per account, the days BEYOND the nightly window up to
 *              ADS_DEEP_RESYNC_MAX_DAYS back — Amazon credits invalid clicks/impressions back for
 *              weeks and restates attribution, so older days still move (Bid-Bison re-reads 59).
 *              Amazon refuses ranges older than ~60 days.
 */
const { adsSettledYesterdayStr, addDaysToDateStr } = require('./marketplaceTimezone.js');

const MAX_REPORT_DAYS = 31;

const ADS_RESYNC_DAYS = (() => {
    const n = parseInt(process.env.ADS_RESYNC_DAYS || '30', 10);
    return Number.isFinite(n) && n >= 1 && n <= MAX_REPORT_DAYS ? n : 30;
})();

const ADS_DEEP_RESYNC_MAX_DAYS = 59;

/**
 * The deep pass's window: from `ADS_DEEP_RESYNC_MAX_DAYS − 1` days before the last settled day up to
 * the day just beyond the nightly window, never longer than one report allows. Null when the nightly
 * window already reaches that far.
 */
function adsDeepResyncRange(country, now = new Date(), nightlyDays = ADS_RESYNC_DAYS) {
    const settled = adsSettledYesterdayStr(country, now);
    if (!settled || nightlyDays >= ADS_DEEP_RESYNC_MAX_DAYS) return null;
    const endDate = addDaysToDateStr(settled, -nightlyDays);
    const earliest = addDaysToDateStr(settled, -(ADS_DEEP_RESYNC_MAX_DAYS - 1));
    const longestStart = addDaysToDateStr(endDate, -(MAX_REPORT_DAYS - 1));
    const startDate = earliest > longestStart ? earliest : longestStart;
    return { startDate, endDate };
}

/**
 * How many days of per-product ad rows (ProductWiseSponsoredAdsItem) are kept in the NEWEST batch —
 * the batch most readers (Analyse, Profitability, …) look at. Env PRODUCTWISE_RETENTION_DAYS;
 * default 30; `0` switches the rolling retention off (a save then keeps only the days it fetched).
 * Read at call time so tests and operators can change it without a reload.
 */
function productWiseRetentionDays() {
    const raw = process.env.PRODUCTWISE_RETENTION_DAYS;
    if (raw === undefined || raw === '') return 30;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 && n <= 90 ? n : 30;
}

module.exports = { ADS_RESYNC_DAYS, ADS_DEEP_RESYNC_MAX_DAYS, MAX_REPORT_DAYS, adsDeepResyncRange, productWiseRetentionDays };
