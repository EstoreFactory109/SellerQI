// Central fetch, SellerQI stops fetching Ads days Bid Bison holds: which days Bid Bison has, the readers' newest day, the weekly
// targets from Bid Bison, the Ads phase gate and the freshness sweeper.
// The global setup mocks axios without interceptors; axios-retry, in ScheduledIntegration's require graph, needs them.
jest.mock('axios-retry', () => {
    const fn = () => {};
    fn.exponentialDelay = () => 0;
    fn.isNetworkError = () => false;
    fn.isRetryableError = () => false;
    fn.isIdempotentRequestError = () => false;
    fn.isNetworkOrIdempotentRequestError = () => false;
    fn.default = fn;
    return fn;
});

const OwnerAds = require('../../../Services/Platform/OwnerAds.js');

const OLD = process.env.ESF_SHARED_ADS;
beforeEach(() => { process.env.ESF_SHARED_ADS = 'owner'; OwnerAds.clearMemo(); jest.restoreAllMocks(); });
afterAll(() => { process.env.ESF_SHARED_ADS = OLD; });

const days = (from, to) => OwnerAds.daysBetween(from, to);

/**
 * Bid Bison stub. `measured`: report key ('spCampaigns', 'sbCampaigns', ..., 'product') -> days it measured. `rows`: report key -> rows.
 * `seen`: every request body, with its endpoint.
 */
const bidBison = ({ measured = {}, rows = {}, settled = '2026-12-16', stActive = false, fail = false } = {}, seen = []) => ({
    internalUrl: () => 'http://bb/internal/v1', mintToken: () => 't', sfIdOf: async () => 'sf-1', profileIdOf: async () => '123', redis: () => null,
    settledDay: () => settled,
    stActive: async () => stActive,
    fetch: async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push({ endpoint: url.split('/').pop(), ...body });
        if (fail) return { ok: false, status: 503 };
        const key = url.endsWith('ads-product-groups') ? 'product' : body.reportTypeId;
        const asked = body.onlyDays || days(body.from, body.to);
        const have = new Set(measured[key] || []);
        const done = asked.filter((d) => have.has(d));
        const data = { days: { done, noData: [], missing: asked.filter((d) => !have.has(d)) }, fetchedAt: 1765000000, next: null };
        if (key === 'product') data.groups = [];
        else data.rows = (rows[key] || []).filter((r) => r.date >= body.from && r.date <= body.to);
        return { ok: true, json: async () => ({ data }) };
    },
});

const ALL = ['spCampaigns', 'sbCampaigns', 'sdCampaigns', 'spKeywords', 'product'];
const everything = (from, to, kinds = ALL) => Object.fromEntries(kinds.map((k) => [k, days(from, to)]));

describe('newestDay', () => {
    test('the newest settled day every report has, asked one row at a time', async () => {
        const seen = [];
        const d = bidBison({ measured: { spCampaigns: days('2026-12-07', '2026-12-16'), spKeywords: days('2026-12-07', '2026-12-14') } }, seen);
        expect(await OwnerAds.newestDay('u1', 'US', 'NA', [['SPONSORED_PRODUCTS', 'spCampaigns'], ['SPONSORED_PRODUCTS', 'spKeywords']], d)).toBe('2026-12-14');
        expect(seen.every((b) => b.limit === 1 && b.from === '2026-12-07' && b.to === '2026-12-16')).toBe(true);
    });

    test('nothing measured, switch off, or Bid Bison down: null', async () => {
        expect(await OwnerAds.newestDay('u1', 'US', 'NA', OwnerAds.READER_REPORTS.dateWise, bidBison())).toBeNull();
        expect(await OwnerAds.newestDay('u2', 'US', 'NA', OwnerAds.READER_REPORTS.dateWise, bidBison({ fail: true }))).toBeNull();
        process.env.ESF_SHARED_ADS = 'own';
        expect(await OwnerAds.newestDay('u3', 'US', 'NA', OwnerAds.READER_REPORTS.dateWise, bidBison({ measured: everything('2026-12-07', '2026-12-16') }))).toBeNull();
    });
});

describe('coversAdsWindow', () => {
    test('true only when every report has every day of the window', async () => {
        expect(await OwnerAds.coversAdsWindow('u1', 'US', 'NA', '2026-11-17', '2026-12-16', bidBison({ measured: everything('2026-11-17', '2026-12-16') }))).toBe(true);
        const gap = everything('2026-11-17', '2026-12-16');
        gap.spKeywords = gap.spKeywords.filter((d) => d !== '2026-12-01');
        expect(await OwnerAds.coversAdsWindow('u2', 'US', 'NA', '2026-11-17', '2026-12-16', bidBison({ measured: gap }))).toBe(false);
        const noProduct = everything('2026-11-17', '2026-12-16', ['spCampaigns', 'sbCampaigns', 'sdCampaigns', 'spKeywords']);
        expect(await OwnerAds.coversAdsWindow('u3', 'US', 'NA', '2026-11-17', '2026-12-16', bidBison({ measured: noProduct }))).toBe(false);
    });

    test('Sponsored TV days are needed only when SellerQI\'s own data shows TV activity', async () => {
        const measured = everything('2026-12-10', '2026-12-16');
        const seen = [];
        expect(await OwnerAds.coversAdsWindow('u1', 'US', 'NA', '2026-12-10', '2026-12-16', bidBison({ measured }, seen))).toBe(true);
        expect(seen.some((b) => b.reportTypeId === 'stCampaigns')).toBe(false);
        expect(await OwnerAds.coversAdsWindow('u2', 'US', 'NA', '2026-12-10', '2026-12-16', bidBison({ measured, stActive: true }))).toBe(false);
        expect(await OwnerAds.coversAdsWindow('u3', 'US', 'NA', '2026-12-10', '2026-12-16',
            bidBison({ measured: { ...measured, stCampaigns: days('2026-12-10', '2026-12-16') }, stActive: true }))).toBe(true);
    });

    test('Bid Bison down: false, never an older copy', async () => {
        const redisStore = new Map();
        const redis = { get: async (k) => redisStore.get(k) || null, set: async (k, v) => { redisStore.set(k, v); } };
        const ok = { ...bidBison({ measured: everything('2026-12-10', '2026-12-16') }), redis: () => redis };
        expect(await OwnerAds.coversAdsWindow('u1', 'US', 'NA', '2026-12-10', '2026-12-16', ok)).toBe(true);
        expect([...redisStore.keys()].some((k) => k.includes(':last-cover:'))).toBe(false);
        redisStore.clear();
        OwnerAds.clearMemo();
        expect(await OwnerAds.coversAdsWindow('u1', 'US', 'NA', '2026-12-10', '2026-12-16', { ...bidBison({ fail: true }), redis: () => redis })).toBe(false);
    });
});

describe('latestDailyDocs (a reader asking for its newest days)', () => {
    const model = (stored) => ({
        findOne: (q) => ({ sort: (s) => ({ select: () => ({ lean: async () => {
            const list = [...stored].sort((a, b) => (a.metricDate < b.metricDate ? -1 : 1));
            return s.metricDate === -1 ? list[list.length - 1] || null : list[0] || null;
        } }) }) }),
        find: jest.fn((q) => ({ sort: () => ({ lean: async () => stored.filter((d) => d.metricDate >= q.metricDate.$gte && d.metricDate <= q.metricDate.$lte) }) })),
    });
    const stored = days('2026-11-01', '2026-12-10').map((metricDate) => ({ metricDate }));

    test('ends on Bid Bison\'s newest day when it is newer, same number of days', async () => {
        const read = jest.fn(async (from, to, local) => ({ from, to, local: local.length }));
        const d = bidBison({ measured: { spKeywords: days('2026-12-07', '2026-12-15') } });
        const out = await OwnerAds.latestDailyDocs({ model: model(stored), query: { userId: 'u1' }, lookbackDays: 30,
            reports: OwnerAds.READER_REPORTS.keywords, userId: 'u1', country: 'US', region: 'NA', read }, d);
        expect(out).toEqual({ from: '2026-11-16', to: '2026-12-15', local: 25 });
    });

    test('exactly the reader\'s own window when Bid Bison is not newer; every own day when no lookback', async () => {
        const read = jest.fn(async (from, to) => ({ from, to }));
        const d = bidBison({ measured: { spKeywords: days('2026-12-07', '2026-12-09') } });
        const args = { model: model(stored), query: { userId: 'u1' }, reports: OwnerAds.READER_REPORTS.keywords, userId: 'u1', country: 'US', region: 'NA', read };
        expect(await OwnerAds.latestDailyDocs({ ...args, lookbackDays: 7 }, d)).toEqual({ from: '2026-12-04', to: '2026-12-10' });
        expect(await OwnerAds.latestDailyDocs({ ...args, lookbackDays: undefined }, d)).toEqual({ from: '2026-11-01', to: '2026-12-10' });
    });

    test('no own day: null (the reader keeps its legacy path)', async () => {
        const read = jest.fn();
        expect(await OwnerAds.latestDailyDocs({ model: model([]), query: {}, lookbackDays: 7, reports: OwnerAds.READER_REPORTS.keywords,
            userId: 'u1', country: 'US', region: 'NA', read }, bidBison())).toBeNull();
        expect(read).not.toHaveBeenCalled();
    });
});

describe('the newest per-product batch', () => {
    const scopeOf = (batchDays) => ({ userId: 'u1', country: 'US', region: 'NA', days: batchDays });
    const withBatch = (d, latest, batchDays) => {
        const redis = { get: async (k) => (k.includes('batch-days') ? require('zlib').gzipSync(Buffer.from(JSON.stringify(scopeOf(batchDays)))).toString('base64') : null), set: async () => {} };
        return { ...d, redis: () => redis, latestBatchId: async () => latest, productLocal: async () => [] };
    };

    test('moved to end on Bid Bison\'s newest day (same number of days); an older batch keeps its days', async () => {
        const seen = [];
        const d = withBatch(bidBison({ measured: { product: days('2026-12-07', '2026-12-15') } }, seen), 'b-new', days('2026-11-11', '2026-12-10'));
        await OwnerAds.productBatchGroups('b-new', ['asin'], {}, null, d);
        const asked = seen.filter((b) => b.endpoint === 'ads-product-groups' && b.groupBy.length === 1);
        expect(asked[0].from).toBe('2026-11-16');
        expect(asked[asked.length - 1].to).toBe('2026-12-15');

        OwnerAds.clearMemo();
        const seen2 = [];
        const d2 = withBatch(bidBison({ measured: { product: days('2026-12-07', '2026-12-15') } }, seen2), 'b-new', days('2026-11-11', '2026-12-10'));
        await OwnerAds.productBatchGroups('b-old', ['asin'], {}, null, d2);
        const asked2 = seen2.filter((b) => b.endpoint === 'ads-product-groups' && b.groupBy.length === 1);
        expect(asked2[0].from).toBe('2026-11-11');
        expect(asked2[asked2.length - 1].to).toBe('2026-12-10');
    });
});

describe('targetingRows (weekly targets snapshot)', () => {
    const rows = days('2026-12-03', '2026-12-16').map((date) => ({ date, keywordId: '7', keywordType: 'TARGETING_EXPRESSION', cost: 1, clicks: 1, sales7d: 2 }));

    test('every one of the 14 days measured: the rows and the window', async () => {
        const out = await OwnerAds.targetingRows('u1', 'US', 'NA', 14, bidBison({ measured: { spTargeting: days('2026-12-03', '2026-12-16') }, rows: { spTargeting: rows } }));
        expect(out.window).toEqual({ startDate: '2026-12-03', endDate: '2026-12-16' });
        expect(out.rows).toHaveLength(14);
        const { targetsFromReport } = require('../../../Services/AmazonAds/AdsTargets.js');
        expect(targetsFromReport(out.rows)).toEqual([expect.objectContaining({ targetId: '7', cost: 14, clicks: 14, sales: 28 })]);
    });

    test('a day missing, Bid Bison down, or switch off: null (SellerQI asks Amazon)', async () => {
        expect(await OwnerAds.targetingRows('u1', 'US', 'NA', 14, bidBison({ measured: { spTargeting: days('2026-12-04', '2026-12-16') } }))).toBeNull();
        expect(await OwnerAds.targetingRows('u1', 'US', 'NA', 14, bidBison({ fail: true }))).toBeNull();
        process.env.ESF_SHARED_ADS = 'own';
        expect(await OwnerAds.targetingRows('u1', 'US', 'NA', 14, bidBison({ measured: { spTargeting: days('2026-12-03', '2026-12-16') } }))).toBeNull();
    });
});

describe('Ads phase gate', () => {
    const { ScheduledIntegration } = require('../../../Services/schedule/ScheduledIntegration.js');
    const PPCMetrics = require('../../../models/amazon-ads/PPCMetricsModel.js');

    test('own Ads data held and Bid Bison covers the window: the four reports are not asked, the day counts as fetched', async () => {
        jest.spyOn(PPCMetrics, 'exists').mockResolvedValue({ _id: 1 });
        jest.spyOn(OwnerAds, 'coversAdsWindow').mockResolvedValue(true);
        const fetchSpy = jest.spyOn(ScheduledIntegration, 'fetchScheduledApiData').mockResolvedValue({});
        jest.spyOn(ScheduledIntegration, '_logApiResultsToSession').mockResolvedValue();
        jest.spyOn(ScheduledIntegration, '_writePhaseSlices').mockResolvedValue();
        const out = await ScheduledIntegration.executeScheduledAdsPhase('u1', 'NA', 'US', { apiResults: { v2data: { success: true } } });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(out.success).toBe(true);
        expect(out.dataForNextPhase.apiResults).toMatchObject({ v2data: { success: true }, ppcMetricsAggregated: { success: true, source: 'bidbison' },
            ppcSpendsBySKU: { success: true }, adsKeywordsPerformanceData: { success: true }, ppcSpendsDateWise: { success: true } });
        expect(ScheduledIntegration._adsOutcomeOk(out.dataForNextPhase.apiResults)).toBe(true);
    });

    test('first fetch (no own Ads data), a day missing, the check failing, or switch off: own fetch', async () => {
        const covers = jest.spyOn(OwnerAds, 'coversAdsWindow').mockResolvedValue(true);
        const exists = jest.spyOn(PPCMetrics, 'exists').mockResolvedValue(null);
        const w = { startDate: '2026-11-17', endDate: '2026-12-16' };
        expect(await ScheduledIntegration._adsFromBidBison('u1', 'NA', 'US', {}, w)).toBe(false);
        exists.mockResolvedValue({ _id: 1 });
        covers.mockResolvedValue(false);
        expect(await ScheduledIntegration._adsFromBidBison('u1', 'NA', 'US', {}, w)).toBe(false);
        covers.mockRejectedValue(new Error('boom'));
        expect(await ScheduledIntegration._adsFromBidBison('u1', 'NA', 'US', {}, w)).toBe(false);
        covers.mockResolvedValue(true);
        process.env.ESF_SHARED_ADS = 'own';
        expect(await ScheduledIntegration._adsFromBidBison('u1', 'NA', 'US', {}, w)).toBe(false);
    });

    test('an async run\'s later ticks follow its first decision', async () => {
        const covers = jest.spyOn(OwnerAds, 'coversAdsWindow').mockResolvedValue(true);
        const w = { startDate: '2026-11-17', endDate: '2026-12-16' };
        const fromBidBison = ScheduledIntegration._bidBisonAdsResults();
        expect(await ScheduledIntegration._adsFromBidBison('u1', 'NA', 'US', { adsAsyncStarted: true, apiResults: fromBidBison }, w)).toBe(true);
        expect(await ScheduledIntegration._adsFromBidBison('u1', 'NA', 'US', { adsAsyncStarted: true, apiResults: {} }, w)).toBe(false);
        expect(covers).not.toHaveBeenCalled();
    });

    test('catch-up: a window Bid Bison holds is not asked again', async () => {
        jest.spyOn(PPCMetrics, 'exists').mockResolvedValue({ _id: 1 });
        const covers = jest.spyOn(OwnerAds, 'coversAdsWindow').mockResolvedValue(true);
        const fetchSpy = jest.spyOn(ScheduledIntegration, 'fetchScheduledApiData').mockResolvedValue({});
        const out = await ScheduledIntegration.executeAdsCatchupPhase('u1', 'NA', 'US', { catchupDate: '2026-12-01' });
        expect(out).toEqual({ success: true, error: null });
        expect(covers).toHaveBeenCalledWith('u1', 'US', 'NA', '2026-12-01', '2026-12-01');
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});

describe('search terms (batch 4)', () => {
    const { ScheduledIntegration } = require('../../../Services/schedule/ScheduledIntegration.js');
    const SearchTerms = require('../../../models/amazon-ads/SearchTermsModel.js');
    const ctx = { marketplaceIds: [], productArrays: { asinArray: [], skuArray: [] }, dataToSend: {} };

    test('coversSearchTermsWindow: every day of the SP search-term report, nothing else asked, no last-good copy', async () => {
        const seen = [];
        expect(await OwnerAds.coversSearchTermsWindow('u1', 'US', 'NA', '2026-11-17', '2026-12-16',
            bidBison({ measured: { spSearchTerm: days('2026-11-17', '2026-12-16') } }, seen))).toBe(true);
        expect(seen.every((b) => b.reportTypeId === 'spSearchTerm')).toBe(true);
        expect(await OwnerAds.coversSearchTermsWindow('u2', 'US', 'NA', '2026-11-17', '2026-12-16',
            bidBison({ measured: { spSearchTerm: days('2026-11-18', '2026-12-16') } }))).toBe(false);
        expect(await OwnerAds.coversSearchTermsWindow('u3', 'US', 'NA', '2026-11-17', '2026-12-16', bidBison({ fail: true }))).toBe(false);
    });

    test('own search terms held and Bid Bison covers the window: searchKeywords is left out, the step counts as fetched', async () => {
        jest.spyOn(SearchTerms, 'exists').mockResolvedValue({ _id: 1 });
        jest.spyOn(OwnerAds, 'coversSearchTermsWindow').mockResolvedValue(true);
        jest.spyOn(ScheduledIntegration, '_prepareForBatchPhase').mockResolvedValue(ctx);
        const fetchSpy = jest.spyOn(ScheduledIntegration, 'fetchScheduledApiData').mockResolvedValue({ negativeKeywords: { success: true } });
        const asyncSpy = jest.spyOn(ScheduledIntegration, '_runAsyncAdsPhase').mockResolvedValue({ success: true });
        jest.spyOn(ScheduledIntegration, '_logApiResultsToSession').mockResolvedValue();
        jest.spyOn(ScheduledIntegration, '_writePhaseSlices').mockResolvedValue();
        const out = await ScheduledIntegration.executeScheduledBatch4Phase('u1', 'NA', 'US', {});
        expect(asyncSpy).not.toHaveBeenCalled();
        expect(fetchSpy.mock.calls[0][0]._excludeFunctions).toEqual(['searchKeywords']);
        expect(out.success).toBe(true);
        expect(out.dataForNextPhase.apiResults).toMatchObject({ negativeKeywords: { success: true }, searchKeywords: { success: true, error: null } });
    });

    test('no own search terms yet (first fetch), or Bid Bison does not cover: SellerQI fetches its own', async () => {
        jest.spyOn(ScheduledIntegration, '_prepareForBatchPhase').mockResolvedValue(ctx);
        const fetchSpy = jest.spyOn(ScheduledIntegration, 'fetchScheduledApiData').mockResolvedValue({});
        const asyncSpy = jest.spyOn(ScheduledIntegration, '_runAsyncAdsPhase').mockResolvedValue({ success: true });
        jest.spyOn(ScheduledIntegration, '_logApiResultsToSession').mockResolvedValue();
        jest.spyOn(ScheduledIntegration, '_writePhaseSlices').mockResolvedValue();
        const cover = jest.spyOn(OwnerAds, 'coversSearchTermsWindow').mockResolvedValue(true);
        const exists = jest.spyOn(SearchTerms, 'exists').mockResolvedValue(null);
        expect(await ScheduledIntegration._searchTermsFromBidBison('u1', 'NA', 'US', { startDate: '2026-11-17', endDate: '2026-12-16' })).toBe(false);
        expect(cover).not.toHaveBeenCalled();
        exists.mockResolvedValue({ _id: 1 });
        cover.mockResolvedValue(false);
        await ScheduledIntegration.executeScheduledBatch4Phase('u1', 'NA', 'US', {});
        const ownFetch = asyncSpy.mock.calls.length > 0 || (fetchSpy.mock.calls[0] && !fetchSpy.mock.calls[0][0]._excludeFunctions);
        expect(ownFetch).toBe(true);
        process.env.ESF_SHARED_ADS = 'own';
        expect(await ScheduledIntegration._searchTermsFromBidBison('u1', 'NA', 'US', { startDate: '2026-11-17', endDate: '2026-12-16' })).toBe(false);
    });
});

describe('forgetAccount (before the daily run builds the analysis)', () => {
    const fakeRedis = () => {
        const m = new Map();
        return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, incr: async (k) => { const n = Number(m.get(k) || 0) + 1; m.set(k, String(n)); return n; }, expire: async () => 1 };
    };

    test('a cached answer is used until the account is forgotten; then Bid Bison is asked again; other accounts keep theirs', async () => {
        const r = fakeRedis();
        const older = { ...bidBison({ measured: { spCampaigns: days('2026-12-07', '2026-12-14') } }), redis: () => r };
        const newer = { ...bidBison({ measured: { spCampaigns: days('2026-12-07', '2026-12-16') } }), redis: () => r };
        const R = OwnerAds.READER_REPORTS.dateWise;
        expect(await OwnerAds.newestDay('u1', 'US', 'NA', R, older)).toBe('2026-12-14');
        expect(await OwnerAds.newestDay('u2', 'US', 'NA', R, older)).toBe('2026-12-14');
        OwnerAds.clearMemo();
        expect(await OwnerAds.newestDay('u1', 'US', 'NA', R, newer)).toBe('2026-12-14');
        await OwnerAds.forgetAccount('u1', 'US', 'NA', { redis: () => r });
        expect(await OwnerAds.newestDay('u1', 'US', 'NA', R, newer)).toBe('2026-12-16');
        expect(await OwnerAds.newestDay('u2', 'US', 'NA', R, newer)).toBe('2026-12-14');
        expect([...r.m.keys()].some((k) => k.startsWith('owner:ads:v1:last-days:u1:'))).toBe(true);
    });
});

describe('freshness sweeper', () => {
    const sweeper = require('../../../Services/BackgroundJobs/freshnessSweeper.js');
    const PPCMetrics = require('../../../models/amazon-ads/PPCMetricsModel.js');
    const now = new Date('2026-12-18T12:00:00Z');
    const stored = (list) => jest.spyOn(PPCMetrics, 'find').mockReturnValue({ select: () => ({ lean: async () => list.map((metricDate) => ({ metricDate })) }) });

    test('days Bid Bison holds are not missing; the others are', async () => {
        stored([]);
        jest.spyOn(PPCMetrics, 'exists').mockResolvedValue({ _id: 1 });
        const own = await (async () => { process.env.ESF_SHARED_ADS = 'own'; const m = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', now); process.env.ESF_SHARED_ADS = 'owner'; return m; })();
        expect(own.length).toBeGreaterThan(2);
        const held = own.filter((d) => d !== own[0]);
        const covered = jest.spyOn(OwnerAds, 'coveredAdsDays').mockResolvedValue(held);
        expect(await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', now)).toEqual([own[0]]);
        expect(covered).toHaveBeenCalledWith('u1', 'US', 'NA', [...own].sort()[0], [...own].sort()[own.length - 1]);
    });

    test('no own Ads data yet, or Bid Bison cannot answer: every missing day stays', async () => {
        stored([]);
        const exists = jest.spyOn(PPCMetrics, 'exists').mockResolvedValue(null);
        const covered = jest.spyOn(OwnerAds, 'coveredAdsDays').mockResolvedValue([]);
        const all = await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', now);
        expect(all.length).toBeGreaterThan(2);
        expect(covered).not.toHaveBeenCalled();
        exists.mockResolvedValue({ _id: 1 });
        covered.mockResolvedValue(null);
        expect(await sweeper.findMissingDatesForAccount('u1', 'US', 'NA', now)).toEqual(all);
    });
});
