/**
 * The Reimbursement page lists "Refunds where the item never came back" with the same cases and
 * amounts as the Dashboard, and counts them in the total it shows.
 */
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
jest.mock('../../Services/Calculations/Reimbursement.js', () => ({
    calculateShipmentDiscrepancy: async () => ({ data: [], totalReimbursement: 100 }),
    calculateLostInventoryReimbursement: async () => ({ data: [], totalExpectedAmount: 0 }),
    calculateDamagedInventoryReimbursement: async () => ({ data: [], totalExpectedAmount: 0 }),
    calculateDisposedInventoryReimbursement: async () => ({ data: [{ expectedAmount: 10 }], totalExpectedAmount: 10 }),
    loadSellerPricing: async () => null,
}));
jest.mock('../../Services/Calculations/RefundsNotReturned.js', () => ({ loadOpenRefundCases: jest.fn() }));
const { loadOpenRefundCases } = require('../../Services/Calculations/RefundsNotReturned.js');
const { getReimbursementSummary } = require('../../controllers/finance/ReimbursementController.js');

const cases = { data: [{ asin: 'A1', expectedAmount: 49.6, orders: ['111-2'] }, { asin: 'A2', expectedAmount: 35, orders: ['111-1'] }], count: 2, totalExpectedAmount: 84.6 };
// asyncHandler does not return the handler's promise: resolve when the response is sent.
const call = (query = {}) => new Promise((resolve, reject) => {
    const res = { status: jest.fn(() => res), json: jest.fn((body) => resolve(body.data)) };
    getReimbursementSummary({ userId: 'u1', country: 'US', region: 'NA', query }, res, reject);
});

beforeEach(() => loadOpenRefundCases.mockResolvedValue(cases));

test('the page gets the refund cases and they count in the total', async () => {
    const data = await call();
    expect(loadOpenRefundCases).toHaveBeenCalledWith('u1', 'US', 'NA');
    expect(data.refundsNotReturned).toEqual(cases);
    expect(data.totalRecoverable).toBeCloseTo(194.6);
    expect(data.discrepanciesFound).toBe(3);
});

test('summaryOnly keeps the count and total, not the rows', async () => {
    const data = await call({ summaryOnly: 'true' });
    expect(data.refundsNotReturned).toEqual({ data: [], count: 2, totalExpectedAmount: 84.6 });
    expect(data.totalRecoverable).toBeCloseTo(194.6);
});

test('refund cases failing to load leave the rest of the page working', async () => {
    loadOpenRefundCases.mockRejectedValue(new Error('down'));
    const data = await call();
    expect(data.refundsNotReturned).toEqual({ data: [], count: 0, totalExpectedAmount: 0 });
    expect(data.totalRecoverable).toBe(110);
});
