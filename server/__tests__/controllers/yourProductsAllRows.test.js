/**
 * Your Products tabs can return EVERY row in one pass (the background export), and the paged tab endpoints
 * answer exactly as before. Paged: a $facet with the total and one page. All: sort + project only (a $facet
 * result is one document capped at 16 MB), sku as a tiebreaker, FBA stock looked up in slices of 1,000 SKUs.
 */
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
jest.mock('../../Services/Finance/AsinFinanceWindowService.js', () => ({ getAsinFinanceForWindow: async () => ({}), DEFAULT_WINDOW_DAYS: 30 }));
jest.mock('../../models/system/DataFetchTrackingModel.js', () => ({
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }),
}));
jest.mock('../../Services/Calculations/ProfitabilityService.js', () => ({ getAsinPpcSalesFromEconomics: jest.fn(), fetchProfitabilityData: jest.fn() }));
jest.mock('../../models/MCP/EconomicsMetricsModel.js', () => ({ findLatest: () => Promise.resolve(null) }));
jest.mock('../../models/MCP/BuyBoxDataModel.js', () => ({ findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }) }));

const mockAggregate = jest.fn();
jest.mock('../../models/user-auth/sellerCentralModel.js', () => ({ aggregate: (...a) => mockAggregate(...a) }));
jest.mock('../../models/seller-performance/NumberOfProductReviewsModel.js', () => ({
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => ({ Products: [{ asin: 'B0A1', product_photos: ['p1.jpg'], product_num_ratings: '5', product_star_ratings: '4.5', product_title: 'T1' }] }) }) }) }),
}));
jest.mock('../../models/system/IssuesDataChunksModel.js', () => ({ getFieldData: async () => [] }));
const mockEnrich = jest.fn();
jest.mock('../../Services/inventory/AmazonInventoryDisplayMapper.js', () => ({ enrichProductsWithFbaInventory: (...a) => mockEnrich(...a) }));
jest.mock('../../models/seller-performance/APlusContentModel.js', () => ({ findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => ({ ApiContentDetails: [] }) }) }) }) }));
jest.mock('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js', () => ({
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }),
    aggregate: async () => [],
}));

const C = require('../../controllers/analytics/PageWiseDataController.js');

const USER = '507f1f77bcf86cd799439011';
const base = { userId: USER, region: 'NA', country: 'US' };
// Mongoose's Aggregate is thenable and has allowDiskUse().
const agg = (rows) => { const p = Promise.resolve(rows); p.allowDiskUse = () => p; return p; };
const raw = (n, over = () => ({})) => Array.from({ length: n }, (_, i) => ({ asin: `B0A${i}`, sku: `SKU${i}`, itemName: `Item ${i}`, price: '9.99', status: 'Active', quantity: 5, issueCount: 0, issues: [], ...over(i) }));
const hasStage = (pipeline, key) => pipeline.some((s) => Object.keys(s).includes(key));
const facetOf = (pipeline) => pipeline.find((s) => s.$facet)?.$facet;

beforeEach(() => {
    mockAggregate.mockReset();
    mockEnrich.mockReset();
    mockEnrich.mockImplementation(async (list) => list.map((p) => ({ ...p, fbaInventory: { available: 1 } })));
});

describe('Active tab', () => {
    it('paged: one $facet with the total and a page; the answer has the same shape as before', async () => {
        mockAggregate.mockReturnValue(agg([{ count: [{ total: 250 }], products: raw(20) }]));
        const out = await C.buildActiveProductRows({ ...base, page: 2, limit: 20 });
        const pipeline = mockAggregate.mock.calls[0][0];
        const facet = facetOf(pipeline);
        expect(facet.products).toEqual(expect.arrayContaining([{ $skip: 20 }, { $limit: 20 }]));
        expect(facet.count).toEqual([{ $count: 'total' }]);
        expect(out.pagination).toEqual({ page: 2, limit: 20, totalItems: 250, totalPages: 13, hasMore: true });
        expect(out.products).toHaveLength(20);
        expect(out.products[0]).toMatchObject({ asin: 'B0A0', title: 'Item 0', status: 'Active', image: null, has_b2b_pricing: false });
        // the photo / ratings come from the reviews document, matched by ASIN
        expect(out.products[1]).toMatchObject({ asin: 'B0A1', image: 'p1.jpg', numRatings: '5', starRatings: '4.5' });
    });

    it('all: no $facet or skip, sku tiebreaker, every row, one page', async () => {
        mockAggregate.mockReturnValue(agg(raw(2500)));
        const out = await C.buildActiveProductRows({ ...base, all: true });
        const pipeline = mockAggregate.mock.calls[0][0];
        expect(hasStage(pipeline, '$facet')).toBe(false);
        expect(hasStage(pipeline, '$skip')).toBe(false);
        expect(pipeline.find((s) => s.$sort).$sort).toEqual({ 'sellerAccount.products.asin': 1, 'sellerAccount.products.sku': 1 });
        expect(out.products).toHaveLength(2500);
        expect(out.pagination).toEqual({ page: 1, limit: 2500, totalItems: 2500, totalPages: 1, hasMore: false });
    });

    it('all: FBA stock is looked up in slices of 1,000 SKUs and every row is enriched', async () => {
        mockAggregate.mockReturnValue(agg(raw(2500)));
        const out = await C.buildActiveProductRows({ ...base, all: true });
        expect(mockEnrich.mock.calls.map((c) => c[0].length)).toEqual([1000, 1000, 500]);
        expect(out.products.every((p) => p.fbaInventory?.available === 1)).toBe(true);
    });

    it('nothing to return keeps the empty answer', async () => {
        mockAggregate.mockReturnValue(agg([]));
        const out = await C.buildActiveProductRows({ ...base, all: true });
        expect(out.products).toEqual([]);
        expect(out.pagination).toMatchObject({ totalItems: 0, totalPages: 0, hasMore: false });
    });
});

describe('Non-sellable tab', () => {
    const rows = [
        ...raw(3, (i) => ({ status: 'Inactive', sku: `I${i}`, asin: `B0I${i}` })),
        ...raw(2, (i) => ({ status: 'Incomplete', sku: `C${i}`, asin: `B0C${i}` })),
        ...raw(4, (i) => ({ status: 'Active', quantity: 0, sku: `Z${i}`, asin: `B0Z${i}` })),
    ];

    it('all: the inactive / incomplete / zero-availability counts come from the rows', async () => {
        mockAggregate.mockReturnValue(agg(rows));
        const out = await C.buildNonSellableProductRows({ ...base, all: true });
        expect(out.counts).toEqual({ inactive: 3, incomplete: 2, zeroAvailability: 4 });
        expect(out.products).toHaveLength(9);
        expect(out.products.filter((p) => p.issues[0] === 'This product has 0 availability (out of stock).')).toHaveLength(4);
        expect(mockAggregate.mock.calls[0][0].find((s) => s.$sort).$sort).toEqual({ 'sellerAccount.products.status': 1, 'sellerAccount.products.asin': 1, 'sellerAccount.products.sku': 1 });
    });

    it('paged: counts come from the facet, as before', async () => {
        mockAggregate.mockReturnValue(agg([{ count: [{ total: 9 }], inactiveCount: [{ total: 3 }], incompleteCount: [{ total: 2 }], zeroAvailabilityCount: [{ total: 4 }], products: rows.slice(0, 5) }]));
        const out = await C.buildNonSellableProductRows({ ...base, page: 1, limit: 5 });
        expect(out.counts).toEqual({ inactive: 3, incomplete: 2, zeroAvailability: 4 });
        expect(out.pagination).toEqual({ page: 1, limit: 5, totalItems: 9, totalPages: 2, hasMore: true });
        expect(facetOf(mockAggregate.mock.calls[0][0])).toHaveProperty('inactiveCount');
    });
});

describe('Without A+ and Not targeted tabs (one row per ASIN)', () => {
    const grouped = (n) => raw(n, (i) => ({ skus: [`SKU${i}`] }));

    it.each([
        ['buildWithoutAPlusProductRows', 'hasAPlus'],
        ['buildNotTargetedProductRows', 'isTargetedInAds'],
    ])('%s all: sorted by the grouped ASIN, no $facet, every row, FBA not looked up (as before)', async (fn, flag) => {
        mockAggregate.mockReturnValue(agg(grouped(1200)));
        const out = await C[fn]({ ...base, all: true });
        const pipeline = mockAggregate.mock.calls[0][0];
        expect(hasStage(pipeline, '$facet')).toBe(false);
        expect(pipeline.find((s) => s.$sort).$sort).toEqual({ _id: 1 });
        expect(out.products).toHaveLength(1200);
        expect(out.products[0][flag]).toBe(false);
        expect(out.pagination).toMatchObject({ page: 1, limit: 1200, totalItems: 1200, totalPages: 1, hasMore: false });
        expect(mockEnrich).not.toHaveBeenCalled();
    });

    it('paged keeps the facet', async () => {
        mockAggregate.mockReturnValue(agg([{ count: [{ total: 300 }], products: grouped(100) }]));
        const out = await C.buildWithoutAPlusProductRows({ ...base, page: 3, limit: 100 });
        expect(facetOf(mockAggregate.mock.calls[0][0]).products).toEqual(expect.arrayContaining([{ $skip: 200 }, { $limit: 100 }]));
        expect(out.pagination).toEqual({ page: 3, limit: 100, totalItems: 300, totalPages: 3, hasMore: false });
    });
});

describe('the tab endpoints answer as before', () => {
    const call = (fn, query) => new Promise((resolve, reject) => {
        const res = { status: jest.fn(() => res), json: jest.fn((b) => resolve(b)) };
        fn({ userId: USER, country: 'US', region: 'NA', query }, res, reject);
    });

    it('Active, with rows and with none (the message differs, as it always did)', async () => {
        mockAggregate.mockReturnValue(agg([{ count: [{ total: 3 }], products: raw(3) }]));
        let body = await call(C.getYourProductsActiveV3, { page: '1', limit: '20' });
        expect(body.message).toBe('Active products retrieved');
        expect(body.data.pagination).toEqual({ page: 1, limit: 20, totalItems: 3, totalPages: 1, hasMore: false });
        mockAggregate.mockReturnValue(agg([{ count: [], products: [] }]));
        body = await call(C.getYourProductsActiveV3, { page: '1', limit: '20' });
        expect(body.message).toBe('Sellable products retrieved');
        expect(body.data.products).toEqual([]);
    });

    it('limit stays capped at 100 on the endpoint', async () => {
        mockAggregate.mockReturnValue(agg([{ count: [{ total: 500 }], products: raw(100) }]));
        const body = await call(C.getYourProductsWithoutAPlusV3, { page: '1', limit: '9999' });
        expect(body.data.pagination.limit).toBe(100);
        expect(body.message).toBe('Products without A+ retrieved');
    });
});
