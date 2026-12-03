/**
 * The fee-estimate report has one row per SKU per store (US, CA, MX in one North America report).
 * A snapshot must hold only the account's own store, and "previous" must be a different week, or
 * the comparison reports a fee "increase" from 4.90 (CAD) to 152.06 (MXN).
 */
jest.mock('../../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const { buildFeeSnapshot, pickFeeBatches } = require('../../../../Services/Calculations/kpi/KpiInputs.js');
const W3 = require('../../../../Services/Calculations/kpi/Wave3Detectors.js');

const row = (store, currency, fee, tier = 'Standard', sku = 'S1', asin = 'A1') => ({
    sku, asin, 'amazon-store': store, currency, 'product-size-tier': tier, 'expected-fulfillment-fee-per-unit': String(fee),
});
const NOW = new Date('2026-12-02T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 864e5);

describe('buildFeeSnapshot', () => {
    const batch = [row('MX', 'MXN', 152.06), row('CA', 'CAD', 4.9), row('US', 'USD', 2.77)];

    it('keeps only the account own store, whatever the row order', () => {
        expect(buildFeeSnapshot(batch, 'US').S1.fee).toBe(2.77);
        expect(buildFeeSnapshot([...batch].reverse(), 'US').S1.fee).toBe(2.77);
        expect(buildFeeSnapshot(batch, 'CA').S1.fee).toBe(4.9);
        expect(buildFeeSnapshot(batch, 'MX').S1.fee).toBe(152.06);
    });

    it('matches the UK account to the GB store', () => {
        expect(buildFeeSnapshot([row('DE', 'EUR', 5), row('GB', 'GBP', 3.2)], 'UK').S1.fee).toBe(3.2);
    });

    it('falls back to the currency column when the store column is empty', () => {
        expect(buildFeeSnapshot([row('', 'CAD', 4.9), row('', 'USD', 2.77)], 'US').S1.fee).toBe(2.77);
    });

    it('keeps every row of older data that carries no store or currency', () => {
        expect(buildFeeSnapshot([row('', '', 6.1)], 'US').S1.fee).toBe(6.1);
    });

    it('gives an empty snapshot when the batch has other stores only', () => {
        expect(buildFeeSnapshot([row('MX', 'MXN', 152.06)], 'US')).toEqual({});
    });
});

describe('pickFeeBatches', () => {
    it('does not compare two batches saved on the same day', () => {
        const { newest, previous } = pickFeeBatches([{ _id: 'b', at: daysAgo(0) }, { _id: 'a', at: daysAgo(0.2) }, { _id: 'w', at: daysAgo(7) }]);
        expect(newest._id).toBe('b');
        expect(previous._id).toBe('w');
    });
    it('has no previous snapshot when all batches are from one week', () => {
        expect(pickFeeBatches([{ _id: 'b', at: daysAgo(0) }, { _id: 'a', at: daysAgo(0.2) }]).previous).toBeNull();
    });
    it('handles no batches', () => {
        expect(pickFeeBatches([])).toEqual({ newest: null, previous: null });
    });
});

describe('detecting a fee increase end to end', () => {
    const snap = (rows, at) => ({ at: at.toISOString(), bySku: buildFeeSnapshot(rows, 'US') });
    const run = (newestRows, prevRows) => W3.detectFbaFeeIncrease({
        fbaFees: { newest: snap(newestRows, daysAgo(0)), previous: snap(prevRows, daysAgo(7)) },
        salesByAsin: { A1: { unitsSold: 100 } }, productsByAsin: new Map(), now: NOW,
    });

    it('raises nothing when only another store changed (the bug)', () => {
        const prev = [row('US', 'USD', 2.77), row('CA', 'CAD', 4.9), row('MX', 'MXN', 152.06)];
        const next = [row('MX', 'MXN', 152.06), row('CA', 'CAD', 4.9), row('US', 'USD', 2.77)];
        expect(run(next, prev).tasks).toEqual([]);
    });

    it('still raises one task for a real rise in the own store', () => {
        const r = run([row('US', 'USD', 3.5), row('MX', 'MXN', 152.06)], [row('US', 'USD', 2.77), row('MX', 'MXN', 152.06)]);
        expect(r.tasks).toHaveLength(1);
        expect(r.tasks[0].renderData).toMatchObject({ oldFee: 2.77, newFee: 3.5 });
    });
});
