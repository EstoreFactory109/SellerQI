/**
 * The page reads the daily job's saved copy (milliseconds at any account size); it builds the
 * list live only for a small account, or when nothing is saved.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const mockGetStored = jest.fn();
jest.mock('../../../Services/AI/TopProductsService.js', () => ({
    COPY_VERSION: 2,
    getTopProducts: (...a) => mockGetStored(...a),
    buildDeterministicSelections: (products) => products.map((p, i) => ({ ...p, rank: i + 1, why: 'live wording' })),
}));
const mockRollup = jest.fn();
const mockCount = jest.fn();
jest.mock('../../../Services/Calculations/TaskOpportunityGroupsService.js', () => ({
    getTopProductsToFix: (...a) => mockRollup(...a),
    openTasksFilter: () => ({}),
}));
jest.mock('../../../models/MCP/TaskItemModel.js', () => ({ countDocuments: (...a) => mockCount(...a) }));

const { getTopProductsForMarketplace, LIVE_MAX_TASKS } = require('../../../Services/Calculations/TopProductsResolver.js');

const SAVED_V2 = { copyVersion: 2, tasksConsidered: 91796, products: [{ asin: 'B01', why: 'saved wording' }], shipments: [{ shipmentId: 'FBA1' }] };
const SAVED_V1 = { products: [{ asin: 'SHIPMENT:FBA1', why: 'old AI prose' }], tasksConsidered: 192 };
const LIVE = { success: true, products: [{ asin: 'B02', profitImpact: 10 }], shipments: [], potentialProfitImpact: 10, productsConsidered: 1, tasksConsidered: 192 };

beforeEach(() => { mockGetStored.mockReset(); mockRollup.mockReset().mockResolvedValue(LIVE); mockCount.mockReset().mockResolvedValue(50); });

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

    it('builds live when nothing is saved yet', async () => {
        mockGetStored.mockResolvedValue(null);
        mockCount.mockResolvedValue(30000);
        const { data, message } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(mockRollup).toHaveBeenCalledTimes(1);
        expect(data.products.map((p) => p.asin)).toEqual(['B02']);
        expect(message).toMatch(/not yet generated/);
    });

    it('reports no products when there is nothing to show', async () => {
        mockGetStored.mockResolvedValue(null);
        mockRollup.mockResolvedValue({ success: true, products: [], shipments: [] });
        const { data } = await getTopProductsForMarketplace('u', 'US', 'NA');
        expect(data.products).toEqual([]);
        expect(data.usedFallback).toBe(true);
    });
});
