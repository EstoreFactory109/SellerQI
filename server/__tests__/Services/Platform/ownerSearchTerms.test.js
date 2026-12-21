const { rowsByDay, groupSearchTermRows, negatedKeysOf, zeroSalesPage, autoInsightsPage, mongoLower, mongoTrim } = require('../../../utils/searchTermGroups.js');
const { mapSearchTermRow } = require('../../../Services/AmazonAds/GetSearchKeywords.js');
const OwnerAds = require('../../../Services/Platform/OwnerAds.js');

const row = (date, over = {}) => ({ date, searchTerm: 'red hat', keyword: 'hat', campaignName: 'C', campaignId: '10', adGroupName: 'A', adGroupId: '20',
    clicks: 5, sales: 0, spend: 1, impressions: 100, ...over });

describe('search-term groups (the Campaign Audit and product page pipelines in Node)', () => {
    test('groups by term, campaign and ad group; first fields from the first row in day order', () => {
        const docs = [
            { metricDate: '2026-12-02', searchTermData: [row('2026-12-02', { keyword: 'late', spend: 0.1, clicks: 1 }), row('2026-12-02', { searchTerm: 'cap' })] },
            { metricDate: '2026-12-01', searchTermData: [row('2026-12-01', { keyword: 'early' })] },
        ];
        const groups = groupSearchTermRows(rowsByDay(docs));
        const hat = groups.find((g) => g.searchTerm === 'red hat');
        expect(groups).toHaveLength(2);
        expect(hat).toMatchObject({ keyword: 'early', spend: 1.1, clicks: 6, impressions: 200, sales: 0 });
        expect(hat.cpc).toBeCloseTo(1.1 / 6);
    });

    test('half cent: spend in cents before CPC, so any row order gives 0.81 (Mongo $sum gave 3.26, by day 3.2600000000000002)', () => {
        const costs = [['2026-12-01', 1.05], ['2026-12-02', 0.73], ['2026-12-03', 1.03], ['2026-12-04', 0.45]];
        const rows = costs.map(([d, spend]) => row(d, { spend, clicks: 1, sales: 0 }));
        for (const order of [rows, [...rows].reverse(), [rows[2], rows[0], rows[3], rows[1]]]) {
            const [g] = groupSearchTermRows(order);
            expect(g.spend).toBe(3.26);
            expect(zeroSalesPage([g], { skip: 0, limit: 1 }).data[0].cpc).toBe(0.81);
        }
    });

    test('labels come from the earliest row (day, then keyword), whatever order the rows arrive in', () => {
        const rows = [
            row('2026-12-02', { keyword: 'close-match' }),
            row('2026-12-01', { keyword: 'loose-match', campaignName: 'Old name' }),
            row('2026-12-01', { keyword: 'close-match', campaignName: 'New name' }),
        ];
        for (const order of [rows, [...rows].reverse()]) {
            const [g] = groupSearchTermRows(order);
            expect(g).toMatchObject({ keyword: 'close-match', campaignName: 'New name' });
        }
        const [nullFirst] = groupSearchTermRows([row('2026-12-01', { keyword: 'a' }), row('2026-12-01', { keyword: null })]);
        expect(nullFirst.keyword).toBeNull(); // null sorts before text, as in Mongo
    });

    test('rows tied on the sorted figure come in one fixed order (term, campaign, ad group), whatever order they were built in', () => {
        const rows = ['b', 'a', 'c'].map((t) => row('2026-12-01', { searchTerm: t, sales: 40 }));
        for (const order of [rows, [...rows].reverse()]) {
            expect(autoInsightsPage(groupSearchTermRows(order), { skip: 0, limit: 10 }).data.map((d) => d.searchTerm)).toEqual(['a', 'b', 'c']);
        }
    });

    test('negated keys follow the pipeline: ids as text, term trimmed and lower-cased (ASCII, like $toLower)', () => {
        const [g] = groupSearchTermRows([row('2026-12-01', { searchTerm: '  Red HAT ' })]);
        expect(negatedKeysOf(g)).toEqual(['10|20|red hat', '10||red hat']);
        expect(mongoLower('ÄBC')).toBe('Äbc');
        expect(mongoTrim(' x　')).toBe('x');
    });

    test('zero-sales page: sorted by spend, counted, total spend, rounded like Mongo, unknown campaign named', () => {
        const groups = groupSearchTermRows([row('2026-12-01', { spend: 0.385, campaignName: undefined }), row('2026-12-01', { searchTerm: 'b', spend: 2 })]);
        const page = zeroSalesPage(groups, { skip: 0, limit: 1 });
        expect(page.total).toBe(2);
        expect(page.totalSpend).toBeCloseTo(2.39); // each group's spend in cents first (0.385 -> 0.39)
        expect(page.data).toEqual([expect.objectContaining({ searchTerm: 'b', spend: 2 })]);
        expect(zeroSalesPage(groups, { skip: 1, limit: 1 }).data[0]).toMatchObject({ spend: 0.39, campaignName: 'Unknown Campaign' });
    });

    test('auto insights page: sorted by sales, empty keyword as text, action named', () => {
        const groups = groupSearchTermRows([row('2026-12-01', { sales: 40, keyword: null }), row('2026-12-01', { searchTerm: 'b', sales: 90 })]);
        const page = autoInsightsPage(groups, { skip: 0, limit: 10 });
        expect(page.data.map((d) => d.searchTerm)).toEqual(['b', 'red hat']);
        expect(page.data[1]).toMatchObject({ keyword: '', acos: 2.5, action: 'Migrate to Manual Campaign' });
    });

    test('a Bid Bison row maps like a downloaded one, ids as text', () => {
        expect(mapSearchTermRow({ date: '2026-12-01', campaignId: 10, adGroupId: 20, searchTerm: 'x', cost: 1.5, sales7d: 3, clicks: 2, impressions: 9 }))
            .toEqual({ date: '2026-12-01', campaignId: '10', campaignName: '', adGroupId: '20', adGroupName: '', searchTerm: 'x', keyword: '',
                clicks: 2, sales: 3, spend: 1.5, impressions: 9 });
    });
});

describe('OwnerAds search-term days from Bid Bison', () => {
    const OLD = process.env.ESF_SHARED_ADS;
    beforeEach(() => { process.env.ESF_SHARED_ADS = 'owner'; OwnerAds.clearMemo(); });
    afterAll(() => { process.env.ESF_SHARED_ADS = OLD; });

    const deps = (answer, seen = []) => ({
        internalUrl: () => 'http://bb/internal/v1', mintToken: () => 't', sfIdOf: async () => 'sf-1', profileIdOf: async () => '123', redis: () => null,
        fetch: async (url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ data: answer }) }; },
    });

    test('measured days come from Bid Bison (an empty report = no terms), other days stay SellerQI\'s own', async () => {
        const local = [
            { metricDate: '2026-12-01', userId: 'u1', searchTermData: [{ searchTerm: 'own1' }] },
            { metricDate: '2026-12-02', userId: 'u1', searchTermData: [{ searchTerm: 'own2' }] },
        ];
        const answer = { days: { done: ['2026-12-02'], noData: ['2026-12-03'], missing: ['2026-12-01'] }, fetchedAt: 1765000000, next: null,
            rows: [{ date: '2026-12-02', campaignId: '10', campaignName: 'C', adGroupId: '20', adGroupName: 'A', searchTerm: 'bb', keyword: 'k',
                impressions: 3, clicks: 1, cost: 0.5, sales7d: 2 }] };
        const seen = [];
        const docs = await OwnerAds.searchTermDailyDocs('u1', 'US', 'NA', '2026-12-01', '2026-12-03', local, deps(answer, seen));
        expect(seen[0]).toMatchObject({ reportTypeId: 'spSearchTerm', adProduct: 'SPONSORED_PRODUCTS' });
        expect(docs.map((d) => d.metricDate)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
        expect(docs[0].searchTermData).toEqual([{ searchTerm: 'own1' }]);
        expect(docs[1].searchTermData).toEqual([expect.objectContaining({ searchTerm: 'bb', campaignId: '10', adGroupId: '20', spend: 0.5, sales: 2, keyword: 'k' })]);
        expect(docs[2]).toMatchObject({ userId: 'u1', searchTermData: [] });
    });

    test('switch off or Bid Bison down with no last copy: null (SellerQI keeps its own)', async () => {
        process.env.ESF_SHARED_ADS = 'own';
        expect(await OwnerAds.searchTermDailyDocs('u1', 'US', 'NA', '2026-12-01', '2026-12-01', [], deps({}))).toBeNull();
        process.env.ESF_SHARED_ADS = 'owner';
        const down = { ...deps({}), fetch: async () => ({ ok: false, status: 503 }) };
        expect(await OwnerAds.searchTermDailyDocs('u3', 'US', 'NA', '2026-12-01', '2026-12-01', [], down)).toBeNull();
    });
});
