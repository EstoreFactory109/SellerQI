const { preciseSum } = require('../../../utils/preciseSum.js');

jest.mock('../../../models/amazon-ads/PPCMetricsModel.js', () => ({
    aggregate: jest.fn(),
    find: jest.fn(),
    findDailyDocs: jest.fn(),
}));
jest.mock('../../../Services/Platform/OwnerAds.js', () => ({ enabled: jest.fn() }));

const PPCMetrics = require('../../../models/amazon-ads/PPCMetricsModel.js');
const OwnerAds = require('../../../Services/Platform/OwnerAds.js');
const svc = require('../../../Services/Calculations/PPCCampaignAnalysisService.js');

const doc = (metricDate, summary) => ({ metricDate, summary });

describe('PPC readers on Bid Bison data (ESF_SHARED_ADS=owner)', () => {
    beforeEach(() => jest.clearAllMocks());

    test('rounding matches Mongo $round on doubles', () => {
        const r = svc._roundHalfEven;
        // stored just above / below the half, exact halves to even
        expect([r(0.385, 2), r(0.495, 2), r(0.125, 2), r(0.375, 2), r(2.675, 2), r(-1.005, 2), r(2.5, 0), r(1.5, 0)])
            .toEqual([0.39, 0.49, 0.12, 0.38, 2.67, -1, 2, 2]);
    });

    test('compensated sum keeps what naive addition loses', () => {
        expect(preciseSum([0.1, 0.2, 0.3])).toBe(0.6);
        expect(preciseSum([1e16, 1, -1e16])).toBe(1);
        expect(preciseSum([])).toBe(0);
    });

    test('switch off: the Mongo pipeline is used, Bid Bison is never read', async () => {
        OwnerAds.enabled.mockReturnValue(false);
        PPCMetrics.aggregate.mockResolvedValue([{ date: '2026-12-01', sales: 1 }]);
        await svc._aggregatePpcDaily('u', 'US', 'NA', '2026-12-01', '2026-12-02');
        await svc._aggregatePpcTotals('u', 'US', 'NA', '2026-12-01', '2026-12-02');
        expect(PPCMetrics.aggregate).toHaveBeenCalledTimes(2);
        expect(PPCMetrics.findDailyDocs).not.toHaveBeenCalled();
    });

    test('switch on: daily rows grouped, rated and rounded as the pipeline does', async () => {
        OwnerAds.enabled.mockReturnValue(true);
        PPCMetrics.findDailyDocs.mockResolvedValue([
            doc('2026-12-02', { totalSales: 10, totalSpend: 3.85, totalImpressions: 1000, totalClicks: 10, totalUnitsSoldClicks1d: 2 }),
            doc('2026-12-01', { totalSales: 0, totalSpend: 0, totalImpressions: 0, totalClicks: 0 }),
        ]);
        const rows = await svc._aggregatePpcDaily('u', 'US', 'NA', '2026-12-01', '2026-12-02');
        expect(PPCMetrics.aggregate).not.toHaveBeenCalled();
        expect(rows).toEqual([
            { date: '2026-12-01', sales: 0, spend: 0, impressions: 0, clicks: 0, unitsSold: 0, acos: 0, ctr: 0, cpc: 0, roas: 0 },
            { date: '2026-12-02', sales: 10, spend: 3.85, impressions: 1000, clicks: 10, unitsSold: 2, acos: 38.5, ctr: 1, cpc: 0.39, roas: 2.6 },
        ]);
    });

    test('switch on: totals carry days and first/last day; no days reads as empty, not an error', async () => {
        OwnerAds.enabled.mockReturnValue(true);
        PPCMetrics.findDailyDocs.mockResolvedValueOnce([
            doc('2026-12-03', { totalSales: 0.1, totalSpend: 0.2, totalImpressions: 5, totalClicks: 1, totalUnitsSoldClicks1d: 1, totalPurchases: 1 }),
            doc('2026-12-01', { totalSales: 0.2, totalSpend: 0.1, totalImpressions: 5, totalClicks: 1 }),
        ]);
        const t = await svc._aggregatePpcTotals('u', 'US', 'NA', '2026-12-01', '2026-12-03');
        expect(t).toMatchObject({ totalSales: preciseSum([0.1, 0.2]), totalSpend: preciseSum([0.2, 0.1]), totalImpressions: 10,
            totalClicks: 2, totalUnitsSoldClicks1d: 1, totalPurchases: 1, daysWithData: 2, minDate: '2026-12-01', maxDate: '2026-12-03' });
        PPCMetrics.findDailyDocs.mockResolvedValueOnce([]);
        expect(await svc._aggregatePpcTotals('u', 'US', 'NA', '2026-12-01', '2026-12-03')).toMatchObject({ daysWithData: 0, minDate: null });
    });
});
