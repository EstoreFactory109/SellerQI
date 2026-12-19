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
// How far back Bid Bison's newest measured day is looked for (a reader anchors on it once SellerQI stops saving its own).
const NEWEST_LOOK_DAYS = 10;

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
    fetch: require('./ownerCallLimit.js').limitedFetch(ASK_TIMEOUT_MS),
    redis: () => { try { return require('../../config/redisConn.js').getRedisClient(); } catch (_) { return null; } },
    ppc: () => require('../AmazonAds/GetPPCMetrics.js'),
    keywords: () => require('../AmazonAds/GetWastedSpendKeywords.js'),
    searchTerms: () => require('../AmazonAds/GetSearchKeywords.js'),
    dateWise: () => require('../AmazonAds/GetDateWiseSpendKeywords.js'),
    productLocal: (localMatch, days, spec) => productLocalGroups(localMatch, days, spec),
    settledDay: (country) => require('../../utils/marketplaceTimezone.js').adsSettledYesterdayStr(country),
    stActive: (userId, country, region, since) => stActive(userId, country, region, since),
    latestBatchId: async (userId, country, region) => {
        const Item = require('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js');
        const mongoose = require('mongoose');
        const uid = mongoose.Types.ObjectId.isValid(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;
        return (await Item.findLatestBatchMeta(uid, country, region))?.batchId || null;
    },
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
/** Appends every item of `more` to `list` (a spread push passes each row as an argument and overflows the stack past ~100k rows). */
function appendAll(list, more) {
    for (const item of more) list.push(item);
    return list;
}

/**
 * Amazon's report JSON gives ids (campaignId, adGroupId, keywordId, ...) as numbers, and SellerQI's own download parses it with
 * JSON.parse, so its stored rows hold numbers. Bid Bison answers them as text. Number(text) is the same double JSON.parse makes
 * of the same digits, so a row read from Bid Bison carries exactly the id SellerQI would have stored. Other text is left as is.
 */
const ID_KEY = /^(campaign|adGroup|keyword|ad|target|portfolio)Id$/;
function amazonIds(row) {
    if (!row || typeof row !== 'object') return row;
    for (const key of Object.keys(row)) {
        const v = row[key];
        if (ID_KEY.test(key) && typeof v === 'string' && /^\d{1,20}$/.test(v)) row[key] = Number(v);
    }
    return row;
}

async function readReport(d, base, body, pageRows = PAGE_ROWS) {
    const rows = [];
    let after = 0;
    let first = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        const response = await d.fetch(`${base}/data/ads-rows`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('bidbison', ['data:read'])}` },
            body: JSON.stringify({ ...body, after, limit: pageRows }),
        });
        if (!response.ok) throw new Error(`Bid Bison answered HTTP ${response.status}`);
        const data = (await response.json().catch(() => ({}))).data;
        if (!data || !Array.isArray(data.rows) || !data.days) throw new Error('Bid Bison answered without rows');
        if (!first) first = data;
        appendAll(rows, data.rows.map(amazonIds));
        // A days-only read (one row asked): Bid Bison answers every day of the window on the first page.
        if (!data.next || pageRows < PAGE_ROWS) return { days: first.days, fetchedAt: first.fetchedAt || 0, rows };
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
            appendAll(entry.rows, part.rows);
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
async function cachedAnswer(d, kind, scope, read, label, { lastGood = true, account = null } = {}) {
    const memoKey = `${kind}:${scope}`;
    const hit = memo.get(memoKey);
    if (hit && Date.now() - hit.at < MEMO_MS) return hit.promise;
    const promise = (async () => {
        const key = `${KEY}:${kind}:g${await generationOf(d, account)}:${scope}`;
        const cached = await cacheGet(d, key);
        if (cached) return cached;
        try {
            const answer = await read();
            if (!answer) return null;
            await cacheSet(d, key, answer, CACHE_MINUTES * 60);
            if (lastGood) await cacheSet(d, `${KEY}:last-${kind}:${scope}`, answer, LAST_GOOD_DAYS * 86400);
            return answer;
        } catch (e) {
            const last = lastGood ? await cacheGet(d, `${KEY}:last-${kind}:${scope}`) : null;
            logger.warn(`[OwnerAds] ${label}: Bid Bison could not answer (${e.message}); ${last ? 'last good copy' : "SellerQI's own data"} used`);
            return last || null;
        }
    })();
    memo.set(memoKey, { at: Date.now(), promise, account });
    promise.catch(() => memo.delete(memoKey));
    return promise;
}

const accountOf = (userId, country, region) => `${String(userId)}:${country}:${region}`;
const generationKey = (account) => `${KEY}:gen:${account}`;

/** The account's cache generation (a number bumped by forgetAccount); '0' without Redis or an account. */
async function generationOf(d, account) {
    if (!account) return '0';
    const r = d.redis();
    if (!r) return '0';
    try { return (await r.get(generationKey(account))) || '0'; } catch (_) { return '0'; }
}

/**
 * Forgets the account's cached Bid Bison answers (memo and the 30-minute Redis copies; the last-good copies stay), so the next read
 * asks Bid Bison again. The daily run calls it before it builds the account's analysis, tasks and snapshots.
 */
async function forgetAccount(userId, country, region, deps = {}) {
    if (!enabled() || !userId || !country || !region) return;
    const d = { ...defaults, ...deps };
    const account = accountOf(userId, country, region);
    for (const [k, v] of memo) if (v.account === account) memo.delete(k);
    const r = d.redis();
    if (!r) return;
    try {
        await r.incr(generationKey(account));
        await r.expire(generationKey(account), LAST_GOOD_DAYS * 86400);
    } catch (e) { logger.warn(`[OwnerAds] could not forget cached answers of ${account}: ${e.message}`); }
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
    const answer = await cachedAnswer(d, 'ppc', scope, () => readFromBidBison(d, userIdStr, country, region, from, to), `PPC ${country}/${region} ${from}..${to}`, { account: accountOf(userIdStr, country, region) });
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
        appendAll(out.rows, part.rows);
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
    const answer = await cachedAnswer(d, 'kw', scope, () => readSpRowsFromBidBison(d, 'spKeywords', userIdStr, country, region, from, to), `keywords ${country}/${region} ${from}..${to}`, { account: accountOf(userIdStr, country, region) });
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
    const answer = await cachedAnswer(d, 'st', scope, () => readSpRowsFromBidBison(d, 'spSearchTerm', userIdStr, country, region, from, to), `search terms ${country}/${region} ${from}..${to}`, { account: accountOf(userIdStr, country, region) });
    if (!answer) return null;
    const { mapSearchTermRow } = d.searchTerms();
    return mergeDailyDocs(answer, mapSearchTermRow, 'searchTermData', userIdStr, country, region, from, to, localDocs);
}

/**
 * SellerQI's GetDateWisePPCspend daily documents of [from, to] (SP campaign rows per day: cost, clicks, impressions, sales7d /
 * sales14d as text), with Bid Bison's spCampaigns rows mapped by SellerQI's own mapDateWiseSpendRow, as keywordDailyDocs. Row
 * dates are Dates (midnight UTC), as Mongo returns the stored ones. userId is a string here, as the collection stores it.
 */
async function dateWiseDailyDocs(userId, country, region, from, to, localDocs, deps = {}) {
    if (!enabled() || !userId || !country || !region || !from || !to || from > to) return null;
    const d = { ...defaults, ...deps };
    const userIdStr = String(userId);
    const scope = `${userIdStr}:${country}:${region}:${from}:${to}`;
    const answer = await cachedAnswer(d, 'dw', scope, () => readSpRowsFromBidBison(d, 'spCampaigns', userIdStr, country, region, from, to), `date-wise spend ${country}/${region} ${from}..${to}`, { account: accountOf(userIdStr, country, region) });
    if (!answer) return null;
    const { mapDateWiseSpendRow } = d.dateWise();
    const docs = mergeDailyDocs(answer, mapDateWiseSpendRow, 'dateWisePPCSpends', userIdStr, country, region, from, to, localDocs);
    const measured = new Set(answer.measured);
    return docs.map((doc) => (measured.has(doc.metricDate)
        ? { ...doc, dateWisePPCSpends: doc.dateWisePPCSpends.map((r) => ({ ...r, date: new Date(`${r.date}T00:00:00.000Z`) })) }
        : doc));
}

// ── Per-product Ads (ProductWiseSponsoredAdsItem) ───────────────────────────────────────────────────────────────────────
//
// Bid Bison answers per-product numbers already summed by the keys a reader groups by (POST /data/ads-product-groups), over the
// days both its SP and SD advertised-product reports have from a settled report. Days it has not measured are summed from
// SellerQI's own rows with the same grouping (`localMatch`: the reader's own match, e.g. its account or its batch), and the two
// are added up key by key. So every reader keeps its grouping, its days and its batch, and a day Bid Bison cannot answer is
// never read as zero.

const PRODUCT_KEYS = ['date', 'adType', 'asin', 'sku', 'campaignId', 'campaignName', 'adGroupId'];
// sales30 / purchases30: `sales` / `purchases`, or for old rows saved without them `salesIn30Days` / `purchasedIn30Days` (the rule
// of the readers that fall back: campaign totals, AdsEngine, the product page). Bid Bison's rows always carry both, so for them
// sales30 = sales and purchases30 = purchases.
const PRODUCT_METRICS = ['spend', 'sales', 'sales30', 'purchases', 'purchases30', 'unitsSoldClicks', 'clicks', 'impressions'];

function daysBetween(from, to) {
    const out = [];
    if (!from || !to || from > to) return out;
    for (let day = from; day <= to && out.length < 4000; day = addDays(day, 1)) out.push(day);
    return out;
}

/** Runs of at most MAX_WINDOW_DAYS calendar days over a sorted day list: [from, to, days]. */
function dayChunks(days) {
    const out = [];
    for (const day of days) {
        const last = out[out.length - 1];
        if (last && addDays(last[0], MAX_WINDOW_DAYS - 1) >= day) { last[1] = day; last[2].push(day); continue; }
        out.push([day, day, [day]]);
    }
    return out;
}

const groupKeyOf = (g, groupBy) => JSON.stringify(groupBy.map((k) => (g[k] === undefined ? null : g[k])));

/** Adds groups up key by key (names and the first ad type from the first group seen). */
function mergeProductGroups(lists, groupBy) {
    const byKey = new Map();
    for (const list of lists) {
        for (const g of list || []) {
            const key = groupKeyOf(g, groupBy);
            const seen = byKey.get(key);
            if (!seen) { byKey.set(key, { ...g }); continue; }
            for (const m of PRODUCT_METRICS) seen[m] = (seen[m] || 0) + (g[m] || 0);
        }
    }
    return [...byKey.values()];
}

/** SellerQI's own rows of `days`, grouped as Bid Bison groups them. */
async function productLocalGroups(localMatch, days, spec) {
    if (!days.length) return [];
    const Item = require('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js');
    const match = { ...localMatch, date: { $in: days } };
    if (spec.asins) match.asin = { $in: spec.asins };
    if (spec.campaignIds) match.campaignId = { $in: spec.campaignIds };
    if (spec.adTypes) match.adType = { $in: spec.adTypes };
    if (spec.withAdGroup) match.adGroupId = { $nin: [null, ''] };
    const group = { _id: spec.groupBy.length ? Object.fromEntries(spec.groupBy.map((k) => [k, `$${k}`])) : null };
    if (spec.groupBy.includes('campaignId') && !spec.groupBy.includes('campaignName')) group.campaignName = { $first: '$campaignName' };
    if (spec.groupBy.includes('adGroupId')) group.adGroupName = { $first: '$adGroupName' };
    if (!spec.groupBy.includes('adType')) group.adType = { $first: '$adType' };
    for (const m of PRODUCT_METRICS) group[m] = { $sum: { $ifNull: [`$${m}`, 0] } };
    group.sales30 = { $sum: { $ifNull: ['$sales', { $ifNull: ['$salesIn30Days', 0] }] } };
    group.purchases30 = { $sum: { $ifNull: ['$purchases', { $ifNull: ['$purchasedIn30Days', 0] }] } };
    const rows = await Item.aggregate([{ $match: match }, { $group: group }]).allowDiskUse(true);
    return rows.map(({ _id, ...rest }) => ({ ...(_id || {}), ...rest }));
}

/** Bid Bison's groups over `days`: { measured, groups, fetchedAt }. Throws when it cannot answer; null when not set up. */
async function readProductGroups(d, userId, country, region, days, spec) {
    const base = d.internalUrl();
    if (!base) return null;
    const [sfUserId, profileId] = await Promise.all([d.sfIdOf(userId), d.profileIdOf(userId, country, region)]);
    if (!sfUserId || !profileId) return null;
    const lists = [];
    const measured = [];
    let fetchedAt = 0;
    for (const [from, to, only] of dayChunks(days)) {
        const response = await d.fetch(`${base}/data/ads-product-groups`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('bidbison', ['data:read'])}` },
            body: JSON.stringify({ sfUserId, profileId, from, to, onlyDays: only, ...spec }),
        });
        if (!response.ok) throw new Error(`Bid Bison answered HTTP ${response.status}`);
        const data = (await response.json().catch(() => ({}))).data;
        if (!data || !Array.isArray(data.groups) || !data.days) throw new Error('Bid Bison answered without groups');
        // Too many groups: Bid Bison answers nothing, and SellerQI keeps its own (never a part).
        if (data.tooMany) return null;
        measured.push(...data.days.done, ...data.days.noData);
        lists.push(data.groups.map((g) => ({ ...g, sales30: g.sales, purchases30: g.purchases })));
        fetchedAt = Math.max(fetchedAt, data.fetchedAt || 0);
    }
    return { measured, groups: mergeProductGroups(lists, spec.groupBy), fetchedAt };
}

/**
 * Per-product Ads groups of `days` for one account and marketplace: Bid Bison's for the days it measured, SellerQI's own
 * (`localMatch`) for the rest, added up by `spec.groupBy` (subset of date, adType, asin, sku, campaignId, campaignName, adGroupId). Each group
 * carries its keys, campaignName / adGroupName when grouped by their ids, adType (the first one when not grouped by it) and the
 * sums spend, sales, purchases, unitsSoldClicks, clicks, impressions. Null when the switch is off or Bid Bison cannot be read
 * (the caller keeps its own query).
 */
async function productGroups({ userId, country, region, days, localMatch, groupBy = [], asins, campaignIds, adTypes, withAdGroup }, deps = {}) {
    if (!enabled() || !userId || !country || !region || !Array.isArray(days)) return null;
    if (groupBy.some((k) => !PRODUCT_KEYS.includes(k))) throw new Error(`Unknown per-product key in ${groupBy}`);
    const d = { ...defaults, ...deps };
    const sorted = [...new Set(days)].sort();
    const spec = { groupBy };
    if (asins) spec.asins = asins;
    // Ids are text in both stores; anything else would match nothing in SellerQI's own query, so it is left to it.
    if (campaignIds && campaignIds.some((id) => typeof id !== 'string')) return null;
    if (asins && asins.some((a) => typeof a !== 'string')) return null;
    if (campaignIds) spec.campaignIds = campaignIds;
    if (adTypes) spec.adTypes = adTypes;
    if (withAdGroup) spec.withAdGroup = true;
    if (!sorted.length) return [];
    const userIdStr = String(userId);
    const scope = require('crypto').createHash('sha1').update(JSON.stringify([userIdStr, country, region, sorted, spec])).digest('hex');
    const answer = await cachedAnswer(d, 'pp', scope, () => readProductGroups(d, userIdStr, country, region, sorted, spec), `per-product ${country}/${region} ${sorted[0]}..${sorted[sorted.length - 1]}`, { account: accountOf(userIdStr, country, region) });
    if (!answer) return null;
    const measured = new Set(answer.measured);
    const rest = sorted.filter((day) => !measured.has(day));
    const local = rest.length ? await d.productLocal(localMatch, rest, spec) : [];
    return mergeProductGroups([answer.groups, local], groupBy);
}

/**
 * A batch's account and days ({ userId, country, region, days }), so a batch reader reads the same days from Bid Bison. A batch
 * is final once saved; its days are cached for 10 minutes (a batch read while it is being saved is read again soon). Null when the batch has no rows.
 */
async function batchScope(batchId, deps = {}) {
    if (!batchId) return null;
    const d = { ...defaults, ...deps };
    const key = `${KEY}:batch-days:${String(batchId)}`;
    const cached = await cacheGet(d, key);
    if (cached) return cached;
    const Item = require('../../models/amazon-ads/ProductWiseSponsoredAdsItemModel.js');
    const one = await Item.findOne({ batchId }).select('userId country region').lean();
    if (!one) return null;
    const days = (await Item.distinct('date', { batchId })).filter(Boolean).sort();
    const scope = { userId: String(one.userId), country: one.country, region: one.region, days };
    await cacheSet(d, key, scope, 600);
    return scope;
}

/**
 * The days a batch reader reads: the batch's own days, or, for the account's newest batch when Bid Bison has measured a newer day
 * (SellerQI stops saving batches once Bid Bison holds the days), the same number of days moved to end on that day. An older batch
 * (a reader asking for the newest batch holding one product) keeps its own days.
 */
async function latestBatchDays(batchId, scope, deps = {}) {
    const last = scope.days[scope.days.length - 1];
    if (!last) return scope.days;
    const d = { ...defaults, ...deps };
    const theirs = await newestDay(scope.userId, scope.country, scope.region, READER_REPORTS.product, deps);
    if (!theirs || theirs <= last) return scope.days;
    const newest = await d.latestBatchId(scope.userId, scope.country, scope.region);
    if (!newest || String(newest) !== String(batchId)) return scope.days;
    const shift = Math.round((Date.parse(`${theirs}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000);
    return scope.days.map((day) => addDays(day, shift));
}

/**
 * productGroups over one batch's own days (optionally narrowed by `keepDay`), SellerQI's own rows of that batch for the days Bid
 * Bison has not measured. Null when the switch is off or Bid Bison cannot answer.
 */
async function productBatchGroups(batchId, groupBy, filters = {}, keepDay = null, deps = {}) {
    if (!enabled() || !batchId) return null;
    const scope = await batchScope(batchId, deps);
    if (!scope) return null;
    const batchDays = await latestBatchDays(batchId, scope, deps);
    const days = keepDay ? batchDays.filter(keepDay) : batchDays;
    return productGroups({ userId: scope.userId, country: scope.country, region: scope.region, days,
        localMatch: { batchId }, groupBy, ...filters }, deps);
}

// ── Which days Bid Bison has, and the newest one ───────────────────────────────────────────────────────────────────────
//
// Once SellerQI stops fetching an account's Ads (the Ads phase skips the reports Bid Bison already holds), its own newest stored
// day stands still. A reader that dates its window from SellerQI's newest day then anchors on the newer of the two, so it keeps
// the same number of days and ends on the newest day either has.

/** Report names a reader takes from Bid Bison: [adProduct, reportTypeId], or 'product' for the per-product groups. */
const READER_REPORTS = {
    dateWise: [['SPONSORED_PRODUCTS', 'spCampaigns']],
    keywords: [['SPONSORED_PRODUCTS', 'spKeywords']],
    searchTerms: [['SPONSORED_PRODUCTS', 'spSearchTerm']],
    product: ['product'],
    ppc: Object.entries(CAMPAIGN_REPORTS),
};

/** Whether SellerQI's own PPC metrics show Sponsored TV activity since `since` (then Bid Bison must have ST days too). */
async function stActive(userId, country, region, since) {
    const PPCMetrics = require('../../models/amazon-ads/PPCMetricsModel.js');
    const hit = await PPCMetrics.exists({
        userId, country, region, metricDate: { $type: 'string', $gte: since },
        $or: [{ 'campaignTypeBreakdown.sponsoredTelevision.spend': { $gt: 0 } }, { 'campaignTypeBreakdown.sponsoredTelevision.impressions': { $gt: 0 } }],
    });
    return !!hit;
}

/** The days of [from, to] Bid Bison measured (done + no data) for one report. Throws when it cannot answer; null when not set up. */
async function measuredDaysOf(d, userId, country, region, report, from, to) {
    if (report === 'product') {
        const answer = await readProductGroups(d, userId, country, region, daysBetween(from, to), { groupBy: [] });
        return answer ? answer.measured : null;
    }
    const base = d.internalUrl();
    if (!base) return null;
    const [sfUserId, profileId] = await Promise.all([d.sfIdOf(userId), d.profileIdOf(userId, country, region)]);
    if (!sfUserId || !profileId) return null;
    const out = [];
    for (const [start, end] of windowsOf(from, to)) {
        const part = await readReport(d, base, { sfUserId, profileId, adProduct: report[0], reportTypeId: report[1], from: start, to: end }, 1);
        out.push(...part.days.done, ...part.days.noData);
    }
    return out;
}

/** The days of [from, to] Bid Bison measured for EVERY one of `reports`, sorted. Throws / null as measuredDaysOf. */
async function readCoveredDays(d, userId, country, region, reports, from, to) {
    let covered = null;
    for (const report of reports) {
        const days = await measuredDaysOf(d, userId, country, region, report, from, to);
        if (!days) return null;
        const set = new Set(days);
        covered = covered ? covered.filter((day) => set.has(day)) : [...set];
    }
    return (covered || []).sort();
}

const reportsKey = (reports) => reports.map((r) => (Array.isArray(r) ? r.join('/') : r)).join(',');

/**
 * The newest settled day of the last NEWEST_LOOK_DAYS days that Bid Bison measured for every one of `reports` (READER_REPORTS
 * entries), or null (switch off, not linked, nothing measured, or Bid Bison cannot answer and has no good copy).
 */
async function newestDay(userId, country, region, reports, deps = {}) {
    if (!enabled() || !userId || !country || !region || !reports?.length) return null;
    const d = { ...defaults, ...deps };
    const to = d.settledDay(country);
    if (!to) return null;
    const from = addDays(to, -(NEWEST_LOOK_DAYS - 1));
    const userIdStr = String(userId);
    const scope = `${userIdStr}:${country}:${region}:${reportsKey(reports)}:${from}:${to}`;
    const days = await cachedAnswer(d, 'days', scope, () => readCoveredDays(d, userIdStr, country, region, reports, from, to), `measured days ${country}/${region} ${from}..${to}`, { account: accountOf(userIdStr, country, region) });
    return days && days.length ? days[days.length - 1] : null;
}

/**
 * Whether Bid Bison measured every day of [from, to] for every report SellerQI's scheduled Ads reports save: the campaign reports
 * (Sponsored TV only when SellerQI's own data shows TV activity in the last 30 days), SP keywords and the per-product reports.
 * No good copy is used: when Bid Bison cannot answer, SellerQI fetches its own. False when the switch is off.
 */
async function coversAdsWindow(userId, country, region, from, to, deps = {}) {
    const days = await coveredAdsDays(userId, country, region, from, to, deps);
    if (!days) return false;
    const have = new Set(days);
    return daysBetween(from, to).every((day) => have.has(day));
}

/** The days of [from, to] coversAdsWindow counts as held by Bid Bison, sorted; null when off or Bid Bison cannot answer. */
async function coveredAdsDays(userId, country, region, from, to, deps = {}) {
    if (!enabled() || !userId || !country || !region || !from || !to || from > to) return null;
    const d = { ...defaults, ...deps };
    const userIdStr = String(userId);
    const tv = await d.stActive(userIdStr, country, region, addDays(to, -29)).catch(() => true);
    const campaignReports = READER_REPORTS.ppc.filter(([type]) => tv || type !== 'SPONSORED_TELEVISION');
    return coveredDaysFor(d, userIdStr, country, region, [...campaignReports, ...READER_REPORTS.keywords, ...READER_REPORTS.product], from, to);
}

/** The days of [from, to] Bid Bison measured for every one of `reports`, never from a last-good copy (a failure = null). */
function coveredDaysFor(d, userIdStr, country, region, reports, from, to) {
    const scope = `${userIdStr}:${country}:${region}:${reportsKey(reports)}:${from}:${to}`;
    return cachedAnswer(d, 'cover', scope, () => readCoveredDays(d, userIdStr, country, region, reports, from, to), `Ads coverage ${country}/${region} ${from}..${to}`, { lastGood: false, account: accountOf(userIdStr, country, region) });
}

/** Whether Bid Bison measured every day of [from, to] for its SP search-term report (SellerQI then does not fetch its own). */
async function coversSearchTermsWindow(userId, country, region, from, to, deps = {}) {
    if (!enabled() || !userId || !country || !region || !from || !to || from > to) return false;
    const d = { ...defaults, ...deps };
    const days = await coveredDaysFor(d, String(userId), country, region, READER_REPORTS.searchTerms, from, to);
    if (!days) return false;
    const have = new Set(days);
    return daysBetween(from, to).every((day) => have.has(day));
}

/**
 * Owner mode for a daily reader asked for its newest `lookbackDays` days (no lookback: every day SellerQI holds). The window ends on
 * the newer of SellerQI's newest stored day and Bid Bison's newest measured day for `reports`, and starts `lookbackDays - 1` days
 * before it (no lookback: on SellerQI's oldest day). When Bid Bison is not newer it is exactly the reader's own window.
 * `model` / `query`: the reader's collection and its account query; `read(from, to, localDocs)`: the reader's owner merge.
 * Returns the merged daily documents, or null (switch off, no own day, or Bid Bison cannot answer: the reader keeps its own query).
 */
async function latestDailyDocs({ model, query, lookbackDays, reports, userId, country, region, read }, deps = {}) {
    if (!enabled()) return null;
    const dayQuery = { ...query, metricDate: { $exists: true, $type: 'string', $ne: null } };
    const newest = await model.findOne(dayQuery).sort({ metricDate: -1 }).select('metricDate').lean();
    if (!newest?.metricDate) return null;
    const theirs = await newestDay(userId, country, region, reports, deps);
    const to = theirs && theirs > newest.metricDate ? theirs : newest.metricDate;
    let from;
    if (Number.isFinite(lookbackDays) && lookbackDays > 0) {
        from = addDays(to, -(lookbackDays - 1));
    } else {
        const oldest = await model.findOne(dayQuery).sort({ metricDate: 1 }).select('metricDate').lean();
        from = oldest.metricDate;
    }
    const localDocs = await model.find({ ...query, metricDate: { $gte: from, $lte: to } }).sort({ metricDate: 1 }).lean();
    return read(from, to, localDocs);
}

/**
 * Bid Bison's SP targeting rows (keywordId, keywordType, targeting, campaign / ad group ids, clicks, cost, sales7d) of the `days`
 * days ending on the marketplace's settled day, for the weekly targets snapshot: { window: { startDate, endDate }, rows } only when
 * Bid Bison measured every one of those days; null otherwise (switch off, a day missing, or Bid Bison cannot answer), and SellerQI
 * asks Amazon for its own report. Never a cached or older copy.
 */
async function targetingRows(userId, country, region, days, deps = {}) {
    if (!enabled() || !userId || !country || !region) return null;
    const d = { ...defaults, ...deps };
    const endDate = d.settledDay(country);
    if (!endDate) return null;
    const startDate = addDays(endDate, -(days - 1));
    try {
        const answer = await readSpRowsFromBidBison(d, 'spTargeting', String(userId), country, region, startDate, endDate);
        if (!answer) return null;
        const measured = new Set(answer.measured);
        if (!daysBetween(startDate, endDate).every((day) => measured.has(day))) return null;
        return { window: { startDate, endDate }, rows: answer.rows };
    } catch (e) {
        logger.warn(`[OwnerAds] targets ${country}/${region} ${startDate}..${endDate}: Bid Bison could not answer (${e.message}); SellerQI's own report used`);
        return null;
    }
}

const clearMemo = () => memo.clear();

module.exports = { enabled, newestDay, targetingRows, coversAdsWindow,
    coversSearchTermsWindow, forgetAccount, coveredAdsDays, latestDailyDocs, READER_REPORTS, ppcDailyDocs, keywordDailyDocs, searchTermDailyDocs, dateWiseDailyDocs, productGroups, productBatchGroups, batchScope, daysBetween, mergeProductGroups, clearMemo, CAMPAIGN_REPORTS, windowsOf, amazonIds };
