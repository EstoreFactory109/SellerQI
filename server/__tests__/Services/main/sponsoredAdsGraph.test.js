/**
 * The product Ads graph (ProductWiseSponsoredAdsGraphData): each of the last 30 days shows that day's rows of the ASIN added up
 * over every ad type, and the same rows always give the same graph, in any order.
 */
const { AnalyseService } = require('../../../Services/main/Analyse.js');

// A fixed clock before any day is worked out, so the test gives the same answer on any day.
jest.useFakeTimers({ now: new Date('2026-12-19T10:00:00') });

const pad = (n) => String(n).padStart(2, '0');
const dayAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const row = (date, asin, adType, spend, sales, clicks, impressions) => ({
    date, asin, adType, spend, sales, clicks, impressions, purchases: 1,
    salesIn7Days: adType === 'SD' ? 0 : sales, salesIn14Days: adType === 'SD' ? sales : 0, salesIn30Days: sales,
    purchasedIn7Days: adType === 'SD' ? 0 : 1, purchasedIn14Days: adType === 'SD' ? 1 : 0, purchasedIn30Days: 1,
});
const pointOn = (graph, asin, day) => graph[asin].data.find((p) => p.date.slice(0, 10) === new Date(`${day}T12:00:00`).toISOString().slice(0, 10));

describe('product Ads graph', () => {
    afterAll(() => jest.useRealTimers());
    const rows = [
        row(dayAgo(3), 'A1', 'SP', 10.1, 40.2, 5, 100),
        row(dayAgo(3), 'A1', 'SD', 2.2, 8.8, 1, 50),
        row(dayAgo(5), 'A1', 'SP', 7, 0, 3, 80),
        row(dayAgo(3), 'B2', 'SP', 1, 2, 1, 10),
    ];
    const build = (list) => AnalyseService.processSponsoredAdsData([{ createdAt: new Date(), sponsoredAds: list }]).sponsoredAdsGraphData;

    it('adds up every ad type of an ASIN on each day', () => {
        const g = build(rows);
        const p = pointOn(g, 'A1', dayAgo(3));
        expect(p).toMatchObject({ spend: 12.3, salesIn7Days: 40.2, salesIn14Days: 8.8, salesIn30Days: 49, clicks: 6, impressions: 150, purchasedIn30Days: 2 });
        expect(p.acos).toBe(25.1);
        expect(p.cpc).toBe(2.05);
        expect(p.ctr).toBe(4);
        expect(pointOn(g, 'A1', dayAgo(5))).toMatchObject({ spend: 7, clicks: 3, impressions: 80, acos: 0 });
        expect(pointOn(g, 'A1', dayAgo(4))).toMatchObject({ spend: 0, clicks: 0 });
        expect(g.A1.data).toHaveLength(30);
    });

    it('gives the same graph whatever order the rows come in', () => {
        expect(JSON.stringify(build([...rows].reverse()))).toBe(JSON.stringify(build(rows)));
        expect(Object.keys(build([...rows].reverse()))).toEqual(['A1', 'B2']);
        expect(build([rows[2], rows[0], rows[3], rows[1]])).toEqual(build(rows));
    });

    it('puts a row without a date on its document\'s day, first row per ASIN, as before', () => {
        const g = AnalyseService.processSponsoredAdsData([{ createdAt: new Date(), sponsoredAds: [
            { asin: 'L1', spend: 4, clicks: 2, impressions: 20, acos: 33, cpc: 2, ctr: 10 },
            { asin: 'L1', spend: 9, clicks: 1, impressions: 5 },
        ] }]).sponsoredAdsGraphData;
        expect(pointOn(g, 'L1', dayAgo(0))).toMatchObject({ spend: 4, clicks: 2, impressions: 20, acos: 33, cpc: 2, ctr: 10 });
    });
});
