/**
 * QMate must answer for the dates typed in the question (not the Dashboard's
 * range), label the answer with the period it actually used, and keep "units
 * sold" (all units ordered) apart from units bought after an ad click.
 *
 * Reported on Kulture Games / Buoy Up (US): "…total ordered product sales, units
 * sold, ad spend and ad sales for 1 Nov 2026 to 30 Nov 2026?" was answered with
 * the Dashboard's Nov 10 – Dec 9 figures under a "Nov 1 – Nov 30" label, and with
 * units from ads (808) as units sold (2,159).
 */

const { parseAbsoluteRange, extract } = require('../../../QMate/interpreter/entities/EntityExtractor.js');
const AE = require('../../../Services/AI/layers/services/AdsEngine.js');
const PPCCampaignAnalysisService = require('../../../Services/Calculations/PPCCampaignAnalysisService.js');
const DataFetchTracking = require('../../../models/system/DataFetchTrackingModel.js');

const NOW = new Date('2026-12-14T10:00:00Z');
const USER = { userId: '507f1f77bcf86cd799439011', country: 'US', region: 'NA' };
const REPORTED =
  'Question only, please do not change anything. On Amazon.com, what were my total ordered product sales, units sold, ad spend and ad sales for 1 Nov 2026 to 30 Nov 2026?';

afterEach(() => jest.restoreAllMocks());

describe('parseAbsoluteRange — dates typed in the question', () => {
  const range = (startDate, endDate) => expect.objectContaining({ type: 'absolute_range', startDate, endDate });

  test.each([
    [REPORTED, '2026-11-01', '2026-11-30'],
    ['for 10 Nov 2026 to 9 Dec 2026', '2026-11-10', '2026-12-09'],
    ['sales from Nov 1, 2026 to Nov 30, 2026', '2026-11-01', '2026-11-30'],
    ['Nov 1 - 30, 2026', '2026-11-01', '2026-11-30'],
    ['1-30 Nov 2026', '2026-11-01', '2026-11-30'],
    ['from 1 nov 2026 – 30 nov 2026', '2026-11-01', '2026-11-30'],
    ['between 2026-11-01 and 2026-11-30', '2026-11-01', '2026-11-30'],
    ['for November 2026', '2026-11-01', '2026-11-30'],
    ['sales in november', '2026-11-01', '2026-11-30'],
    ['from 10th april to 14th april', '2026-04-10', '2026-04-14'],
    ['sales on 5 Nov 2026', '2026-11-05', '2026-11-05'],
    ['since 1 Dec 2026', '2026-12-01', '2026-12-14'],
  ])('%s', (text, start, end) => {
    expect(parseAbsoluteRange(text, NOW)).toEqual(range(start, end));
  });

  test.each([
    'for 31 Nov 2026 to 5 Dec 2026', // 31 Nov is not a date
    '30 nov 2026 to 1 nov 2026', // runs backwards
    '11/10/2026 to 12/05/2026', // day/month order unclear
    'what is my acos last 30 days',
    'top 10 products',
    'how many units may I sell',
  ])('no range: %s', (text) => {
    expect(parseAbsoluteRange(text, NOW)).toBeNull();
  });

  test('extract() puts the typed range on entities.timeRange', () => {
    expect(extract(REPORTED).timeRange).toEqual(range('2026-11-01', '2026-11-30'));
  });
});

describe('resolveAdsDateRange — typed dates beat the Dashboard range', () => {
  const tracking = (endDate) =>
    jest.spyOn(DataFetchTracking, 'findOne').mockReturnValue({
      sort: async () => ({ dataRange: { startDate: '2026-11-13', endDate } }),
    });
  const dashboard = { startDate: '2026-11-10', endDate: '2026-12-09', calendarMode: 'default' };

  test('typed 1–30 Nov is used, not the Dashboard range', async () => {
    tracking('2026-12-12');
    const r = await AE.resolveAdsDateRange({ entities: extract(REPORTED) }, USER, dashboard);
    expect(r).toMatchObject({ startDate: '2026-11-01', endDate: '2026-11-30', source: 'user_explicit', adjustedReason: null });
  });

  test('end after the last day of data is capped and says why', async () => {
    tracking('2026-12-12');
    const interp = { entities: extract('units sold for 1 Dec 2026 to 31 Dec 2026') };
    const r = await AE.resolveAdsDateRange(interp, USER, dashboard);
    expect(r).toMatchObject({
      startDate: '2026-12-01',
      endDate: '2026-12-12',
      requested: { startDate: '2026-12-01', endDate: '2026-12-31' },
    });
    expect(r.adjustedReason).toMatch(/2026-12-12/);
  });
});

describe('ads summary — units sold vs units from ads', () => {
  const KPI = {
    sales: 14274.9, spend: 5168.21, totalSales: 38070.49, acos: 36.2, tacos: 13.6, roas: 2.76,
    impressions: 1, clicks: 1, ctr: 0, cpc: 0, unitsSold: 808, adUnitsSold: 808, totalUnitsOrdered: 2159,
    orders: 700, totalIssues: 0, timeseries: [],
    dataAvailability: { salesDaysWithData: 30, ppcDaysWithData: 30 },
  };
  const RANGE = { startDate: '2026-11-10', endDate: '2026-12-09', dayCount: 30 };

  beforeEach(() => {
    jest.spyOn(PPCCampaignAnalysisService, 'getPPCKPISummary').mockResolvedValue(KPI);
    jest.spyOn(PPCCampaignAnalysisService, 'getTabCounts').mockResolvedValue({});
  });

  test('kpis keep total units and units from ads apart; no ambiguous unitsSold', async () => {
    const r = await AE.getAdsSummary(USER, RANGE);
    expect(r.kpis).toMatchObject({ totalUnitsOrdered: 2159, unitsFromAds: 808, totalOrderedProductSales: 38070.49 });
    expect(r.kpis).not.toHaveProperty('unitsSold');
  });

  test('fallback narration names both unit counts and the period used', async () => {
    const r = await AE.getAdsSummary(USER, RANGE);
    const text = await AE.narrateAdsResult(r, REPORTED, {}); // no LLM client → template
    expect(text).toContain('2026-11-10 to 2026-12-09');
    expect(text).toContain('2,159 units ordered');
    expect(text).toContain('808 units from ads');
    expect(text).toContain('$38,070.49');
  });

  test('fallback narration says when the period is shorter than asked', async () => {
    const r = await AE.getAdsSummary(USER, {
      startDate: '2026-12-01', endDate: '2026-12-12', dayCount: 12,
      requested: { startDate: '2026-12-01', endDate: '2026-12-31' },
      adjustedReason: 'Data is only available up to 2026-12-12.',
    });
    const text = await AE.narrateAdsResult(r, 'units sold for 1 Dec 2026 to 31 Dec 2026', {});
    expect(text).toContain('You asked for 2026-12-01 to 2026-12-31');
    expect(text).toContain('only available up to 2026-12-12');
  });

  test('total units unknown → not replaced by units from ads', async () => {
    PPCCampaignAnalysisService.getPPCKPISummary.mockResolvedValue({ ...KPI, totalUnitsOrdered: null });
    const r = await AE.getAdsSummary(USER, RANGE);
    const text = await AE.narrateAdsResult(r, REPORTED, {});
    expect(text).not.toContain('units ordered');
    expect(r.kpis.totalUnitsOrdered).toBeNull();
  });
});
