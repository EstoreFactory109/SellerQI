const OwnerAds = require('../../../Services/Platform/OwnerAds.js');
const { highAcosPage } = require('../../../Services/Calculations/PPCCampaignAnalysisService.js');

const deps = (answers, seen = [], local = []) => ({
    internalUrl: () => 'http://bb/internal/v1', mintToken: () => 't', sfIdOf: async () => 'sf-1', profileIdOf: async () => '123', redis: () => null,
    productLocal: async (match, days, spec) => { seen.push({ local: { match, days, spec } }); return local; },
    fetch: async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        const answer = typeof answers === 'function' ? answers(body) : answers;
        return { ok: true, json: async () => ({ data: answer }) };
    },
});

describe('per-product groups: merging', () => {
    test('adds metrics key by key; names and ad type from the first group seen', () => {
        const merged = OwnerAds.mergeProductGroups([
            [{ asin: 'A', campaignId: '1', campaignName: 'BB name', adType: 'SP', spend: 1, sales: 2, clicks: 1 }],
            [{ asin: 'A', campaignId: '1', campaignName: 'own name', adType: 'SD', spend: 0.5, sales: 0, impressions: 9 },
                { asin: 'B', campaignId: '1', spend: 3 }],
        ], ['asin', 'campaignId']);
        expect(merged).toHaveLength(2);
        expect(merged[0]).toMatchObject({ campaignName: 'BB name', adType: 'SP', spend: 1.5, sales: 2, clicks: 1, impressions: 9 });
        expect(merged[1]).toMatchObject({ asin: 'B', spend: 3 });
    });

    test('days between two dates, inclusive', () => {
        expect(OwnerAds.daysBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
        expect(OwnerAds.daysBetween('2026-12-02', '2026-12-01')).toEqual([]);
    });
});

describe('per-product groups from Bid Bison', () => {
    const OLD = process.env.ESF_SHARED_ADS;
    beforeEach(() => { process.env.ESF_SHARED_ADS = 'owner'; OwnerAds.clearMemo(); });
    afterAll(() => { process.env.ESF_SHARED_ADS = OLD; });

    const args = (over = {}) => ({ userId: 'u1', country: 'US', region: 'NA', days: ['2026-12-01', '2026-12-02', '2026-12-03'],
        localMatch: { userId: 'u1', country: 'US', region: 'NA' }, groupBy: ['asin'], ...over });

    test('measured days from Bid Bison, the other days from SellerQI\'s own rows, added up', async () => {
        const seen = [];
        const answer = { days: { done: ['2026-12-02'], noData: ['2026-12-03'], missing: ['2026-12-01'] }, fetchedAt: 1765000000,
            groups: [{ asin: 'A', adType: 'SP', spend: 2, sales: 5, purchases: 1, unitsSoldClicks: 1, clicks: 4, impressions: 50, rows: 2 }] };
        const local = [{ asin: 'A', adType: 'SP', spend: 1, sales: 0, clicks: 1 }, { asin: 'B', adType: 'SD', spend: 0.25 }];
        const groups = await OwnerAds.productGroups(args({ asins: ['A', 'B'] }), deps(answer, seen, local));
        expect(seen[0]).toMatchObject({ sfUserId: 'sf-1', profileId: '123', from: '2026-12-01', to: '2026-12-03', groupBy: ['asin'], asins: ['A', 'B'] });
        expect(seen[1].local.days).toEqual(['2026-12-01']);
        expect(groups).toEqual([
            expect.objectContaining({ asin: 'A', spend: 3, sales: 5, clicks: 5 }),
            expect.objectContaining({ asin: 'B', spend: 0.25 }),
        ]);
    });

    test('Bid Bison groups carry sales30 / purchases30 = sales / purchases (the old-row fallback readers use them)', async () => {
        const answer = { days: { done: ['2026-12-01'], noData: [], missing: [] }, groups: [{ asin: 'A', spend: 1, sales: 4, purchases: 2 }] };
        const [g] = await OwnerAds.productGroups(args({ userId: 'u6', days: ['2026-12-01'] }), deps(answer));
        expect(g).toMatchObject({ sales: 4, sales30: 4, purchases: 2, purchases30: 2 });
    });

    test('a window over 62 days is asked in pieces, each with its own days', async () => {
        const seen = [];
        const days = OwnerAds.daysBetween('2026-10-01', '2026-12-31');
        await OwnerAds.productGroups(args({ days }), deps((body) => ({ days: { done: body.onlyDays, noData: [], missing: [] }, groups: [] }), seen));
        const asked = seen.filter((s) => !s.local);
        expect(asked.length).toBe(2);
        expect(asked.flatMap((b) => b.onlyDays)).toEqual(days);
        expect(seen.some((s) => s.local)).toBe(false);
    });

    test('too many groups, the switch off, ids that are not text, or Bid Bison down: null (SellerQI keeps its own)', async () => {
        expect(await OwnerAds.productGroups(args(), deps({ tooMany: true, days: { done: [], noData: [], missing: [] }, groups: [] }))).toBeNull();
        expect(await OwnerAds.productGroups(args({ userId: 'u2', campaignIds: [123] }), deps({}))).toBeNull();
        const down = { ...deps({}), fetch: async () => ({ ok: false, status: 503 }) };
        expect(await OwnerAds.productGroups(args({ userId: 'u3' }), down)).toBeNull();
        process.env.ESF_SHARED_ADS = 'own';
        expect(await OwnerAds.productGroups(args({ userId: 'u4' }), deps({}))).toBeNull();
    });

    test('unknown keys are refused; no days = no groups', async () => {
        await expect(OwnerAds.productGroups(args({ groupBy: ['nope'] }), deps({}))).rejects.toThrow();
        expect(await OwnerAds.productGroups(args({ userId: 'u5', days: [] }), deps({}))).toEqual([]);
    });
});

describe('high-ACoS campaigns from campaign totals', () => {
    test('ACoS over 40% with sales only, highest first, paged, rounded like the aggregation', () => {
        const rows = [
            { _id: '1', campaignName: 'low', totalSpend: 1, totalSales: 10, totalImpressions: 100, totalClicks: 2 },
            { _id: '2', campaignName: 'high', totalSpend: 9, totalSales: 10, totalImpressions: 300, totalClicks: 3 },
            { _id: '3', campaignName: 'mid', totalSpend: 5.555, totalSales: 10, totalImpressions: 0, totalClicks: 0 },
            { _id: '4', campaignName: 'no sales', totalSpend: 5, totalSales: 0, totalImpressions: 10, totalClicks: 1 },
        ];
        const page = highAcosPage(rows, 0, 1);
        expect(page.total).toBe(2);
        expect(page.data).toEqual([{ campaignName: 'high', campaignId: '2', spend: 9, sales: 10, acos: 90, impressions: 300, clicks: 3,
            ctr: 1, cpc: 3, roas: 1.11 }]);
        expect(highAcosPage(rows, 1, 1).data[0]).toMatchObject({ campaignId: '3', spend: 5.55, acos: 55.55, ctr: 0, cpc: 0 });
    });
});

describe('ASINs advertised in a batch', () => {
    const Item = require('../../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js');
    afterEach(() => jest.restoreAllMocks());

    test('from Bid Bison when it answers: upper-cased and distinct', async () => {
        jest.spyOn(OwnerAds, 'productBatchGroups').mockResolvedValue([{ asin: 'b0abc' }, { asin: 'B0ABC' }, { asin: 'B0XYZ' }, { asin: '' }]);
        expect(await Item.targetedAsinsForBatch('batch-1')).toEqual(['B0ABC', 'B0XYZ']);
    });

    test('else the batch\'s own rows', async () => {
        jest.spyOn(OwnerAds, 'productBatchGroups').mockResolvedValue(null);
        const agg = jest.spyOn(Item, 'aggregate').mockResolvedValue([{ _id: 'B0ABC' }, { _id: null }]);
        expect(await Item.targetedAsinsForBatch('batch-1')).toEqual(['B0ABC']);
        expect(agg.mock.calls[0][0][0]).toEqual({ $match: { batchId: 'batch-1' } });
        expect(await Item.targetedAsinsForBatch(null)).toEqual([]);
    });
});
