/**
 * The all-marketplaces "money Amazon owes you" follows a picked date range like the Dashboard;
 * with no range it stays the last 30 days. Shipment discrepancies are always all-time.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
jest.mock('../../../Services/Calculations/Reimbursement.js', () => ({
    calculateShipmentDiscrepancy: (async () => ({ totalReimbursement: 50 })),
    calculateLostInventoryReimbursement: (async () => ({ data: [
        { date: '2026-11-20', expectedAmount: 10 }, { date: '2026-10-01', expectedAmount: 100 }, { date: null, expectedAmount: 1 },
    ] })),
    calculateDamagedInventoryReimbursement: (async () => ({ data: [{ date: '2026-11-28', expectedAmount: 5 }] })),
    calculateDisposedInventoryReimbursement: (async () => ({ data: [] })),
}));
jest.mock('../../../Services/Calculations/RefundsNotReturned.js', () => ({
    loadOpenRefundCases: (async () => ({ data: [], count: 2, totalExpectedAmount: 20 })),
}));
const { getExpectedReimbursements, isWithinRange, reimbursementWindowFor } = require('../../../Services/Calculations/MarketplaceComparisonService.js');

const NOW = new Date('2026-12-02T12:00:00Z');

describe('getExpectedReimbursements', () => {
    it('given the marketplace\'s Dashboard window, counts that window (edges inclusive), as a picked range does', async () => {
        // Dashboard window 2026-11-20 .. 2026-11-28 (the last data pull), now = 2 Dec
        const r = await getExpectedReimbursements('u', 'US', 'NA', NOW, { startDate: '2026-11-20', endDate: '2026-11-28' });
        expect(r).toMatchObject({ shipment: 50, lost: 11, damaged: 5, refunds: 20, total: 86 });
        const edge = await getExpectedReimbursements('u', 'US', 'NA', NOW, { startDate: '2026-11-21', endDate: '2026-11-27' });
        expect(edge).toMatchObject({ lost: 1, damaged: 0 }); // 20 Nov and 28 Nov fall just outside; the undated item still counts
    });
    it('no window known = last 30 days (older items left out, undated kept, shipments all-time)', async () => {
        const r = await getExpectedReimbursements('u', 'US', 'NA', NOW);
        // Refund cases never returned are open cases: counted in every window, like shipments.
        expect(r).toMatchObject({ shipment: 50, lost: 11, damaged: 5, refunds: 20, total: 86 });
    });
    it('a picked range filters the claims by date', async () => {
        const r = await getExpectedReimbursements('u', 'US', 'NA', NOW, { startDate: '2026-09-25', endDate: '2026-10-05' });
        expect(r).toMatchObject({ shipment: 50, lost: 101, damaged: 0, refunds: 20, total: 171 });
    });
});

describe('isWithinRange', () => {
    it('is inclusive, keeps undated items, and treats MM/YYYY as any day of that month', () => {
        expect(isWithinRange('2026-10-05', '2026-10-01', '2026-10-05')).toBe(true);
        expect(isWithinRange('2026-10-06', '2026-10-01', '2026-10-05')).toBe(false);
        expect(isWithinRange(null, '2026-10-01', '2026-10-05')).toBe(true);
        expect(isWithinRange('10/2026', '2026-10-20', '2026-11-05')).toBe(true);
        expect(isWithinRange('08/2026', '2026-10-20', '2026-11-05')).toBe(false);
    });
});

describe('reimbursementWindowFor', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    it('a picked range is used as picked, however old', () => {
        expect(reimbursementWindowFor({ startDate: '2026-05-01', endDate: '2026-05-31' }, true, now)).toEqual({ startDate: '2026-05-01', endDate: '2026-05-31' });
    });
    it('the Dashboard window is used while it is current (ends within 3 days of today)', () => {
        expect(reimbursementWindowFor({ startDate: '2026-11-08', endDate: '2026-12-07' }, false, now)).toEqual({ startDate: '2026-11-08', endDate: '2026-12-07' });
        expect(reimbursementWindowFor({ startDate: '2026-11-06', endDate: '2026-12-06' }, false, now)).toEqual({ startDate: '2026-11-06', endDate: '2026-12-06' });
    });
    it('a stale Dashboard window (data stopped syncing) falls back to the last 30 days (null)', () => {
        expect(reimbursementWindowFor({ startDate: '2026-11-05', endDate: '2026-12-05' }, false, now)).toBeNull();
        expect(reimbursementWindowFor({ startDate: '2026-05-09', endDate: '2026-06-07' }, false, now)).toBeNull();
    });
    it('no window known: null', () => {
        expect(reimbursementWindowFor(null, false, now)).toBeNull();
        expect(reimbursementWindowFor({}, true, now)).toBeNull();
    });
});
