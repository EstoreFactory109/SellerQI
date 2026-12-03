/**
 * Your Products' per-ASIN sales use the marketplace's own data window (DataFetchTracking), the same
 * window the Dashboard's default and the Product Details page use, instead of a fixed 30 days ending
 * yesterday (which differed by a day when the sync lags, and by months for a frozen account).
 */
const mockGetAsinFinance = jest.fn();
jest.mock('../../Services/Finance/AsinFinanceWindowService.js', () => ({
    getAsinFinanceForWindow: (...a) => mockGetAsinFinance(...a),
    DEFAULT_WINDOW_DAYS: 30,
}));
let mockTracking = null;
jest.mock('../../models/system/DataFetchTrackingModel.js', () => ({
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => mockTracking }) }) }),
}));
jest.mock('../../Services/Calculations/ProfitabilityService.js', () => ({ getAsinPpcSalesFromEconomics: jest.fn(), fetchProfitabilityData: jest.fn() }));
jest.mock('../../models/MCP/EconomicsMetricsModel.js', () => ({ findLatest: () => Promise.resolve(null) }));
jest.mock('../../models/MCP/BuyBoxDataModel.js', () => ({ findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }) }));
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const { buildAsinSalesMap } = require('../../controllers/analytics/PageWiseDataController.js');

beforeEach(() => { mockGetAsinFinance.mockReset(); mockGetAsinFinance.mockResolvedValue({ B0AAA: { sales: 100 } }); });

it('asks for the marketplace\'s own data window and labels the figure with its length', async () => {
    mockTracking = { dataRange: { startDate: '2026-11-02', endDate: '2026-12-01' } };
    const map = await buildAsinSalesMap('507f1f77bcf86cd799439011', 'NA', 'US');
    expect(mockGetAsinFinance).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'US', 'NA', '2026-11-02', '2026-12-01');
    expect(map.get('B0AAA')).toMatchObject({ amount: 100, windowDays: 30 });
});

it('a frozen account reports the window its data is actually in', async () => {
    mockTracking = { dataRange: { startDate: '2026-02-01', endDate: '2026-03-03' } };
    await buildAsinSalesMap('507f1f77bcf86cd799439011', 'NA', 'US');
    expect(mockGetAsinFinance).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'US', 'NA', '2026-02-01', '2026-03-03');
});

it('no tracking window keeps the 30-day default', async () => {
    mockTracking = null;
    const map = await buildAsinSalesMap('507f1f77bcf86cd799439011', 'NA', 'US');
    expect(mockGetAsinFinance).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'US', 'NA', null, null);
    expect(map.get('B0AAA').windowDays).toBe(30);
});
