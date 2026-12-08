/**
 * "Top Products to Fix" shows today's rollup and wording, not the stored 29 Nov AI record.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const { refreshStoredProducts } = require('../../../Services/Calculations/TopProductsResolver.js');
const { buildDeterministicSelections } = require('../../../Services/AI/TopProductsService.js');

const live = (over = {}) => ({
    asin: 'B0CZJLV573', productName: 'Who Would… Card Game', profitImpact: 0, profitGap: 0, adWasteComponent: 0,
    lostSales: 0, oneTimeRecoverable: 25, capitalTiedUp: 0, taskCount: 2, adsTaskCount: 0, categories: ['inventory', 'ranking'],
    issues: [{ errorCategory: 'inventory', errorType: 'refund_not_returned', kind: 'one_time', count: 1, amount: 25, title: 'Refunds where the item never came back', action: 'File a claim for each order before 120 days' }],
    ...over
});
const STORED = {
    generatedAt: '2026-11-29T20:41:00Z', source: 'schedule',
    products: [
        { rank: 1, asin: 'SHIPMENT:FBA19SRFTYF4', productName: 'Shipment FBA', profitImpact: 59.96, why: 'This product has inventory issues that may be affecting its availability' },
        { rank: 4, asin: 'B0CZJLV573', productName: 'B0CZJLV573', profitImpact: 25, notInCatalogue: true, why: 'This product is being advertised but is not in your active listings' }
    ]
};
const run = (args) => refreshStoredProducts({ country: 'US', buildDeterministic: buildDeterministicSelections, ...args });

describe('refreshStoredProducts', () => {
    it('replaces a stale record with the live rollup: no shipment rows, no wrong "not listed", real wording', () => {
        const shipments = [{ shipmentId: 'FBA19SRFTYF4', shipmentName: 'FBA ASDN', unitsShort: 4, unitsSent: 20, unitsReceived: 16, claimValue: 59.96, estimated: true }];
        const r = run({ stored: STORED, ranked: { success: true, products: [live()], shipments, potentialProfitImpact: 891.3, oneTimeRecoverable: 84.96, capitalTiedUp: 0, unattributableAmount: 0, productsConsidered: 1, tasksConsidered: 2 } });
        expect(r.products.map((p) => p.asin)).toEqual(['B0CZJLV573']);
        expect(r.products[0].notInCatalogue).toBe(false);
        expect(r.products[0].why).toContain('Refunds where the item never came back');
        expect(r.products[0].why).not.toMatch(/active listings|availability/);
        expect(r.shipments).toEqual(shipments);
        expect(r.potentialProfitImpact).toBe(891.3);
        expect(r.headlineStale).toBe(false);
    });

    it('a failed rollup keeps the stored record and says it may be old', () => {
        const r = run({ stored: STORED, ranked: { success: false } });
        expect(r.products).toEqual(STORED.products);
        expect(r.headlineStale).toBe(true);
    });

    it('works with no stored record at all', () => {
        const r = run({ stored: null, ranked: { success: true, products: [live()], shipments: [], potentialProfitImpact: 0 } });
        expect(r.products).toHaveLength(1);
        expect(r.shipments).toEqual([]);
    });
});
