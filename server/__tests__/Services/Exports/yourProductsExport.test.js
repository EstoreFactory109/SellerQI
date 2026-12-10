/** The Your Products builder: same sections and column order as the page's own export. */
const { buildYourProductsExport, normalizeParams } = require('../../../Services/Exports/builders/yourProductsExport.js');

const collectSink = () => {
    const rows = [];
    return { rows, sink: { row: async (c) => { rows.push(c); }, blank: async () => { rows.push([]); } } };
};

const loaders = (over = {}) => ({
    active: async () => ({ products: [] }),
    nonSellable: async () => ({ products: [] }),
    withoutAPlus: async () => ({ products: [] }),
    notTargeted: async () => ({ products: [] }),
    optimization: async () => ({ products: [] }),
    ...over,
});

describe('normalizeParams', () => {
    test('defaults', () => {
        expect(normalizeParams({})).toEqual({ currency: '$', sort: { key: expect.any(String), direction: 'asc' }, preamble: [] });
    });
    test('keeps a short currency and a valid direction', () => {
        const p = normalizeParams({ currency: '£', sort: { key: 'sales', direction: 'desc' } });
        expect(p.currency).toBe('£');
        expect(p.sort).toEqual({ key: 'sales', direction: 'desc' });
    });
    test('rejects a header that is not rows of simple cells', () => {
        expect(() => normalizeParams({ preamble: 'x' })).toThrow();
        expect(() => normalizeParams({ preamble: [['ok', { a: 1 }]] })).toThrow();
        expect(() => normalizeParams({ preamble: Array.from({ length: 601 }, () => ['x']) })).toThrow();
    });
    test('trims long cells', () => {
        const p = normalizeParams({ preamble: [['x'.repeat(5000)]] });
        expect(p.preamble[0][0].length).toBe(2000);
    });
    test('rejects an oversized request', () => {
        expect(() => normalizeParams({ preamble: [['x'.repeat(1900)]], junk: 'y'.repeat(300000) })).toThrow();
    });
});

describe('buildYourProductsExport', () => {
    const now = new Date('2026-12-10T10:00:00Z');

    test('writes the title block, the header the page sent, then the five tabs in page order', async () => {
        const { rows, sink } = collectSink();
        const result = await buildYourProductsExport({
            userId: 'u1', country: 'us', region: 'NA', now,
            params: { preamble: [['Summary'], ['Total Products', 3]] },
            sink,
            loaders: loaders({
                active: async () => ({ products: [{ title: 'Mug', sku: 'S1', asin: 'B01', sales: 12.5, issueCount: 0 }] }),
            }),
        });
        expect(rows[0]).toEqual(['Your Products Report']);
        expect(rows[1]).toEqual(['Marketplace', 'US']);
        expect(rows).toContainEqual(['Summary']);
        expect(rows).toContainEqual(['Total Products', 3]);
        const totals = rows.filter((r) => r.length === 1 && /Total: \d+$/.test(r[0])).map((r) => r[0]);
        expect(totals).toEqual([
            'Sellable listings - Total: 1',
            'Optimization - Total: 0',
            'Without A+ - Total: 0',
            'Not Targeted to Ads - Total: 0',
            'Non-sellable listings - Total: 0',
        ]);
        expect(result.rows).toBe(1);
        const header = rows.find((r) => r[0] === 'Product' && r.includes('Issue Details'));
        expect(header.slice(0, 5)).toEqual(['Product', 'SKU', 'ASIN', 'Sales', 'Issues']);
        const mug = rows.find((r) => r[0] === 'Mug');
        expect(mug.slice(0, 4)).toEqual(['Mug', 'S1', 'B01', '$12.50']);
    });

    test('an empty tab says so and carries no header', async () => {
        const { rows, sink } = collectSink();
        await buildYourProductsExport({ userId: 'u1', country: 'us', region: 'NA', params: {}, sink, loaders: loaders(), now });
        expect(rows.filter((r) => r[0] === 'No products in this tab.')).toHaveLength(5);
    });

    test('rows are sorted as the page sorts (title ascending by default)', async () => {
        const { rows, sink } = collectSink();
        await buildYourProductsExport({
            userId: 'u1', country: 'us', region: 'NA', params: {}, sink, now,
            loaders: loaders({ active: async () => ({ products: [{ title: 'Zebra', asin: 'B2' }, { title: 'Apple', asin: 'B1' }] }) }),
        });
        const titles = rows.filter((r) => r[0] === 'Apple' || r[0] === 'Zebra').map((r) => r[0]);
        expect(titles).toEqual(['Apple', 'Zebra']);
    });

    test('reports progress per tab', async () => {
        const { sink } = collectSink();
        const onProgress = jest.fn();
        await buildYourProductsExport({ userId: 'u1', country: 'us', region: 'NA', params: {}, sink, loaders: loaders(), onProgress, now });
        expect(onProgress.mock.calls.map((c) => c[0].stage)).toEqual(expect.arrayContaining(['Sellable listings', 'Non-sellable listings']));
    });

    test('a loader failure propagates (the processor records it)', async () => {
        const { sink } = collectSink();
        await expect(buildYourProductsExport({
            userId: 'u1', country: 'us', region: 'NA', params: {}, sink, now,
            loaders: loaders({ optimization: async () => { throw new Error('db down'); } }),
        })).rejects.toThrow('db down');
    });
});
