/**
 * Central fetch, step 3 (direct read): Refunzo owns the ledger summary, ledger detail and reimbursement reports.
 *
 * With ESF_SHARED_REFUNDS=owner, SellerQI does not ask Amazon for these reports and does not store them when Refunzo has a fresh
 * copy: its readers (getLedgerSummaryViewData, getFBAReimbursementsData, getLedgerDetailViewData, the ledger-detail reason reader,
 * KPI lost / damaged events) read the lines Refunzo kept (POST <refunzo internal>/data/report-rows, scope data:read).
 *
 * Same numbers as today: the lines are exactly the report's lines; they are parsed with SellerQI's own parser (the fetchers'
 * rowsFromBuffer), cut to SellerQI's own window (AppReports.keepWindow), built into the same items its save builds, and cast by the
 * same mongoose models; the readers then shape them as they shape stored items.
 *
 * Fast: the parsed rows are cached in Redis per Refunzo set (a set changes once a day), gzip, for CACHE_HOURS; which set is current
 * is asked again at most every POINTER_MINUTES; calls made together share one read.
 *
 * Never zero: when Refunzo cannot answer, the last good copy is used (kept LAST_GOOD_DAYS); without one the reader falls back to
 * SellerQI's own stored data, exactly as before. SellerQI's own stored batch is used too when it is newer than Refunzo's set.
 */
const crypto = require('crypto');
const zlib = require('zlib');
const mongoose = require('mongoose');
const logger = require('../../utils/Logger.js');

const POINTER_MINUTES = 10;
const CACHE_HOURS = 26;
const LAST_GOOD_DAYS = 8;
const FRESH_HOURS = 36;
const PAGE_LINES = 20_000;
const MAX_ROWS = 300_000;
const ASK_TIMEOUT_MS = 30_000;
const MEMO_MS = 60_000;
const KEY = 'owner:rf:v1';

const TYPES = {
    ledger_summary: {
        parse: () => require('../Sp_API/GET_LEDGER_SUMMARY_VIEW_DATA.js').rowsFromBuffer,
        build: () => require('../Finance/LedgerSummaryViewService.js').buildLedgerSummaryItems,
        model: () => require('../../models/finance/LedgerSummaryViewItemModel.js'),
    },
    ledger_detail: {
        parse: () => require('../Sp_API/GET_LEDGER_DETAIL_VIEW_DATA.js').rowsFromBuffer,
        build: () => require('../Finance/LedgerDetailViewService.js').buildLedgerDetailItems,
        model: () => require('../../models/finance/LedgerDetailViewItemModel.js'),
    },
    reimbursements: {
        parse: () => require('../Sp_API/GET_FBA_REIMBURSEMENTS_DATA.js').rowsFromBuffer,
        build: () => require('../Finance/FBAReimbursementsService.js').buildReimbursementItems,
        model: () => require('../../models/finance/FBAReimbursementsItemModel.js'),
    },
};

const enabled = () => String(process.env.ESF_SHARED_REFUNDS || '').trim().toLowerCase() === 'owner';

const defaults = {
    internalUrl: () => require('../../config/estorefactory.js').estorefactory().apps?.refunzo?.internalUrl || '',
    mintToken: (app, scopes) => require('./ServiceTokens.js').serviceTokens().mintAppToken(app, scopes),
    sfIdOf: (userId) => require('../Billing/people.js').sfIdOf(userId),
    fetch: require('./ownerCallLimit.js').limitedFetch(ASK_TIMEOUT_MS),
    redis: () => { try { return require('../../config/redisConn.js').getRedisClient(); } catch (_) { return null; } },
    windowRows: (rows) => require('./AppReports.js').keepWindow(rows),
    windowDay: () => require('./AppReports.js').windowStartDay(),
    now: () => new Date(),
    localNewest: (type, userObjectId, country, region) => localNewest(type, userObjectId, country, region),
};

const memo = new Map();

const toId = (userId) => (typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId);
const scopeKey = (type, userId, country, region) => `${type}:${String(userId)}:${country}:${region}`;
/** A stable batchId for a Refunzo set: readers that show a batch id see the same one for the same report. */
const batchIdOf = (setId) => new mongoose.Types.ObjectId(crypto.createHash('sha1').update(`refunzo:${setId}`).digest('hex').slice(0, 24));
const pack = (value) => zlib.gzipSync(Buffer.from(JSON.stringify(value))).toString('base64');
const unpack = (text) => JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64')).toString('utf8'));

async function cacheGet(d, key) {
    const r = d.redis();
    if (!r) return null;
    try { const v = await r.get(key); return v ? unpack(v) : null; } catch (e) { logger.warn(`[OwnerRefunds] cache read failed: ${e.message}`); return null; }
}
async function cacheSet(d, key, value, seconds) {
    const r = d.redis();
    if (!r) return;
    try { await r.set(key, pack(value), { EX: seconds }); } catch (e) { logger.warn(`[OwnerRefunds] cache write failed: ${e.message}`); }
}

/** One page from Refunzo. Throws on a transport error or a non-2xx other than 409 (answered as { replaced: true }). */
async function askPage(d, base, body) {
    const response = await d.fetch(`${base}/data/report-rows`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('refunzo', ['data:read'])}` },
        body: JSON.stringify(body),
    });
    if (response.status === 409) return { replaced: true };
    if (!response.ok) throw new Error(`Refunzo answered HTTP ${response.status}`);
    const data = (await response.json().catch(() => ({}))).data;
    if (!data || !Array.isArray(data.lines)) throw new Error('Refunzo answered without lines');
    return data;
}

/** The current set's head (first page), or null when Refunzo keeps none for this account. */
async function currentSet(d, base, sfUserId, type, region) {
    const page = await askPage(d, base, { sfUserId, type, region, limit: 1 });
    return page.set || null;
}

/** Every line of a set, in file order; null when it was replaced while being read (twice). */
async function readSet(d, base, sfUserId, type, region) {
    for (let attempt = 0; attempt < 2; attempt++) {
        let first = await askPage(d, base, { sfUserId, type, region, limit: PAGE_LINES });
        if (!first.set) return { set: null, lines: [] };
        if (first.set.rowCount > MAX_ROWS) return { set: first.set, lines: null };
        const lines = [...first.lines];
        let next = first.next;
        let replaced = false;
        while (next) {
            const page = await askPage(d, base, { sfUserId, type, region, setId: first.set.id, after: next, limit: PAGE_LINES });
            if (page.replaced) { replaced = true; break; }
            lines.push(...page.lines);
            next = page.next;
        }
        if (!replaced) return { set: first.set, lines };
    }
    return null;
}

/** Parsed, windowed rows of a set (what SellerQI's fetch would have saved). */
async function rowsOfSet(type, set, lines, d) {
    const text = [set.header || '', ...lines].join('\n');
    const rows = await TYPES[type].parse()(Buffer.from(text, 'utf8'));
    return d.windowRows(rows);
}

/** Items shaped and cast exactly as the stored ones (built by the save's builder, cast by the model, never saved). */
function itemsOf(type, userObjectId, country, region, setId, rows) {
    const Model = TYPES[type].model();
    const built = TYPES[type].build()(userObjectId, country, region, batchIdOf(setId), rows);
    return built.map((doc) => new Model(doc).toObject());
}

/** SellerQI's own newest stored batch time, or null. */
async function localNewest(type, userObjectId, country, region) {
    const Model = TYPES[type].model();
    const doc = await Model.findOne({ User: userObjectId, country, region }).sort({ createdAt: -1 }).select('createdAt').lean().catch(() => null);
    return doc?.createdAt ? new Date(doc.createdAt) : null;
}

async function load(type, userId, country, region, d) {
    const base = d.internalUrl();
    if (!base) return null;
    const sfUserId = await d.sfIdOf(userId);
    if (!sfUserId) return null;
    const scope = scopeKey(type, userId, country, region);
    const day = d.windowDay();

    let set;
    let rows = null;
    try {
        set = await cacheGet(d, `${KEY}:ptr:${scope}`);
        if (!set) {
            set = await currentSet(d, base, sfUserId, type, region);
            if (set) await cacheSet(d, `${KEY}:ptr:${scope}`, set, POINTER_MINUTES * 60);
        }
        if (!set) return null; // Refunzo keeps nothing for this account: SellerQI's own data
        if (set.rowCount > MAX_ROWS) return null;
        rows = await cacheGet(d, `${KEY}:rows:${set.id}:${day}`);
        if (!rows) {
            const read = await readSet(d, base, sfUserId, type, region);
            if (!read || !read.set || !read.lines) return null;
            set = read.set;
            rows = await rowsOfSet(type, set, read.lines, d);
            await cacheSet(d, `${KEY}:rows:${set.id}:${day}`, rows, CACHE_HOURS * 3600);
            await cacheSet(d, `${KEY}:last:${scope}`, { set, day, rows }, LAST_GOOD_DAYS * 86400);
        }
    } catch (e) {
        const last = await cacheGet(d, `${KEY}:last:${scope}`);
        if (!last) {
            logger.warn(`[OwnerRefunds] ${type} ${country}/${region}: Refunzo could not answer (${e.message}); SellerQI's own data used`);
            return null;
        }
        logger.warn(`[OwnerRefunds] ${type} ${country}/${region}: Refunzo could not answer (${e.message}); last good copy used`);
        set = last.set;
        rows = last.day === day ? last.rows : d.windowRows(last.rows);
    }

    const userObjectId = toId(userId);
    const createdAt = set.finishedAt ? new Date(set.finishedAt) : null;
    const local = await d.localNewest(type, userObjectId, country, region);
    if (local && (!createdAt || local > createdAt)) return null; // SellerQI fetched a newer copy itself
    // A report with no rows (in SellerQI's window) keeps the previous data, as SellerQI's own save does: its stored batch is used.
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return { items: itemsOf(type, userObjectId, country, region, set.id, rows), createdAt, batchId: batchIdOf(set.id), setId: set.id };
}

/**
 * The newest items of this account from Refunzo, as `Model.findLatestByUserCountryRegion` answers them ({ items, createdAt,
 * batchId }), or null: then the reader uses SellerQI's own stored data, as before.
 */
async function latestItems(userId, country, region, type, deps = {}) {
    if (!enabled() || !TYPES[type] || !userId || !country || !region) return null;
    const d = { ...defaults, ...deps };
    const key = scopeKey(type, userId, country, region);
    const hit = memo.get(key);
    const now = Date.now();
    if (hit && hit.expires > now) return hit.promise;
    const promise = load(type, userId, country, region, d).catch((e) => {
        logger.warn(`[OwnerRefunds] ${type} ${country}/${region}: ${e.message}; SellerQI's own data used`);
        return null;
    });
    memo.set(key, { promise, expires: now + MEMO_MS });
    if (memo.size > 1000) for (const [k, v] of memo) if (v.expires <= now) memo.delete(k);
    return promise;
}

/**
 * Whether SellerQI can skip its own Amazon fetch: owner mode, and Refunzo has a set of this account finished in the last
 * FRESH_HOURS that the readers can use. Any doubt = false (SellerQI fetches, as before).
 */
async function ownerHasFresh(userId, country, region, type, deps = {}) {
    if (!enabled() || !TYPES[type]) return false;
    const d = { ...defaults, ...deps };
    try {
        const base = d.internalUrl();
        if (!base) return false;
        const sfUserId = await d.sfIdOf(userId);
        if (!sfUserId) return false;
        const set = await currentSet(d, base, sfUserId, type, region);
        if (!set || !set.finishedAt || set.rowCount > MAX_ROWS) return false;
        return d.now().getTime() - new Date(set.finishedAt).getTime() <= FRESH_HOURS * 3_600_000;
    } catch (e) {
        logger.warn(`[OwnerRefunds] ${type} ${country}/${region}: could not ask Refunzo (${e.message}); SellerQI fetches itself`);
        return false;
    }
}

function clearMemo() { memo.clear(); }

module.exports = { latestItems, ownerHasFresh, enabled, clearMemo, batchIdOf, MAX_ROWS, FRESH_HOURS };
