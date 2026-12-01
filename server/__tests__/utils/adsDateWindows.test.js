/**
 * Ads date windows: marketplace-local, DST-aware, exactly N days.
 *
 * WHY THIS EXISTS
 * The ads pipeline used a fixed UTC-7 offset for "Pacific yesterday", which is an hour off all winter
 * (PST is UTC-8) and wrong for EU/FE marketplaces, and PPCMetrics.rollupLastDays used the SERVER's
 * local clock and covered N+1 days. These pin the replacement: utils/marketplaceTimezone.js for the day,
 * yesterday−(N−1) … yesterday for the window.
 */

const { getDefaultReportDateRange, getAdsReportDateRange, resolveReportDateRange } = require('../../utils/reportDateRange.js');
const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel.js');

// 07:30 UTC on Jan 15 is 23:30 PST on Jan 14 — the old fixed UTC-7 offset read it as 00:30 Jan 15.
const WINTER_NIGHT = new Date('2026-01-15T07:30:00Z');
// 22:30 UTC on Jul 15 is 00:30 on Jul 16 in Berlin.
const BERLIN_PAST_MIDNIGHT = new Date('2026-07-15T22:30:00Z');

describe('getDefaultReportDateRange', () => {
    test('US in winter uses PST, not a fixed UTC-7 offset', () => {
        const r = getDefaultReportDateRange(30, 'US', WINTER_NIGHT);
        expect(r.endDate).toBe('2026-01-13');   // fixed UTC-7 would say 2026-01-14
    });

    test('covers exactly lookbackDays days, both ends inclusive', () => {
        const r = getDefaultReportDateRange(30, 'US', WINTER_NIGHT);
        expect(r.startDate).toBe('2025-12-15');
        const days = (Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000 + 1;
        expect(days).toBe(30);
    });

    test('an EU marketplace uses its own day', () => {
        expect(getDefaultReportDateRange(30, 'DE', BERLIN_PAST_MIDNIGHT).endDate).toBe('2026-07-15');
        // The same instant is still Jul 15 in Los Angeles, so its yesterday is Jul 14.
        expect(getDefaultReportDateRange(30, 'US', BERLIN_PAST_MIDNIGHT).endDate).toBe('2026-07-14');
    });

    test('no country defaults to US / Pacific', () => {
        expect(getDefaultReportDateRange(30, undefined, WINTER_NIGHT))
            .toEqual(getDefaultReportDateRange(30, 'US', WINTER_NIGHT));
    });

    test('resolveReportDateRange passes explicit dates through and uses the country for the default', () => {
        expect(resolveReportDateRange({ startDate: '2026-01-01', endDate: '2026-01-05', country: 'DE' }))
            .toEqual({ startDate: '2026-01-01', endDate: '2026-01-05', isCustom: true });
        const r = resolveReportDateRange({ country: 'US', lookbackDays: 15 });
        expect(r.isCustom).toBe(false);
        expect((Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000 + 1).toBe(15);
    });
});

describe('getAdsReportDateRange (the ads window ends on the last SETTLED day)', () => {
    const ENV = process.env.ADS_SETTLE_HOURS;
    afterEach(() => { if (ENV === undefined) delete process.env.ADS_SETTLE_HOURS; else process.env.ADS_SETTLE_HOURS = ENV; });

    test('00:30 Pacific: the day that just ended is not counted yet — the window ends the day before', () => {
        // 08:30Z on Dec 1 = 00:30 PST. Buoy Up's 30 Nov was stored at this time, $1.79 short.
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T08:30:00Z')).endDate).toBe('2026-11-29');
        expect(getDefaultReportDateRange(30, 'US', new Date('2026-12-01T08:30:00Z')).endDate).toBe('2026-11-30');
    });

    test('settles exactly 3 hours after local midnight', () => {
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T10:59:00Z')).endDate).toBe('2026-11-29');
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T11:00:00Z')).endDate).toBe('2026-11-30');
    });

    test('still exactly lookbackDays days, both ends inclusive', () => {
        const r = getAdsReportDateRange(30, 'US', new Date('2026-12-01T12:00:00Z'));
        expect((Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000 + 1).toBe(30);
    });

    test('ADS_SETTLE_HOURS=0 is the old window; a custom value moves the cut-off', () => {
        process.env.ADS_SETTLE_HOURS = '0';
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T08:30:00Z')).endDate).toBe('2026-11-30');
        process.env.ADS_SETTLE_HOURS = '6';
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T13:59:00Z')).endDate).toBe('2026-11-29');
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T14:00:00Z')).endDate).toBe('2026-11-30');
        process.env.ADS_SETTLE_HOURS = 'nonsense';
        expect(getAdsReportDateRange(30, 'US', new Date('2026-12-01T08:30:00Z')).endDate).toBe('2026-11-29');
    });

    test('DST: the cut-off follows the local clock (PDT, UTC-7, in summer)', () => {
        // 10:30Z Jul 16 = 03:30 PDT -> settled, ends Jul 15; 09:30Z = 02:30 PDT -> ends Jul 14.
        expect(getAdsReportDateRange(30, 'US', new Date('2026-07-16T10:30:00Z')).endDate).toBe('2026-07-15');
        expect(getAdsReportDateRange(30, 'US', new Date('2026-07-16T09:30:00Z')).endDate).toBe('2026-07-14');
    });

    test('resolveReportDateRange\'s default (ads report services) uses the settled window', () => {
        const r = resolveReportDateRange({ country: 'US', lookbackDays: 30 });
        expect(r.isCustom).toBe(false);
        expect(r.endDate).toBe(getAdsReportDateRange(30, 'US').endDate);
    });
});

describe('PPCMetrics.rollupLastDays', () => {
    let spy;
    beforeEach(() => {
        spy = jest.spyOn(PPCMetrics, 'calculateMetricsForDateRange').mockResolvedValue({ found: true });
    });

    test('reads exactly N days ending on the marketplace yesterday', async () => {
        await PPCMetrics.rollupLastDays('u1', 'US', 'NA', 30, WINTER_NIGHT);
        expect(spy).toHaveBeenCalledWith('u1', 'US', 'NA', '2025-12-15', '2026-01-13');
    });

    test('uses the marketplace timezone, not the server clock', async () => {
        // 00:30 Berlin on Jul 16: yesterday (Jul 15) is still inside its first settle hours, so the
        // window ends on Jul 14 — the last settled day (see getAdsReportDateRange).
        await PPCMetrics.rollupLastDays('u1', 'DE', 'EU', 7, BERLIN_PAST_MIDNIGHT);
        expect(spy).toHaveBeenCalledWith('u1', 'DE', 'EU', '2026-07-08', '2026-07-14');
    });

    test('once the day has settled it ends on yesterday', async () => {
        // 03:30 Berlin on Jul 16 = 01:30Z.
        await PPCMetrics.rollupLastDays('u1', 'DE', 'EU', 7, new Date('2026-07-16T01:30:00Z'));
        expect(spy).toHaveBeenCalledWith('u1', 'DE', 'EU', '2026-07-09', '2026-07-15');
    });
});
