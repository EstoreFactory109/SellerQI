const OwnerAds = require('../../../Services/Platform/OwnerAds.js');
const { mapDateWiseSpendRow } = require('../../../Services/AmazonAds/GetDateWiseSpendKeywords.js');
const GetDateWisePPCspend = require('../../../models/amazon-ads/GetDateWisePPCspendModel.js');

const OLD = process.env.ESF_SHARED_ADS;
beforeEach(() => { process.env.ESF_SHARED_ADS = 'owner'; OwnerAds.clearMemo(); jest.restoreAllMocks(); });
afterAll(() => { process.env.ESF_SHARED_ADS = OLD; });

const deps = (answer, seen = []) => ({
    internalUrl: () => 'http://bb/internal/v1', mintToken: () => 't', sfIdOf: async () => 'sf-1', profileIdOf: async () => '123', redis: () => null,
    fetch: async (url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ data: answer }) }; },
});

describe('OwnerAds daily spend days from Bid Bison', () => {
    test('a Bid Bison spCampaigns row maps like a downloaded one', () => {
        expect(mapDateWiseSpendRow({ date: '2026-12-01', campaignId: 10, campaignName: 'C', cost: 1.5, clicks: 2, impressions: 9, sales7d: 3, sales14d: 4 }))
            .toEqual({ date: '2026-12-01', cost: 1.5, campaignId: '10', campaignName: 'C', clicks: 2, impressions: 9, sales7d: '3', sales14d: '4' });
    });

    test('measured days from Bid Bison with Date row dates (an empty report = no rows), other days stay SellerQI\'s own', async () => {
        const ownRow = { date: new Date('2026-12-01T00:00:00Z'), cost: 9, campaignId: '1' };
        const local = [
            { metricDate: '2026-12-01', userId: 'u1', dateWisePPCSpends: [ownRow] },
            { metricDate: '2026-12-02', userId: 'u1', dateWisePPCSpends: [{ cost: 100 }] },
        ];
        const answer = { days: { done: ['2026-12-02'], noData: ['2026-12-03'], missing: ['2026-12-01'] }, fetchedAt: 1765000000, next: null,
            rows: [{ date: '2026-12-02', campaignId: '10', campaignName: 'C', cost: 2.5, clicks: 1, impressions: 3, sales7d: 6, sales14d: 7 }] };
        const seen = [];
        const docs = await OwnerAds.dateWiseDailyDocs('u1', 'US', 'NA', '2026-12-01', '2026-12-03', local, deps(answer, seen));
        expect(seen[0]).toMatchObject({ reportTypeId: 'spCampaigns', adProduct: 'SPONSORED_PRODUCTS', sfUserId: 'sf-1', profileId: '123' });
        expect(docs.map((d) => d.metricDate)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
        expect(docs[0].dateWisePPCSpends).toEqual([ownRow]);
        expect(docs[1].dateWisePPCSpends).toEqual([{ date: new Date('2026-12-02T00:00:00.000Z'), cost: 2.5, campaignId: '10', campaignName: 'C',
            clicks: 1, impressions: 3, sales7d: '6', sales14d: '7' }]);
        expect(docs[2]).toMatchObject({ userId: 'u1', dateWisePPCSpends: [] });
    });

    test('a large account (150,000 rows in a window) is read without overflowing the stack', async () => {
        const rows = Array.from({ length: 150000 }, (_, i) => ({ date: '2026-12-01', campaignId: String(i), cost: 0.01 }));
        const answer = { days: { done: ['2026-12-01'], noData: [], missing: [] }, fetchedAt: 1765000000, next: null, rows };
        const docs = await OwnerAds.dateWiseDailyDocs('u9', 'US', 'NA', '2026-12-01', '2026-12-01', [], deps(answer));
        expect(docs[0].dateWisePPCSpends).toHaveLength(150000);
    });

    test('switch off or Bid Bison down with no last copy: null (SellerQI keeps its own)', async () => {
        process.env.ESF_SHARED_ADS = 'own';
        expect(await OwnerAds.dateWiseDailyDocs('u1', 'US', 'NA', '2026-12-01', '2026-12-01', [], deps({}))).toBeNull();
        process.env.ESF_SHARED_ADS = 'owner';
        const down = { ...deps({}), fetch: async () => ({ ok: false, status: 503 }) };
        expect(await OwnerAds.dateWiseDailyDocs('u3', 'US', 'NA', '2026-12-01', '2026-12-01', [], down)).toBeNull();
    });
});

describe('GetDateWisePPCspend readers in owner mode', () => {
    const lean = (docs) => ({ sort: () => ({ lean: async () => docs }) });

    test('costByDaySince: the days SellerQI holds, Bid Bison\'s rows, empty days left out (as $unwind does)', async () => {
        const local = [{ metricDate: '2026-12-01', dateWisePPCSpends: [{ cost: 1 }] }, { metricDate: '2026-12-03', dateWisePPCSpends: [{ cost: 2 }] }];
        const model = { find: jest.fn(() => lean(local)), aggregate: jest.fn() };
        const spy = jest.spyOn(OwnerAds, 'dateWiseDailyDocs').mockResolvedValue([
            { metricDate: '2026-12-01', dateWisePPCSpends: [{ cost: 1.25 }, { cost: null }, { cost: 0.5 }] },
            { metricDate: '2026-12-02', dateWisePPCSpends: [] },
            { metricDate: '2026-12-03', dateWisePPCSpends: [{ cost: 2 }] },
        ]);
        const out = await GetDateWisePPCspend.costByDaySince.call(model, 'u1', 'US', 'NA', '2026-10-01');
        expect(model.find.mock.calls[0][0]).toEqual({ userId: 'u1', country: 'US', region: 'NA', metricDate: { $type: 'string', $gte: '2026-10-01' } });
        expect(spy).toHaveBeenCalledWith('u1', 'US', 'NA', '2026-12-01', '2026-12-03', local);
        expect(out).toEqual([{ _id: '2026-12-01', cost: 1.75 }, { _id: '2026-12-03', cost: 2 }]);
        expect(model.aggregate).not.toHaveBeenCalled();
    });

    test('costByDaySince: switch off, no stored day, or no answer = the original aggregation', async () => {
        const agg = [{ _id: '2026-12-01', cost: 5 }];
        const spy = jest.spyOn(OwnerAds, 'dateWiseDailyDocs').mockResolvedValue(null);
        const model = { find: jest.fn(() => lean([{ metricDate: '2026-12-01', dateWisePPCSpends: [] }])), aggregate: jest.fn(async () => agg) };
        expect(await GetDateWisePPCspend.costByDaySince.call(model, 'u1', 'US', 'NA', '2026-10-01')).toBe(agg);
        process.env.ESF_SHARED_ADS = 'own';
        const model2 = { find: jest.fn(), aggregate: jest.fn(async () => agg) };
        expect(await GetDateWisePPCspend.costByDaySince.call(model2, 'u1', 'US', 'NA', '2026-10-01')).toBe(agg);
        expect(model2.find).not.toHaveBeenCalled();
        expect(spy).toHaveBeenCalledTimes(1);
        expect(model2.aggregate.mock.calls[0][0][0]).toEqual({ $match: { userId: 'u1', country: 'US', region: 'NA', metricDate: { $type: 'string', $gte: '2026-10-01' } } });
    });
});
