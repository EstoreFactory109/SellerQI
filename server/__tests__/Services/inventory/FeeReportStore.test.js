const { isOwnStoreRow, ownStoreRows } = require('../../../Services/inventory/FeeReportStore.js');

describe('fee report rows for the account\'s own store', () => {
    const rows = [
        { sku: 'A', 'amazon-store': 'MX', currency: 'MXN' },
        { sku: 'A', 'amazon-store': 'US', currency: 'USD' },
        { sku: 'A', 'amazon-store': 'CA', currency: 'CAD' },
        { sku: 'B', 'amazon-store': 'GB', currency: 'GBP' },
    ];

    test('keeps only the store of the account (Amazon writes GB for the UK)', () => {
        expect(ownStoreRows(rows, 'US').map((r) => r['amazon-store'])).toEqual(['US']);
        expect(ownStoreRows(rows, 'CA').map((r) => r['amazon-store'])).toEqual(['CA']);
        expect(ownStoreRows(rows, 'UK').map((r) => r['amazon-store'])).toEqual(['GB']);
    });

    test('falls back to the currency column when the store column is missing', () => {
        expect(isOwnStoreRow({ currency: 'CAD' }, 'CA')).toBe(true);
        expect(isOwnStoreRow({ currency: 'MXN' }, 'US')).toBe(false);
    });

    test('older rows with no store information are all kept', () => {
        const old = [{ sku: 'A' }, { sku: 'B' }];
        expect(isOwnStoreRow(old[0], 'US')).toBeNull();
        expect(ownStoreRows(old, 'US')).toEqual(old);
    });

    test('not an array gives an empty list', () => {
        expect(ownStoreRows(null, 'US')).toEqual([]);
    });
});
