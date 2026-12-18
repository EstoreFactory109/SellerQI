const { rangesFor, compare, signature } = require('../../scripts/centralFetchCheck.js');

describe('centralFetchCheck', () => {
    test('ranges end the day before today and include the last full month', () => {
        const r = rangesFor('2026-12-18');
        expect(r.last7).toEqual({ from: '2026-12-11', to: '2026-12-17' });
        expect(r.last30.from).toBe('2026-11-18');
        expect(r.lastMonth).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    });

    const save = (sales, tasks) => ({
        today: '2026-12-18',
        accounts: { u1: { email: 'a@x.com', marketplaces: { 'US|NA': { ranges: { last7: { sales, adSpend: 5 } }, tasks } } } },
    });

    test('same saves have no differences', () => {
        const t = [{ key: 'k1', type: 'A|B', amount: 3 }];
        expect(compare(save(10, t), save(10, t))).toEqual([]);
    });

    test('reports changed numbers and changed tasks', () => {
        const lines = compare(save(10, [{ key: 'k1', type: 'A|B', amount: 3 }]), save(11, [{ key: 'k2', type: 'C|D', amount: 1 }]));
        expect(lines).toEqual(expect.arrayContaining([
            'a@x.com US|NA last7 sales: 10 -> 11',
            'a@x.com US|NA task gone: A|B (k1)',
            'a@x.com US|NA task new: C|D (k2)',
        ]));
    });

    test('signature: rows per list and number sums, ids and dates left out', () => {
        const sig = signature({ _id: 'x', createdAt: new Date(), data: [{ spend: 1.005, sales: 2, name: 'a', at: new Date() }, { spend: 2, sales: 0 }], total: 3 });
        expect(sig).toEqual({ 'data[n]': 2, 'data[].spend': 3.01, 'data[].sales': 2, total: 3 });
    });

    test('signature: number-like text is summed (marked #), ids and dates are not', () => {
        const sig = signature({ data: [{ amount_total: '12.50', quantity: '2', reimbursement_id: '123', approval_date: '2026', sku: '99' }, { amount_total: '1' }] });
        expect(sig).toEqual({ 'data[n]': 2, 'data[].amount_total#': 13.5, 'data[].quantity#': 2 });
    });

    test('reports a changed reader number and a reader missing after', () => {
        const withReaders = (spend, readers) => ({ today: '2026-12-18', accounts: { u1: { email: 'a@x.com', marketplaces: { 'US|NA': { ranges: {}, tasks: [], readers } } } } });
        const lines = compare(
            withReaders(0, { 'ads.kpiSummary': { totalSpend: 10 }, 'refunds.ledgerDetail': { 'data[n]': 4 } }),
            withReaders(0, { 'ads.kpiSummary': { totalSpend: 11 } }),
        );
        expect(lines).toEqual([
            'a@x.com US|NA reader ads.kpiSummary totalSpend: 10 -> 11',
            'a@x.com US|NA reader refunds.ledgerDetail: missing in the after save',
        ]);
    });
});
