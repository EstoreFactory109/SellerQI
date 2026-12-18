/**
 * Central fetch, step 3 (direct read): Bid Bison owns the Ads reports.
 *
 * With ESF_SHARED_ADS=owner, SellerQI's daily Ads totals (PPCMetrics: the dashboard, profit, TACoS, QMate, emails) are read from
 * the campaign reports Bid Bison already stored (POST <bidbison internal>/data/ads-rows, scope data:read), not from a second copy.
 *
 * Same numbers as today: Bid Bison answers its rows under Amazon's own column names, the columns SellerQI asks Amazon for; they go
 * through SellerQI's own processing (GetPPCMetrics processReportData + buildDailyMetricsDocuments), so every sum, attribution
 * window and rounding is SellerQI's.
 *
 * Per day and per ad type: a type Bid Bison has a settled finished report for is taken from Bid Bison (an empty report = a real
 * zero); a type it has not is kept from SellerQI's own stored day (GetPPCMetrics mergeDailyMetricsDoc). A day Bid Bison has
 * nothing for stays SellerQI's own. So a missing or failed read is never read as zero.
 *
 * Fast: one answer per account, marketplace and window is cached in Redis (gzip) for CACHE_MINUTES; calls made together share one
 * read; when Bid Bison cannot answer, the last good answer (kept LAST_GOOD_DAYS) is used, else SellerQI's own stored days.
 */
const zlib = require('zlib');
const logger = require('../../utils/Logger.js');

const CACHE_MINUTES = 30;
const LAST_GOOD_DAYS = 8;
const PAGE_ROWS = 20_000;
const MAX_PAGES = 50;
const MAX_WINDOW_DAYS = 62;
const ASK_TIMEOUT_MS = 30_000;
const MEMO_MS = 60_000;
const KEY = 'owner:ads:v1';

/** SellerQI's campaign types -> the Bid Bison report that holds them (Amazon adProduct / reportTypeId). */
const CAMPAIGN_REPORTS = {
    SPONSORED_PRODUCTS: 'spCampaigns',
    SPONSORED_BRANDS: 'sbCampaigns',
    SPONSORED_DISPLAY: 'sdCampaigns',
    SPONSORED_TELEVISION: 'stCampaigns',
};

const enabled = () => String(process.env.ESF_SHARED_ADS || '').trim().toLowerCase() === 'owner';

const defaults = {
    internalUrl: () => require('../../config/estorefactory.js').estorefactory().apps?.bidbison?.internalUrl || '',
    mintToken: (app, scopes) => require('./ServiceTokens.js').serviceTokens().mintAppToken(app, scopes),
    sfIdOf: (userId) => require('../Billing/people.js').sfIdOf(userId),
    profileIdOf: (userId, country, region) => profileIdOf(userId, country, region),
    fetch: (...a) => fetch(...a),
    redis: () => { try { return require('../../config/redisConn.js').getRedisClient(); } catch (_) { return null; } },
    ppc: () => require('../AmazonAds/GetPPCMetrics.js'),
    keywords: () => require('../AmazonAds/GetWastedSpendKeywords.js'),
    searchTerms: () => require('../AmazonAds/GetSearchKeywords.js'),
};

const memo = new Map();
const pack = (value) => zlib.gzipSync(Buffer.from(JSON.stringify(value))).toString('base64');
const unpack = (text) => JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64')).toString('utf8'));

async function cacheGet(d, key) {
    const r = d.redis();
    if (!r) return null;
    try { const v = await r.get(key); return v ? unpack(v) : null; } catch (e) { logger.warn(`[OwnerAds] cache read failed: ${e.message}`); return null; }
}
async function cacheSet(d, key, value, seconds) {
    const r = d.redis();
    if (!r) return;
    try { await r.set(key, pack(value), { EX: seconds }); } catch (e) { logger.warn(`[OwnerAds] cache write failed: ${e.message}`); }
}

/** The Ads profile SellerQI uses for this marketplace (its newest seller document), or null. */
async function profileIdOf(userId, country, region) {
    const Seller = require('../../models/user-auth/sellerCentralModel.js');
    const seller = await Seller.findOne({ User: userId }).sort({ createdAt: -1 }).select('sellerAccount.country sellerAccount.region sellerAccount.ProfileId').lean();
    const account = (seller?.sellerAccount || []).find((a) => a.country === country && a.region === region && a.ProfileId);
    return account ? String(account.ProfileId) : null;
}

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function windowsOf(from, to) {
    const out = [];
    for (let start = from; start <= to; start = addDays(start, MAX_WINDOW_DAYS)) {
        const end = addDays(start, MAX_WINDOW_DAYS - 1);
        out.push([start, end < to ? end : to]);
    }
    return out;
}

/** Every row of one report and window from Bid Bison, with its days. Throws when Bid Bison cannot answer. */
async function readReport(d, base, body) {
    const rows = [];
    let after = 0;
    let first = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        const response = await d.fetch(`${base}/data/ads-rows`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('bidbison', ['data:read'])}` },
            body: JSON.stringify({ ...body, after, limit: PAGE_ROWS }),
        });
        if (!response.ok) throw new Error(`Bid Bison answered HTTP ${response.status}`);
        const data = (await response.json().catch(() => ({}))).data;
        if (!data || !Array.isArray(data.rows) || !data.days) throw new Error('Bid Bison answered without rows');
        if (!first) first = data;
        rows.push(...data.rows);
        if (!data.next) return { days: first.days, fetchedAt: first.fetchedAt || 0, rows };
        after = data.next;
    }
    throw new Error('Bid Bison answered too many pages');
}

/** Per campaign type: the days Bid Bison measured (done + no data), its rows, and when it fetched them. */
async function readFromBidBison(d, userId, country, region, from, to) {
    const base = d.internalUrl();
    if (!base) return null;
    const [sfUserId, profileId] = await Promise.all([d.sfIdOf(userId), d.profileIdOf(userId, country, region)]);
    if (!sfUserId || !profileId) return null;
    const out = { profileId, types: {} };
    for (const [campaignType, reportTypeId] of Object.entries(CAMPAIGN_REPORTS)) {
        const entry = { measured: [], rows: [], fetchedAt: 0 };
        for (const [start, end] of windowsOf(from, to)) {
            const part = await readReport(d, base, { sfUserId, profileId, adProduct: campaignType, reportTypeId, from: start, to: end });
            entry.measured.push(...part.days.done, ...part.days.noData);
            entry.rows.push(...part.rows);
            entry.fetchedAt = Math.max(entry.fetchedAt, part.fetchedAt);
        }
        out.types[campaignType] = entry;
    }
    return out;
}

/**
 * The daily documents of [from, to]: SellerQI's own stored days with Bid Bison's measured types laid over them, built with
 * SellerQI's own processing. `localDocs`: SellerQI's stored lean documents of the window.
 */
async function buildDocs(answer, localDocs, userIdStr, country, region, d) {
    const ppc = d.ppc();
    const localByDay = new Map((localDocs || []).map((doc) => [doc.metricDate, doc]));
    const usableByDay = new Map();
    let fetchedAt = 0;
    const results = [];
    for (const [campaignType, entry] of Object.entries(answer.types)) {
        const measured = new Set(entry.measured);
        for (const day of measured) {
            if (!usableByDay.has(day)) usableByDay.set(day, []);
            usableByDay.get(day).push(campaignType);
        }
        fetchedAt = Math.max(fetchedAt, entry.fetchedAt);
        // Only rows of measured days (Bid Bison answers no others).
        const rows = entry.rows.filter((r) => measured.has(String(r.date).slice(0, 10)));
        if (!rows.length) continue;
        results.push({ campaignType, metrics: await ppc.processReportData(rows, campaignType), skipped: false });
    }
    const built = new Map(ppc.buildDailyMetricsDocuments(results, answer.profileId).map((doc) => [doc.metricDate, doc]));
    const at = fetchedAt ? new Date(fetchedAt * 1000) : null;
    const days = new Set([...localByDay.keys(), ...usableByDay.keys()]);
    const docs = [];
    for (const day of [...days].sort()) {
        const usable = usableByDay.get(day) || [];
        const local = localByDay.get(day) || null;
        if (!usable.length) { docs.push(local); continue; }
        const fresh = built.get(day) || (() => {
            // Every measured type of this day came back empty: a real zero for them.
            const breakdown = ppc.emptyBreakdown();
            return {
                metricDate: day, profileId: answer.profileId, dateRange: { startDate: day, endDate: day },
                summary: ppc.summariseBreakdown(breakdown), campaignTypeBreakdown: breakdown,
                processedCampaignTypes: [], campaignSummaries: ppc.emptySummaries(), dateWiseMetrics: [],
            };
        })();
        const merged = ppc.mergeDailyMetricsDoc(fresh, local, usable);
        docs.push({
            ...(local ? { _id: local._id } : {}),
            userId: userIdStr, country, region, ...merged, metricDate: day,
            // When Amazon's data was fetched (Bid Bison's request), so freshness checks keep their meaning.
            createdAt: local?.createdAt || at, updatedAt: at || local?.updatedAt,
        });
    }
    return docs;
}

/**
 * One answer per kind, account, marketplace and window: shared by calls made together, cached in Redis for CACHE_MINUTES, and
 * when Bid Bison cannot answer the last good answer (LAST_GOOD_DAYS) is used, else null (the caller keeps SellerQI's own data).
 */
async function cachedAnswer(d, kind, scope, read, label) {
    const memoKey = `${kind}:${scope}`;
    const hit = memo.get(memoKey);
    if (hit && Date.now() - hit.at < MEMO_MS) return hit.promise;
    const promise = (async () => {
        const cached = await cacheGet(d, `${KEY}:${kind}:${scope}`);
        if (cached) return cached;
        try {
            const answer = await read();
            if (!answer) return null;
            await cacheSet(d, `${KEY}:${kind}:${scope}`, answer, CACHE_MINUTES * 60);
            await cacheSet(d, `${KEY}:last-${kind}:${scope}`, answer, LAST_GOOD_DAYS * 86400);
            return answer;
        } catch (e) {
            const last = await cacheGet(d, `${KEY}:last-${kind}:${scope}`);
            logger.warn(`[OwnerAds] ${label}: Bid Bison could not answer (${e.message}); ${last ? 'last good copy' : "SellerQI's own data"} used`);
            return last || null;
        }
    })();
    memo.set(memoKey, { at: Date.now(), promise });
    promise.catch(() => memo.delete(memoKey));
    return promise;
}

/**
 * SellerQI's PPCMetrics daily documents of [from, to] (YYYY-MM-DD), with Bid Bison's data, sorted by day; or null when the
 * switch is off or nothing could be read (then the caller keeps `localDocs`, SellerQI's own stored documents of the window).
 */
async function ppcDailyDocs(userId, country, region, from, to, localDocs, deps = {}) {
    if (!enabled() || !userId || !country || !region || !from || !to || from > to) return null;
    const d = { ...defaults, ...deps };
    const userIdStr = String(userId);
    const scope = `${userIdStr}:${country}:${region}:${from}:${to}`;
    const answer = await cachedAnswer(d, 'ppc', scope, () => readFromBidBison(d, userIdStr, country, region, from, to), `PPC ${country}/${region} ${from}..${to}`);
    if (!answer) return null;
    return buildDocs(answer, localDocs, userIdStr, country, region, d);
}

/** Bid Bison's SP keyword rows of [from, to]: the days it measured (done + no data), its rows, when it fetched them. */
async function readSpRowsFromBidBison(d, reportTypeId, userId, country, region, from, to) {
    const base = d.internalUrl();
    if (!base) return null;
    const [sfUserId, profileId] = await Promise.all([d.sfIdOf(userId), d.profileIdOf(userId, country, region)]);
    if (!sfUserId || !profileId) return null;
    const out = { measured: [], rows: [], fetchedAt: 0 };
    for (const [start, end] of windowsOf(from, to)) {
        const part = await readReport(d, base, { sfUserId, profileId, adProduct: 'SPONSORED_PRODUCTS', reportTypeId, from: start, to: end });
        out.measured.push(...part.days.done, ...part.days.noData);
        out.rows.push(...part.rows);
        out.fetchedAt = Math.max(out.fetchedAt, part.fetchedAt);
    }
    return out;
}

/**
 * Daily documents of [from, to] built from Bid Bison's rows: a day Bid Bison measured takes its rows (mapped by `mapRow`, an
 * empty report = no rows that day) in the `field` array; any other day stays SellerQI's own (`localDocs`). Sorted by day.
 */
function mergeDailyDocs(answer, mapRow, field, userId, country, region, from, to, localDocs) {
    const measured = new Set(answer.measured);
    const byDay = new Map([...measured].map((day) => [day, []]));
    for (const row of answer.rows) {
        const mapped = mapRow(row);
        if (byDay.has(mapped.date)) byDay.get(mapped.date).push(mapped);
    }
    const at = answer.fetchedAt ? new Date(answer.fetchedAt * 1000) : null;
    const localByDay = new Map((localDocs || []).map((doc) => [doc.metricDate, doc]));
    const days = [...new Set([...localByDay.keys(), ...measured])].filter((day) => day >= from && day <= to).sort();
    return days.map((day) => {
        const local = localByDay.get(day) || null;
        if (!measured.has(day)) return local;
        return {
            ...(local || {}), userId: local?.userId ?? userId, country, region, metricDate: day,
            [field]: byDay.get(day),
            createdAt: local?.createdAt || at, updatedAt: at || local?.updatedAt,
        };
    });
}

/**
 * SellerQI's adsKeywordsPerformance daily documents of [from, to], with Bid Bison's keyword rows, sorted by day; or null when the
 * switch is off or nothing could be read. A day Bid Bison measured takes its rows (mapped by SellerQI's own
 * mapKeywordPerformanceRow; an empty report = no keywords that day); any other day stays SellerQI's own (`localDocs`).
 */
async function keywordDailyDocs(userId, country, region, from, to, localDocs, deps = {}) {
    if (!enabled() || !userId || !country || !region || !from || !to || from > to) return null;
    const d = { ...defaults, ...deps };
    const userIdStr = String(userId);
    const scope = `${userIdStr}:${country}:${region}:${from}:${to}`;
    const answer = await cachedAnswer(d, 'kw', scope, () => readSpRowsFromBidBison(d, 'spKeywords', userIdStr, country, region, from, to), `keywords ${country}/${region} ${from}..${to}`);
    if (!answer) return null;
    const { mapKeywordPerformanceRow } = d.keywords();
    return mergeDailyDocs(answer, mapKeywordPerformanceRow, 'keywordsData', userId, country, region, from, to, localDocs);
}

/**
 * SellerQI's SearchTerms daily documents of [from, to], with Bid Bison's search-term rows (mapped by SellerQI's own
 * mapSearchTermRow), as keywordDailyDocs. userId is a string here, as SearchTerms stores it.
 */
async function searchTermDailyDocs(userId, country, region, from, to, localDocs, deps = {}) {
    if (!enabled() || !userId || !country || !region || !from || !to || from > to) return null;
    const d = { ...defaults, ...deps };
    const userIdStr = String(userId);
    const scope = `${userIdStr}:${country}:${region}:${from}:${to}`;
    const answer = await cachedAnswer(d, 'st', scope, () => readSpRowsFromBidBison(d, 'spSearchTerm', userIdStr, country, region, from, to), `search terms ${country}/${region} ${from}..${to}`);
    if (!answer) return null;
    const { mapSearchTermRow } = d.searchTerms();
    return mergeDailyDocs(answer, mapSearchTermRow, 'searchTermData', userIdStr, country, region, from, to, localDocs);
}

const clearMemo = () => memo.clear();

module.exports = { enabled, ppcDailyDocs, keywordDailyDocs, searchTermDailyDocs, clearMemo, CAMPAIGN_REPORTS, windowsOf };
