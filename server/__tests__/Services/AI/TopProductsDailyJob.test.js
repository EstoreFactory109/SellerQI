/**
 * The daily job saves the deterministic list (no OpenAI call), with shipments and the
 * current format version; an old-format record is never skipped by the throttle.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const mockOpenAI = jest.fn();
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockOpenAI } } })));
const mockGetForAccount = jest.fn();
const mockUpsert = jest.fn(async (u, c, r, payload) => payload);
jest.mock('../../../models/system/TopProductsModel.js', () => ({
    getForAccount: (...a) => mockGetForAccount(...a),
    upsertForAccount: (...a) => mockUpsert(...a),
}));
const mockRollup = jest.fn();
jest.mock('../../../Services/Calculations/TaskOpportunityGroupsService.js', () => ({ getTopProductsToFix: (...a) => mockRollup(...a) }));

process.env.OPENAI_API_KEY = 'test-key';
const { calculateAndStoreTopProducts, COPY_VERSION } = require('../../../Services/AI/TopProductsService.js');

const RANKED = {
    success: true,
    products: [{
        asin: 'B0CZJLV573', productName: 'Card Game', profitImpact: 0, profitGap: 0, adWasteComponent: 0, lostSales: 0, oneTimeRecoverable: 25,
        capitalTiedUp: 0, taskCount: 1, adsTaskCount: 0, categories: ['inventory'],
        issues: [{ errorCategory: 'inventory', errorType: 'refund_not_returned', kind: 'one_time', count: 1, amount: 25, title: 'Refunds where the item never came back', action: 'File a claim for each order before 120 days' }],
    }],
    shipments: [{ shipmentId: 'FBA19SRFTYF4', shipmentName: 'FBA ASDN', unitsShort: 4, unitsSent: 20, unitsReceived: 16, claimValue: 59.96, estimated: true }],
    potentialProfitImpact: 0, oneTimeRecoverable: 84.96, productsConsidered: 1, tasksConsidered: 2,
};

beforeEach(() => { mockOpenAI.mockReset(); mockUpsert.mockClear(); mockGetForAccount.mockReset().mockResolvedValue(null); mockRollup.mockReset().mockResolvedValue(RANKED); });

describe('calculateAndStoreTopProducts (daily job)', () => {
    it('saves wording written from the real issue type, shipments and the current version, without calling OpenAI', async () => {
        await calculateAndStoreTopProducts('u', 'US', 'NA', 'schedule', { minIntervalHours: 0 });
        expect(mockOpenAI).not.toHaveBeenCalled();
        const saved = mockUpsert.mock.calls[0][3];
        expect(saved.copyVersion).toBe(COPY_VERSION);
        expect(saved.shipments).toEqual(RANKED.shipments);
        expect(saved.products[0].why).toContain('Refunds where the item never came back');
        expect(saved.products[0].action).toBe('File a claim for each order before 120 days');
        expect(saved.products[0].issues).toHaveLength(1);
        expect(saved.model).toBe('');
        expect(saved.usedFallback).toBe(false);
    });

    it('skips a recent current-format record', async () => {
        mockGetForAccount.mockResolvedValue({ generatedAt: new Date(), copyVersion: COPY_VERSION });
        const r = await calculateAndStoreTopProducts('u', 'US', 'NA', 'schedule', { minIntervalHours: 6 });
        expect(r.skippedByThrottle).toBe(true);
        expect(mockUpsert).not.toHaveBeenCalled();
    });

    it('rebuilds a recent record that is still in the old format', async () => {
        mockGetForAccount.mockResolvedValue({ generatedAt: new Date() });
        const r = await calculateAndStoreTopProducts('u', 'US', 'NA', 'schedule', { minIntervalHours: 6 });
        expect(r.skippedByThrottle).toBeUndefined();
        expect(mockUpsert).toHaveBeenCalledTimes(1);
    });

    it('keeps the shipments of an account that has no products', async () => {
        mockRollup.mockResolvedValue({ ...RANKED, products: [] });
        await calculateAndStoreTopProducts('u', 'US', 'NA', 'schedule', { minIntervalHours: 0 });
        const saved = mockUpsert.mock.calls[0][3];
        expect(saved.products).toEqual([]);
        expect(saved.shipments).toEqual(RANKED.shipments);
        expect(saved.copyVersion).toBe(COPY_VERSION);
    });
});
