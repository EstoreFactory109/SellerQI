/**
 * "Products sold in the period" for Your Products: the same window and the same ASINs as the Dashboard.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
let mockDistinctArgs = null;
let mockDistinctResult = [];
jest.mock('../../../models/finance/DailySkuFinanceModel.js', () => ({
    aggregate: async (pipeline) => { mockDistinctArgs = pipeline; return mockDistinctResult; },
}));
jest.mock('../../../models/finance/DailyOverheadFinanceModel.js', () => ({}));
jest.mock('../../../models/finance/AsinRelationshipModel.js', () => ({}));
jest.mock('../../../models/finance/FinanceSyncLogModel.js', () => ({}));
jest.mock('../../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js', () => ({}));
jest.mock('../../../utils/taxReclaim.js', () => ({ getReclaimsVat: async () => null }));
let mockTracking = null;
jest.mock('../../../models/system/DataFetchTrackingModel.js', () => ({
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => mockTracking }) }) }),
}));

const { getSoldAsins } = require('../../../Services/Finance/FinanceDashboardReadService.js');
const { resolveDefaultDataWindow, defaultWindow } = require('../../../Services/Finance/defaultDataWindow.js');

describe('getSoldAsins', () => {
    const row = (asin, units, productSales) => ({ _id: asin, units, productSales });
    it('counts products with units or sales, once each, whatever the case; skips blank ASINs', async () => {
        mockDistinctResult = [row('B0AAA', 2, 40), row('b0aaa', 1, 20), row(' B0BBB ', 0, 15), row('', 5, 50), row(null, 1, 1), row('B0CCC', 3, 0)];
        const asins = await getSoldAsins({ userId: '507f1f77bcf86cd799439011', country: 'US', region: 'NA', startDate: '2026-11-03', endDate: '2026-12-02' });
        expect(asins.sort()).toEqual(['B0AAA', 'B0BBB', 'B0CCC']);
    });
    it('products that only had ad spend, or only refunds, did not sell', async () => {
        mockDistinctResult = [row('ADS_ONLY', 0, 0), row('REFUNDED', 0, -30), row('SOLD', 1, 10)];
        const asins = await getSoldAsins({ userId: '507f1f77bcf86cd799439011', country: 'US', region: 'NA', startDate: '2026-11-03', endDate: '2026-12-02' });
        expect(asins).toEqual(['SOLD']);
    });
    it('uses the marketplace and date range of the Dashboard', async () => {
        mockDistinctResult = [];
        await getSoldAsins({ userId: '507f1f77bcf86cd799439011', country: 'CA', region: 'NA', startDate: '2026-11-03', endDate: '2026-12-02' });
        expect(mockDistinctArgs[0].$match).toMatchObject({ country: 'CA', region: 'NA', date: { $gte: '2026-11-03', $lte: '2026-12-02' } });
    });
});

describe('resolveDefaultDataWindow', () => {
    it('is the marketplace data window when a fetch is on record', async () => {
        mockTracking = { dataRange: { startDate: '2026-11-02T00:00:00.000Z', endDate: '2026-12-01' } };
        expect(await resolveDefaultDataWindow('u', 'US', 'NA')).toEqual({ startDate: '2026-11-02', endDate: '2026-12-01', tracked: true });
    });
    it('falls back to the 30 days ending yesterday', async () => {
        mockTracking = null;
        const w = await resolveDefaultDataWindow('u', 'US', 'NA');
        expect(w.tracked).toBe(false);
        expect(w).toMatchObject(defaultWindow());
    });
    it('the default window is 30 days ending yesterday (UTC)', () => {
        expect(defaultWindow(new Date('2026-12-03T10:00:00Z'))).toEqual({ startDate: '2026-11-03', endDate: '2026-12-02' });
    });
});
