/**
 * The page reads the daily job's saved copy (milliseconds at any account size); it builds the
 * list live only for a small account, or when nothing is saved.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const mockGetStored = jest.fn();
const mockRebuild = jest.fn();
jest.mock('../../../Services/AI/TopProductsService.js', () => ({
    COPY_VERSION: 2,
    getTopProducts: (...a) => mockGetStored(...a),
    calculateAndStoreTopProducts: (...a) => mockRebuild(...a),
    buildDeterministicSelections: (products) => products.map((p, i) => ({ ...p, rank: i + 1, why: 'live wording' })),
}));
const mockRollup = jest.fn();
const mockCount = jest.fn();
jest.mock('../../../Services/Calculations/TaskOpportunityGroupsService.js', () => ({
    getTopProductsToFix: (...a) => mockRollup(...a),
    openTasksFilter: () => ({}),
}));
jest.mock('../../../models/MCP/TaskItemModel.js', () => ({ countDocuments: (...a) => mockCount(...a) }));
const mockClearCaches = jest.fn();
jest.mock('../../../middlewares/redisCache.js', () => ({ clearTaskViewCaches: (...a) => mockClearCaches(...a) }));

const { getTopProductsForMarketplace, LIVE_MAX_TASKS } = require('../../../Services/Calculations/TopProductsResolver.js');
const { resetBackgroundState } = require('../../../Services/Calculations/TaskViewsFreshness.js');
const flush = () => new Promise((r) => setImmediate(r));

const SAVED_V2 = { copyVersion: 2, tasksConsidered: 91796, products: [{ asin: 'B01', why: 'saved wording' }], shipments: [{ shipmentId: 'FBA1' }] };
const SAVED_V1 = { products: [{ asin: 'SHIPMENT:FBA1', why: 'old AI prose' }], tasksConsidered: 192 };
const LIVE = { success: true, products: [{ asin: 'B02', profitImpact: 10 }], shipments: [], potentialProfitImpact: 10, productsConsidered: 1, tasksConsidered: 192 };

beforeEach(() => {
    resetBackgroundState();
    mockGetStored.mockReset();
    mockRebuild.mockReset().mockResolvedValue({ success: true });
    mockRollup.mockReset().mockResolvedValue(LIVE);
    mockCount.mockReset().mockResolvedValue(50);
    mockClearCaches.mockReset().mockResolvedValue();
});
// Background rebuilds a test started run before the next test resets the mocks.
afterEach(flush);

describe('getTopProductsForMarketplace', () => {
    it('serves a current-format saved copy as it is, without touching the tasks', async () => {
        mockGetStored.mockResolvedValue(SAVED_V2);
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(data.products).toEqual(SAVED_V2.products);
        expect(data.shipments).toEqual(SAVED_V2.shipments);
        expect(mockRollup).not.toHaveBeenCalled();
        expect(mockCount).not.toHaveBeenCalled();
    });

    it('builds live for a small account whose saved copy is old-format', async () => {
        mockGetStored.mockResolvedValue(SAVED_V1);
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(mockRollup).toHaveBeenCalledTimes(1);
        expect(data.products.map((p) => p.asin)).toEqual(['B02']);
        expect(data.awaitingRefresh).toBeUndefined();
    });

    it('keeps showing the old copy (flagged) for a large account until the daily run replaces it', async () => {
        mockGetStored.mockResolvedValue({ ...SAVED_V1, tasksConsidered: LIVE_MAX_TASKS + 1 });
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(mockRollup).not.toHaveBeenCalled();
        expect(data.awaitingRefresh).toBe(true);
        expect(data.products).toEqual(SAVED_V1.products);
        expect(data.shipments).toEqual([]);
    });

    it('builds live when nothing is saved yet (small account)', async () => {
        mockGetStored.mockResolvedValue(null);
        const { data, message } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(mockRollup).toHaveBeenCalledTimes(1);
        expect(data.products.map((p) => p.asin)).toEqual(['B02']);
        expect(message).toMatch(/not yet generated/);
    });

    it('a large account with nothing saved answers at once (preparing) and builds its first copy in the background', async () => {
        mockGetStored.mockResolvedValue(null);
        mockCount.mockResolvedValue(91796);
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(mockRollup).not.toHaveBeenCalled(); // the page did not wait 20 s
        expect(data).toMatchObject({ preparing: true, awaitingRefresh: true, products: [], shipments: [], currencyCode: 'USD' });
        await flush(); await flush();
        expect(mockRebuild).toHaveBeenCalledWith('u', 'US', 'NA', 'manual');
        // Once saved, the cached answers go so the next load reads the new copy.
        expect(mockClearCaches).toHaveBeenCalledWith('u', 'US', 'NA');
    });

    it('reports no products when there is nothing to show', async () => {
        mockGetStored.mockResolvedValue(null);
        mockRollup.mockResolvedValue({ success: true, products: [], shipments: [] });
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(data.products).toEqual([]);
        expect(data.usedFallback).toBe(true);
    });

    it('a fresh saved copy starts no rebuild', async () => {
        mockGetStored.mockResolvedValue({ ...SAVED_V2, generatedAt: '2026-12-08T02:00:00Z', tasksChangedAt: '2026-12-08T01:00:00Z' });
        await getTopProductsForMarketplace('u', 'US', 'NA');
        await flush();
        expect(mockRebuild).not.toHaveBeenCalled();
    });

    it('a large account whose copy a task change made out of date: saved copy now, fresh one rebuilt in the background', async () => {
        mockGetStored.mockResolvedValue({ ...SAVED_V2, generatedAt: '2026-12-08T02:00:00Z', tasksChangedAt: '2026-12-08T09:30:00Z' });
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(data.awaitingRefresh).toBe(true);
        expect(data.products).toEqual(SAVED_V2.products);
        expect(mockRollup).not.toHaveBeenCalled();
        await flush();
        expect(mockRebuild).toHaveBeenCalledWith('u', 'US', 'NA', 'manual');
        // A burst of page loads starts one rebuild, not one each.
        await getTopProductsForMarketplace('u', 'US', 'NA');
        await flush();
        expect(mockRebuild).toHaveBeenCalledTimes(1);
    });

    it('a small account whose copy is out of date is built live, and a fresh copy is saved', async () => {
        mockGetStored.mockResolvedValue({ ...SAVED_V2, tasksConsidered: 150, generatedAt: '2026-12-08T02:00:00Z', tasksChangedAt: '2026-12-08T09:30:00Z' });
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(mockRollup).toHaveBeenCalledTimes(1);
        expect(data.products.map((p) => p.asin)).toEqual(['B02']);
        await flush();
        expect(mockRebuild).toHaveBeenCalledTimes(1);
    });
});
