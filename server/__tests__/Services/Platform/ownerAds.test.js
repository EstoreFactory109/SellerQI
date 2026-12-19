/**
 * Central fetch step 3: SellerQI reads its daily Ads totals from Bid Bison's stored campaign reports (ESF_SHARED_ADS=owner).
 * The promise: the daily documents are exactly what SellerQI's own fetch + processing would build from the same Amazon rows,
 * and a type or day Bid Bison does not have is never read as zero.
 */
const OwnerAds = require('../../../Services/Platform/OwnerAds.js');
const ppc = require('../../../Services/AmazonAds/GetPPCMetrics.js');

const USER = '507f1f77bcf86cd799439011';
const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';

// What Amazon sends (the columns SellerQI asks for; ids are numbers in Amazon's JSON), two days, two campaigns.
const SP_ROWS = [
    { date: '2026-12-09', campaignId: 1, campaignName: 'A', campaignStatus: 'ENABLED', cost: 10.25, impressions: 1000, clicks: 20,
        sales1d: 30, sales7d: 40.5, sales14d: 45, sales30d: 46, attributedSalesSameSku1d: 0, attributedSalesSameSku7d: 0, attributedSalesSameSku14d: 0, attributedSalesSameSku30d: 0,
        purchases1d: 1, purchases7d: 2, purchases14d: 2, purchases30d: 2, unitsSoldClicks1d: 1, unitsSoldClicks7d: 3, unitsSoldClicks14d: 3, unitsSoldClicks30d: 3,
        unitsSoldSameSku1d: 0, unitsSoldSameSku7d: 0, unitsSoldSameSku14d: 0, unitsSoldSameSku30d: 0 },
    { date: '2026-12-09', campaignId: 2, campaignName: 'B', campaignStatus: 'PAUSED', cost: 0.33, impressions: 50, clicks: 1,
        sales1d: 0, sales7d: 0, sales14d: 9.99, sales30d: 9.99, attributedSalesSameSku1d: 0, attributedSalesSameSku7d: 0, attributedSalesSameSku14d: 0, attributedSalesSameSku30d: 0,
        purchases1d: 0, purchases7d: 0, purchases14d: 1, purchases30d: 1, unitsSoldClicks1d: 0, unitsSoldClicks7d: 0, unitsSoldClicks14d: 1, unitsSoldClicks30d: 1,
        unitsSoldSameSku1d: 0, unitsSoldSameSku7d: 0, unitsSoldSameSku14d: 0, unitsSoldSameSku30d: 0 },
    { date: '2026-12-10', campaignId: 1, campaignName: 'A', campaignStatus: 'ENABLED', cost: 7.1, impressions: 800, clicks: 11,
        sales1d: 10, sales7d: 12.34, sales14d: 13, sales30d: 13, attributedSalesSameSku1d: 0, attributedSalesSameSku7d: 0, attributedSalesSameSku14d: 0, attributedSalesSameSku30d: 0,
        purchases1d: 1, purchases7d: 1, purchases14d: 1, purchases30d: 1, unitsSoldClicks1d: 1, unitsSoldClicks7d: 1, unitsSoldClicks14d: 1, unitsSoldClicks30d: 1,
        unitsSoldSameSku1d: 0, unitsSoldSameSku7d: 0, unitsSoldSameSku14d: 0, unitsSoldSameSku30d: 0 },
];
const SB_ROWS = [
    { date: '2026-12-09', campaignId: 9, campaignName: 'Brand', campaignStatus: 'ENABLED', cost: 5, impressions: 300, clicks: 4, sales: 25, salesClicks: 25,
        purchases: 1, purchasesClicks: 1, unitsSoldClicks: 2, newToBrandSales: 0, newToBrandPurchases: 0, newToBrandUnitsSold: 0, detailPageViews: 7, brandedSearches: 1 },
];

/** A fake Bid Bison: per report, its rows and measured days; `failing` makes every call throw. */
function fakeBidBison(byReport, { failing = false, pageSize = 2 } = {}) {
    const calls = [];
    return {
        calls,
        fetch: async (url, init) => {
            const body = JSON.parse(init.body);
            calls.push(body);
            if (failing) throw new Error('connect ECONNREFUSED');
            const r = byReport[body.reportTypeId] || { rows: [], done: [], noData: [] };
            const all = (r.rows || []).filter((x) => x.date >= body.from && x.date <= body.to).map((x, i) => ({ ...x, _i: i + 1 }));
            const page = all.filter((x) => x._i > body.after).slice(0, pageSize);
            const more = all.filter((x) => x._i > body.after).length > pageSize;
            return {
                ok: true,
                status: 200,
                json: async () => ({ data: {
                    days: { done: r.done || [], noData: r.noData || [], missing: [] },
                    fetchedAt: 1765500000,
                    // Bid Bison answers ids as text (its MySQL columns), as the real endpoint does.
                    rows: page.map(({ _i, ...x }) => ({ ...x, ...(x.campaignId != null ? { campaignId: String(x.campaignId) } : {}) })),
                    next: more ? page[page.length - 1]._i : null,
                } }),
            };
        },
    };
}

function memoryRedis() {
    const store = new Map();
    return { store, client: { get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, v); } } };
}

const deps = (fake, redis) => ({
    internalUrl: () => 'http://bb/internal/v1',
    mintToken: () => 'token',
    sfIdOf: async () => SF,
    profileIdOf: async () => '555',
    fetch: fake.fetch,
    redis: () => redis.client,
});

/** What SellerQI's own fetch would store for these rows (processReportData + buildDailyMetricsDocuments). */
async function ownDocs(byType) {
    const results = [];
    for (const [campaignType, rows] of Object.entries(byType)) {
        results.push({ campaignType, metrics: await ppc.processReportData(rows, campaignType), skipped: false });
    }
    return ppc.buildDailyMetricsDocuments(results, '555');
}

const pick = (doc) => ({ summary: doc.summary, campaignTypeBreakdown: doc.campaignTypeBreakdown, campaignSummaries: doc.campaignSummaries });

describe('OwnerAds: daily Ads totals read from Bid Bison', () => {
    const OLD = process.env.ESF_SHARED_ADS;
    beforeEach(() => { process.env.ESF_SHARED_ADS = 'owner'; OwnerAds.clearMemo(); });
    afterAll(() => { process.env.ESF_SHARED_ADS = OLD; });

    it('builds exactly the documents SellerQI builds from the same Amazon rows (paged reads)', async () => {
        const fake = fakeBidBison({
            spCampaigns: { rows: SP_ROWS, done: ['2026-12-09', '2026-12-10'] },
            sbCampaigns: { rows: SB_ROWS, done: ['2026-12-09'], noData: ['2026-12-10'] },
            sdCampaigns: { noData: ['2026-12-09', '2026-12-10'] },
            stCampaigns: { noData: ['2026-12-09', '2026-12-10'] },
        });
        const docs = await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-10', [], deps(fake, memoryRedis()));
        const own = await ownDocs({ SPONSORED_PRODUCTS: SP_ROWS, SPONSORED_BRANDS: SB_ROWS });
        expect(docs.map((d) => d.metricDate)).toEqual(['2026-12-09', '2026-12-10']);
        expect(docs.map(pick)).toEqual(own.map(pick));
        expect(docs[0]).toMatchObject({ userId: USER, country: 'US', region: 'NA', updatedAt: new Date(1765500000 * 1000) });
        // SP had 3 rows over 2-row pages: two pages asked.
        expect(fake.calls.filter((c) => c.reportTypeId === 'spCampaigns').map((c) => c.after)).toEqual([0, 2]);
    });

    it('keeps SellerQI\'s own figures for a type Bid Bison has no report for, and own days it has nothing for', async () => {
        const fake = fakeBidBison({
            spCampaigns: { rows: SP_ROWS.filter((r) => r.date === '2026-12-09'), done: ['2026-12-09'] },
            sbCampaigns: {}, sdCampaigns: {}, stCampaigns: {},
        });
        const storedSb = { sales: 99, sales14d: 99, spend: 11, impressions: 1, clicks: 1, unitsSoldClicks1d: 1, purchases: 1, acos: 11.11 };
        const local = [
            { metricDate: '2026-12-08', summary: { totalSpend: 3 }, campaignTypeBreakdown: {}, campaignSummaries: {}, processedCampaignTypes: [] },
            { metricDate: '2026-12-09', summary: {}, campaignTypeBreakdown: { sponsoredBrands: storedSb }, campaignSummaries: { sponsoredBrands: [] }, processedCampaignTypes: ['SPONSORED_BRANDS'] },
        ];
        const docs = await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-08', '2026-12-09', local, deps(fake, memoryRedis()));
        expect(docs[0]).toBe(local[0]);
        expect(docs[1].campaignTypeBreakdown.sponsoredBrands).toEqual(storedSb);
        expect(docs[1].summary.totalSpend).toBeCloseTo(10.25 + 0.33 + 11, 6);
    });

    it('reads a measured day with no rows as a real zero', async () => {
        const fake = fakeBidBison({ spCampaigns: { noData: ['2026-12-09'] }, sbCampaigns: { noData: ['2026-12-09'] }, sdCampaigns: { noData: ['2026-12-09'] }, stCampaigns: { noData: ['2026-12-09'] } });
        const docs = await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-09', [], deps(fake, memoryRedis()));
        expect(docs).toHaveLength(1);
        expect(docs[0].summary).toMatchObject({ totalSpend: 0, totalSales: 0 });
    });

    it('uses the last good copy when Bid Bison cannot answer, else null (SellerQI\'s own data), never zero', async () => {
        const redis = memoryRedis();
        const good = fakeBidBison({ spCampaigns: { rows: SP_ROWS, done: ['2026-12-09', '2026-12-10'] }, sbCampaigns: {}, sdCampaigns: {}, stCampaigns: {} });
        const first = await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-10', [], deps(good, redis));
        OwnerAds.clearMemo();
        for (const k of [...redis.store.keys()]) if (k.includes(':ppc:')) redis.store.delete(k);
        const down = fakeBidBison({}, { failing: true });
        const again = await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-10', [], deps(down, redis));
        expect(again.map(pick)).toEqual(first.map(pick));
        OwnerAds.clearMemo();
        expect(await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-10', [], deps(down, memoryRedis()))).toBeNull();
    });

    it('answers from the cache without asking Bid Bison again', async () => {
        const redis = memoryRedis();
        const fake = fakeBidBison({ spCampaigns: { rows: SP_ROWS, done: ['2026-12-09'] }, sbCampaigns: {}, sdCampaigns: {}, stCampaigns: {} });
        await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-09', [], deps(fake, redis));
        const asked = fake.calls.length;
        OwnerAds.clearMemo();
        await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-09', [], deps(fake, redis));
        expect(fake.calls.length).toBe(asked);
    });

    it('is off unless ESF_SHARED_ADS=owner, and splits long windows into 62-day reads', async () => {
        process.env.ESF_SHARED_ADS = 'shared';
        expect(await OwnerAds.ppcDailyDocs(USER, 'US', 'NA', '2026-12-09', '2026-12-10', [], {})).toBeNull();
        expect(OwnerAds.windowsOf('2026-01-01', '2026-03-10')).toEqual([['2026-01-01', '2026-03-03'], ['2026-03-04', '2026-03-10']]);
    });
});

describe('OwnerAds: ids keep the type SellerQI stores', () => {
    it('turns Bid Bison\'s text ids into the numbers Amazon\'s JSON gives', () => {
        const row = OwnerAds.amazonIds({ campaignId: '326112487123456', adGroupId: '42', keywordId: '7', targetId: '8', adId: '9', portfolioId: '10', campaignName: '123', date: '2026-12-09' });
        expect(row).toEqual({ campaignId: 326112487123456, adGroupId: 42, keywordId: 7, targetId: 8, adId: 9, portfolioId: 10, campaignName: '123', date: '2026-12-09' });
    });
    it('gives the same number JSON.parse gives for an id too long for exact numbers', () => {
        const digits = '98765432109876543';
        expect(OwnerAds.amazonIds({ campaignId: digits }).campaignId).toBe(JSON.parse(`{"campaignId":${digits}}`).campaignId);
    });
    it('leaves ids that are not plain digits, numbers and empty values alone', () => {
        expect(OwnerAds.amazonIds({ campaignId: 'abc', adGroupId: '', keywordId: null, targetId: 5 })).toEqual({ campaignId: 'abc', adGroupId: '', keywordId: null, targetId: 5 });
    });
});
