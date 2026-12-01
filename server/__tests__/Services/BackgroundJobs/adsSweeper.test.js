/**
 * The freshness sweeper's two ADS jobs added with the settle rule:
 *
 *  1. Newest-day top-up. The daily ads phase no longer reads a day until its ads data has settled
 *     (ADS_SETTLE_HOURS after local midnight), so for a user whose daily run lands just after
 *     midnight, yesterday would wait a whole extra day. findMissingDatesForAccount therefore stops
 *     always excluding yesterday: it is a candidate once settle + grace hours have passed.
 *  2. Weekly deep re-sync: days 31–59 back, PPCMetrics only, once a week per account on a stable weekday.
 */
const mockAdd = jest.fn();
const mockGetJob = jest.fn();
jest.mock('../../../Services/BackgroundJobs/queue.js', () => ({ getQueue: () => ({ add: mockAdd, getJob: mockGetJob }) }));
jest.mock('../../../models/amazon-ads/PPCMetricsModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ find: jest.fn(), findOne: jest.fn(), updateOne: jest.fn(), aggregate: jest.fn() }));
jest.mock('../../../models/user-auth/userModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../models/finance/FinanceSyncLogModel.js', () => ({}));
jest.mock('../../../models/finance/DailySkuFinanceModel.js', () => ({}));
jest.mock('../../../models/system/DataFetchTrackingModel.js', () => ({ aggregate: jest.fn(), findOne: jest.fn(), updateMany: jest.fn() }));
jest.mock('../../../models/system/JobStatusModel.js', () => ({ findOne: jest.fn(), find: jest.fn() }));
jest.mock('../../../models/system/ErrorLogs.js', () => ({ find: jest.fn(), updateMany: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../../../Services/BackgroundJobs/UserSchedulingService.js', () => ({ UserSchedulingService: { shouldAttemptAccountUpdate: jest.fn() } }));
jest.mock('../../../Services/BackgroundJobs/producer.js', () => ({ enqueueScheduledAccountJob: jest.fn() }));

const PPCMetrics = require('../../../models/amazon-ads/PPCMetricsModel.js');
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const User = require('../../../models/user-auth/userModel.js');
const sweeper = require('../../../Services/BackgroundJobs/freshnessSweeper.js');
const { adsDeepResyncRange } = require('../../../utils/adsResyncConfig.js');
const { addDaysToDateStr, adsSettledYesterdayStr } = require('../../../utils/marketplaceTimezone.js');

const ENV = { ...process.env };
afterEach(() => { process.env = { ...ENV }; });
beforeEach(() => {
    jest.clearAllMocks();
    mockGetJob.mockResolvedValue(null);
    mockAdd.mockResolvedValue({});
    User.find.mockReturnValue({ lean: async () => [] });   // empty active set = "process everyone" (fail-safe)
});

const present = (...dates) => PPCMetrics.find.mockReturnValue({ select: () => ({ lean: async () => dates.map((d) => ({ metricDate: d })) }) });

describe('findMissingDatesForAccount — the newest day', () => {
    // US, Dec 1: 00:30 PST = 08:30Z. Yesterday is Nov 30; Nov 29 and earlier are the settled days.
    const NOW_FRESH = new Date('2026-12-01T08:30:00Z');
    const NOW_SETTLED = new Date('2026-12-01T13:59:00Z');   // 05:59 PST: settle 3h + grace 3h not yet reached
    const NOW_FILL = new Date('2026-12-01T14:00:00Z');      // 06:00 PST: 6 hours after midnight

    test('right after midnight yesterday is left alone (not settled, and the daily run owns it)', async () => {
        present('2026-11-28');
        const missing = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', NOW_FRESH);
        expect(missing).not.toContain('2026-11-30');
        expect(missing).toContain('2026-11-29');   // an older gap is still filled
    });

    test('still left alone until settle + grace hours have passed', async () => {
        present();
        expect(await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', NOW_SETTLED)).not.toContain('2026-11-30');
    });

    test('once 6 hours past midnight yesterday is filled in if the daily run did not get it', async () => {
        present('2026-11-29');
        const missing = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', NOW_FILL);
        expect(missing).toContain('2026-11-30');
        expect(missing).not.toContain('2026-11-29');   // present days are never re-enqueued
    });

    test('a day the daily run already saved is not enqueued again', async () => {
        present('2026-11-30', '2026-11-29');
        expect(await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', NOW_FILL)).not.toContain('2026-11-30');
    });

    test('ADS_SETTLE_HOURS=0 restores the old rule: yesterday is never the sweeper\'s', async () => {
        process.env.ADS_SETTLE_HOURS = '0';
        present();
        const missing = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', new Date('2026-12-01T20:00:00Z'));
        expect(missing).not.toContain('2026-11-30');
        expect(missing).toContain('2026-11-29');
    });

    test('the look-back window follows the instant it is given, not the machine clock', async () => {
        // Two days later: Dec 1 is now yesterday and, 6 hours past midnight, a candidate.
        present('2026-11-30');
        const missing = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', new Date('2026-12-02T14:00:00Z'));
        expect(missing).toContain('2026-12-01');
        expect(missing).not.toContain('2026-11-30');
        expect(missing).not.toContain('2026-12-02');   // today is never a candidate
    });

    test('it never goes past the lookback window', async () => {
        present();
        const missing = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', NOW_FILL);
        expect(missing).toHaveLength(sweeper.ADS_LOOKBACK_DAYS);
    });
});

describe('sweepAdsDeepResync — once a week per account, PPCMetrics only', () => {
    const USER = '507f1f77bcf86cd799439011';
    const account = (over = {}) => ({ country: 'US', region: 'NA', adsRefreshToken: 'tok', ProfileId: '123', ...over });
    const seller = (accounts) => ({ _id: 's1', User: USER, sellerAccount: accounts });

    // An instant (US, midday) on a date whose weekday is this account's slot.
    const dueNow = (country = 'US') => {
        const slot = sweeper.adsDeepResyncWeekday(USER, country, 'NA');
        for (let d = 1; d <= 14; d++) {
            const date = `2026-12-${String(d).padStart(2, '0')}`;
            if (new Date(`${date}T00:00:00Z`).getUTCDay() === slot) return new Date(`${date}T20:00:00Z`);
        }
        throw new Error('no date found');
    };

    beforeEach(() => { Seller.find.mockReturnValue({ lean: async () => [seller([account()])] }); });

    test('enqueues one range job for the days beyond the nightly window, PPCMetrics only', async () => {
        const now = dueNow();
        const summary = await sweeper.sweepAdsDeepResync(now);
        expect(summary).toMatchObject({ dueToday: 1, enqueued: 1 });

        const [name, data, opts] = mockAdd.mock.calls[0];
        const range = adsDeepResyncRange('US', now);
        expect(name).toBe('process-user-data');
        expect(data).toMatchObject({
            userId: USER, country: 'US', region: 'NA', phase: 'sched_ads_catchup', enqueuedBy: 'ads-deep-resync',
            phaseData: { catchupRange: range, onlyServices: ['ppcMetricsAggregated'] },
        });
        expect(opts.jobId).toMatch(/^ads-deepresync-507f1f77bcf86cd799439011-US-NA-2026-12-\d\d$/);
        // Beyond the nightly 30 days, no longer than one report allows.
        const days = (Date.parse(range.endDate) - Date.parse(range.startDate)) / 86400000 + 1;
        expect(days).toBeLessThanOrEqual(31);
    });

    test('the range starts the day after the nightly window ends going back: contiguous, no gap, no overlap', () => {
        const now = new Date('2026-12-01T20:00:00Z');
        const range = adsDeepResyncRange('US', now);
        // The nightly window (ScheduledIntegration._adsResyncWindow) is ADS_RESYNC_DAYS ending on the settled day.
        const { ADS_RESYNC_DAYS } = require('../../../utils/adsResyncConfig.js');
        const nightlyStart = addDaysToDateStr(adsSettledYesterdayStr('US', now), -(ADS_RESYNC_DAYS - 1));
        expect(addDaysToDateStr(range.endDate, 1)).toBe(nightlyStart);
    });

    test('on any other weekday nothing is enqueued', async () => {
        const due = dueNow();
        const other = new Date(due.getTime() + 24 * 3600 * 1000);
        const summary = await sweeper.sweepAdsDeepResync(other);
        expect(summary.enqueued).toBe(0);
        expect(summary.dueToday).toBe(0);
    });

    test('the same job is never enqueued twice (BullMQ job already exists)', async () => {
        mockGetJob.mockResolvedValue({ getState: async () => 'completed' });
        const summary = await sweeper.sweepAdsDeepResync(dueNow());
        expect(summary).toMatchObject({ skippedDup: 1, enqueued: 0 });
        expect(mockAdd).not.toHaveBeenCalled();
    });

    test('an account with no Ads token is skipped, and a failed enqueue is counted not thrown', async () => {
        Seller.find.mockReturnValue({ lean: async () => [seller([account({ adsRefreshToken: '' })])] });
        expect((await sweeper.sweepAdsDeepResync(dueNow())).dueToday).toBe(0);

        Seller.find.mockReturnValue({ lean: async () => [seller([account()])] });
        mockAdd.mockRejectedValue(new Error('redis down'));
        expect(await sweeper.sweepAdsDeepResync(dueNow())).toMatchObject({ enqueued: 0, errors: 1 });
    });

    test('accounts spread over the seven weekdays (a stable hash), not all on one day', () => {
        const days = new Set();
        for (let i = 0; i < 60; i++) days.add(sweeper.adsDeepResyncWeekday(`user${i}`, 'US', 'NA'));
        expect(days.size).toBe(7);
        expect(sweeper.adsDeepResyncWeekday('userA', 'US', 'NA')).toBe(sweeper.adsDeepResyncWeekday('userA', 'US', 'NA'));
    });
});
