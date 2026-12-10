/**
 * The Reimbursement page and its CSV need every row, not the first 20 of each list. "limit=all"
 * returns them all; the plain request keeps the 20-row default and a number is still capped at 100.
 */
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const rows = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ shipmentId: `S${i}`, sellerSKU: `SKU${i}`, quantityShipped: 5, quantityReceived: 4, expectedAmount: 1, date: '2026-10-01', ...extra }));
jest.mock('../../Services/Calculations/Reimbursement.js', () => ({
    calculateShipmentDiscrepancy: async () => ({ data: rows(285), totalReimbursement: 285 }),
    calculateLostInventoryReimbursement: async () => ({ data: rows(130, { asin: 'A', sku: 'S' }), totalExpectedAmount: 130 }),
    calculateDamagedInventoryReimbursement: async () => ({ data: [], totalExpectedAmount: 0 }),
    calculateDisposedInventoryReimbursement: async () => ({ data: [], totalExpectedAmount: 0 }),
    loadSellerPricing: async () => null,
}));
jest.mock('../../Services/Calculations/RefundsNotReturned.js', () => ({ loadOpenRefundCases: async () => ({ data: [], count: 0, totalExpectedAmount: 0 }) }));
const { getReimbursementSummary, resolveReimbursementLimit, MAX_ALL_ROWS } = require('../../controllers/finance/ReimbursementController.js');

const call = (query = {}) => new Promise((resolve, reject) => {
    const res = { status: jest.fn(() => res), json: jest.fn((body) => resolve(body.data)) };
    getReimbursementSummary({ userId: 'u1', country: 'US', region: 'NA', query }, res, reject);
});

describe('resolveReimbursementLimit', () => {
    test.each([
        [undefined, 20], ['', 20], ['abc', 20], ['0', 20], ['5', 5], ['100', 100], ['500', 100], ['-3', 1],
        ['all', MAX_ALL_ROWS], ['ALL', MAX_ALL_ROWS],
    ])('%p -> %p', (raw, want) => expect(resolveReimbursementLimit(raw)).toBe(want));
});

test('with no limit the lists stop at 20 rows but report the true count', async () => {
    const d = await call();
    expect(d.feeProtector.backendShipmentItems.data).toHaveLength(20);
    expect(d.feeProtector.backendShipmentItems.count).toBe(285);
    expect(d.feeProtector.backendShipmentItems.pagination.hasMore).toBe(true);
});

test('limit=all returns every row of every list, with the same totals', async () => {
    const d = await call({ limit: 'all' });
    expect(d.feeProtector.backendShipmentItems.data).toHaveLength(285);
    expect(d.feeProtector.backendShipmentItems.count).toBe(285);
    expect(d.feeProtector.backendShipmentItems.totalExpectedAmount).toBe(285);
    expect(d.feeProtector.backendShipmentItems.pagination.hasMore).toBe(false);
    expect(d.backendLostInventory.data).toHaveLength(130);
    expect(d.backendLostInventory.pagination.hasMore).toBe(false);
});

test('a number above 100 is still capped at 100', async () => {
    const d = await call({ limit: '500' });
    expect(d.feeProtector.backendShipmentItems.data).toHaveLength(100);
});
