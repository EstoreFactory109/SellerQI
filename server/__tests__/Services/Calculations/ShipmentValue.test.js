const { feeByFnsku, priceBySku, unitClaimValue } = require('../../../Services/Calculations/ShipmentValue.js');

describe('shipment claim value per unit', () => {
    test('the ledger fee wins; the fee report fills FNSKUs the ledger has no fee for', () => {
        const fees = feeByFnsku(
            [{ fnsku: 'X1', 'estimated-fee-total': '3.10' }, { fnsku: 'X1', 'estimated-fee-total': '2.00' }, { fnsku: 'X2' }],
            [{ fnsku: 'X1', 'estimated-fee-total': '9.99' }, { fnsku: 'X2', 'estimated-fee-total': '4.27' }, { fnsku: 'X3', 'estimated-fee-total': '1.50' }]
        );
        expect(Object.fromEntries(fees)).toEqual({ X1: 3.1, X2: 4.27, X3: 1.5 });
    });

    test('price minus fee, from the SKU and FNSKU', () => {
        const prices = priceBySku([{ sku: 'S1', price: '$9.99' }, { sku: 'S2' }]);
        expect(unitClaimValue('S1', 'X2', prices, new Map([['X2', 4.27]]))).toEqual({ price: 9.99, fee: 4.27, perUnit: 9.99 - 4.27 });
        expect(unitClaimValue('S1', 'X2', prices, { X2: 4.27 }).perUnit).toBeCloseTo(5.72);
        expect(unitClaimValue('S2', 'X9', prices, {}).perUnit).toBe(0);
    });
});
