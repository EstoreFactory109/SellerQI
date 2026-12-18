const { rangesFor, compare } = require('../../scripts/centralFetchCheck.js');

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
});
