const { groupKeywordRows, pageOfGroups } = require('../../../utils/keywordGroups.js');
const OwnerAds = require('../../../Services/Platform/OwnerAds.js');

const row = (date, over = {}) => ({ date, keyword: 'hat', keywordId: 1, campaignName: 'C', campaignId: 10, adGroupName: 'A', adGroupId: 20,
    matchType: 'EXACT', adKeywordStatus: 'ENABLED', cost: 1, attributedSales30d: 0, impressions: 100, clicks: 5, ...over });

describe('keyword groups (the Campaign Audit pipelines in Node)', () => {
    test('groups by keyword, campaign and ad group; first fields from the first row, status from the last', () => {
        const groups = groupKeywordRows([
            row('2026-12-01', { campaignName: 'Old', adKeywordStatus: 'ENABLED' }),
            row('2026-12-02', { campaignName: 'New', adKeywordStatus: 'PAUSED', cost: 0.1, clicks: 1 }),
            row('2026-12-02', { keyword: 'cap' }),
        ], { settleCutoff: '2026-12-02' });
        const hat = groups.find((g) => g.keyword === 'hat');
        expect(groups).toHaveLength(2);
        expect(hat).toMatchObject({ campaignName: 'Old', status: 'PAUSED', spend: 1.1, settledSpend: 1, clicks: 6, impressions: 200 });
        expect(hat.cpc).toBeCloseTo(1.1 / 6);
    });

    test('ad group falls back to its name when the id is missing', () => {
        const groups = groupKeywordRows([row('2026-12-01', { adGroupId: undefined }), row('2026-12-02', { adGroupId: undefined, adGroupName: 'B' })]);
        expect(groups).toHaveLength(2);
        expect(groups[0].adGroupId).toBeNull();
    });

    test('page: sorted, counted, total spend, rounded like Mongo, unknown campaign named', () => {
        const groups = groupKeywordRows([row('2026-12-01', { cost: 0.385, campaignName: undefined }), row('2026-12-01', { keyword: 'b', cost: 2 })]);
        const page = pageOfGroups(groups, { sortField: 'spend', skip: 0, limit: 1, withStatus: true });
        expect(page.total).toBe(2);
        expect(page.totalSpend).toBeCloseTo(2.385);
        expect(page.data).toEqual([expect.objectContaining({ keyword: 'b', spend: 2, status: 'ENABLED' })]);
        expect(pageOfGroups(groups, { sortField: 'spend', skip: 1, limit: 1 }).data[0]).toMatchObject({ spend: 0.39, campaignName: 'Unknown Campaign' });
    });
});

describe('OwnerAds keyword days from Bid Bison', () => {
    const OLD = process.env.ESF_SHARED_ADS;
    beforeEach(() => { process.env.ESF_SHARED_ADS = 'owner'; OwnerAds.clearMemo(); });
    afterAll(() => { process.env.ESF_SHARED_ADS = OLD; });

    const deps = (answer) => ({
        internalUrl: () => 'http://bb/internal/v1', mintToken: () => 't', sfIdOf: async () => 'sf-1', profileIdOf: async () => '123', redis: () => null,
        fetch: async () => ({ ok: true, json: async () => ({ data: answer }) }),
    });

    test('measured days come from Bid Bison (an empty report = no keywords), other days stay SellerQI\'s own', async () => {
        const local = [
            { metricDate: '2026-12-01', keywordsData: [{ keyword: 'own1' }] },
            { metricDate: '2026-12-02', keywordsData: [{ keyword: 'own2' }] },
        ];
        const answer = { days: { done: ['2026-12-02'], noData: ['2026-12-03'], missing: ['2026-12-01'] }, fetchedAt: 1765000000, next: null,
            rows: [{ date: '2026-12-02', keywordId: '55', keyword: 'bb', campaignName: 'C', adGroupName: 'A', matchType: 'EXACT', impressions: 3, clicks: 1, cost: 0.5,
                sales7d: 2, campaignId: '10', adGroupId: '20', adKeywordStatus: 'ENABLED' }] };
        const docs = await OwnerAds.keywordDailyDocs('u1', 'US', 'NA', '2026-12-01', '2026-12-03', local, deps(answer));
        expect(docs.map((d) => d.metricDate)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
        expect(docs[0].keywordsData).toEqual([{ keyword: 'own1' }]);
        expect(docs[1].keywordsData).toEqual([expect.objectContaining({ keyword: 'bb', keywordId: 55, campaignId: 10, adGroupId: 20, cost: 0.5, attributedSales30d: 2, sales7d: 2 })]);
        expect(docs[2].keywordsData).toEqual([]);
    });

    test('switch off or Bid Bison down with no last copy: null (SellerQI keeps its own)', async () => {
        process.env.ESF_SHARED_ADS = 'own';
        expect(await OwnerAds.keywordDailyDocs('u1', 'US', 'NA', '2026-12-01', '2026-12-01', [], deps({}))).toBeNull();
        process.env.ESF_SHARED_ADS = 'owner';
        const down = { ...deps({}), fetch: async () => ({ ok: false, status: 503 }) };
        expect(await OwnerAds.keywordDailyDocs('u2', 'US', 'NA', '2026-12-01', '2026-12-01', [], down)).toBeNull();
    });
});
