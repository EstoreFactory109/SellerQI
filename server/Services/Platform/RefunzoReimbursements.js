/**
 * SellerQI's reimbursement numbers from Refunzo's own findings (ESF_REFUNZO_REIMBURSEMENTS=true).
 *
 * SellerQI shows nothing Refunzo does not have: the Reimbursement page, the Dashboard's "Money Amazon Owes You" card, the
 * all-marketplaces tile and QMate read Refunzo's claims (POST <refunzo internal>/data/reimbursements, scope data:read) instead of
 * working them out from SellerQI's own ledger copy. Off (the default), everything stays as before.
 *
 * SellerQI is a summary that leads to Refunzo: the money per category and the few biggest claims (topClaims); the claims
 * themselves are seen and filed in Refunzo.
 *
 * Categories: shipment shortages, lost, damaged, disposed, missing inventory and underpaid reimbursements (Refunzo's FBA fee category
 * is not shown). "Refunds not returned" has no Refunzo equivalent and is not shown.
 *
 * A claim counts on the day it happened (Refunzo's claimDates.ts; lost inventory and shipments without a date are running balances,
 * counted in every window), and only claims with something to claim count (expected amount above 0, as SellerQI always did).
 * Refunzo answers the money and claim count per day for the last 365 days plus the open balances, so any window inside them adds
 * up exactly.
 *
 * Status per marketplace: 'ok'; 'loading' (Refunzo's first fetch is not in yet); 'reconnect' (Amazon refuses the connection);
 * 'not_connected' (Refunzo has no connection for this marketplace); 'unavailable' (Refunzo cannot be reached and no recent copy).
 * Answers are cached in Redis for CACHE_MINUTES; the last good one is kept LAST_GOOD_HOURS and used when Refunzo cannot answer.
 */
const zlib = require('zlib');
const logger = require('../../utils/Logger.js');

const CACHE_MINUTES = 15;
const LAST_GOOD_HOURS = 48;
const ASK_TIMEOUT_MS = 45_000;
const MAX_ITEMS = 5000;
const KEY = 'rz:reimb:v2'; // v2: answers carry `open` (claims with no day)

/** SellerQI's categories, in page order, with Refunzo's kind for each. */
const CATEGORIES = [
    { key: 'shipment', kind: 'shipments', label: 'Shipment Discrepancy', block: 'backendShipmentItems' },
    { key: 'lost', kind: 'lost', label: 'Lost Inventory', block: 'backendLostInventory' },
    { key: 'damaged', kind: 'damaged', label: 'Damaged Inventory', block: 'backendDamagedInventory' },
    { key: 'disposed', kind: 'disposed', label: 'Disposed Inventory', block: 'backendDisposedInventory' },
    { key: 'missing', kind: 'missing', label: 'Missing Inventory', block: 'backendMissingInventory' },
    { key: 'underpaid', kind: 'underpaid', label: 'Underpaid Reimbursements', block: 'backendUnderpaid' },
];
const KINDS = CATEGORIES.map((c) => c.kind);

const enabled = () => String(process.env.ESF_REFUNZO_REIMBURSEMENTS || '').trim().toLowerCase() === 'true';
/** Reimbursement TASKS from Refunzo's findings (release 2). Its own switch, so the page switch can stay on without it. */
const tasksEnabled = () => String(process.env.ESF_REFUNZO_TASKS || '').trim().toLowerCase() === 'true';

const defaults = {
    internalUrl: () => require('../../config/estorefactory.js').estorefactory().apps?.refunzo?.internalUrl || '',
    mintToken: (app, scopes) => require('./ServiceTokens.js').serviceTokens().mintAppToken(app, scopes),
    // read only: a user without an eStore Factory id has no Refunzo account (people.sfIdOf would create the id)
    sfIdOf: async (userId) => (await require('../../models/user-auth/userModel.js').findById(userId).select('sfUserId').lean())?.sfUserId || null,
    marketplaceIdOf: (country) => require('../../controllers/config/config.js').marketplaceConfig?.[String(country || '').toUpperCase()] || null,
    fetch: require('./ownerCallLimit.js').limitedFetch(ASK_TIMEOUT_MS),
    redis: () => { try { return require('../../config/redisConn.js').getRedisClient(); } catch (_) { return null; } },
    now: () => new Date(),
};

const pack = (value) => zlib.gzipSync(Buffer.from(JSON.stringify(value))).toString('base64');
const unpack = (text) => JSON.parse(zlib.gunzipSync(Buffer.from(text, 'base64')).toString('utf8'));

async function cacheGet(d, key) {
    const r = d.redis();
    if (!r) return null;
    try { const v = await r.get(key); return v ? unpack(v) : null; } catch (e) { logger.warn(`[RefunzoReimbursements] cache read failed: ${e.message}`); return null; }
}
async function cacheSet(d, key, value, seconds) {
    const r = d.redis();
    if (!r) return;
    try { await r.set(key, pack(value), { EX: seconds }); } catch (e) { logger.warn(`[RefunzoReimbursements] cache write failed: ${e.message}`); }
}

/** Pure: the status SellerQI shows for an answer. */
function statusOf(answer) {
    if (!answer) return 'unavailable';
    if (answer.amazon === 'none') return 'not_connected';
    if (answer.amazon === 'reconnect') return 'reconnect';
    if (answer.state !== 'ready') return 'loading';
    return 'ok';
}

class NotConnected extends Error {}

async function ask(d, sfUserId, marketplaceId, extra) {
    const base = d.internalUrl();
    if (!base) throw new Error('Refunzo internal URL is not set');
    const response = await d.fetch(`${base}/data/reimbursements`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('refunzo', ['data:read'])}` },
        body: JSON.stringify({ sfUserId, marketplaceId, kinds: KINDS, ...extra }),
    });
    if (response.status === 404) throw new NotConnected('Refunzo has no account for this person');
    if (!response.ok) throw new Error(`Refunzo answered HTTP ${response.status}`);
    const data = (await response.json().catch(() => ({}))).data;
    if (!data || !data.kinds) throw new Error('Refunzo answered without kinds');
    return data;
}

const inflight = new Map();

/**
 * One cached question to Refunzo: { status, answer } (answer null when there is nothing to show). `extra` = the window and how many
 * claims to list; `tag` names it in the cache.
 */
async function cachedAsk(userId, country, extra, tag, d) {
    const marketplaceId = d.marketplaceIdOf(country);
    if (!marketplaceId) return { status: 'unavailable', answer: null };
    const sfUserId = await d.sfIdOf(userId);
    if (!sfUserId) return { status: 'not_connected', answer: null };
    const key = `${KEY}:${String(userId)}:${String(country).toUpperCase()}:${tag}`;
    const cached = await cacheGet(d, `${key}:fresh`);
    if (cached) return { status: statusOf(cached), answer: cached };
    if (inflight.has(key)) return inflight.get(key);
    const run = (async () => {
        try {
            const answer = await ask(d, sfUserId, marketplaceId, extra);
            await cacheSet(d, `${key}:fresh`, answer, CACHE_MINUTES * 60);
            await cacheSet(d, `${key}:good`, answer, LAST_GOOD_HOURS * 3600);
            return { status: statusOf(answer), answer };
        } catch (e) {
            if (e instanceof NotConnected) return { status: 'not_connected', answer: null };
            logger.warn(`[RefunzoReimbursements] ${userId} ${country}: ${e.message}`);
            const good = await cacheGet(d, `${key}:good`);
            return good ? { status: statusOf(good), answer: good } : { status: 'unavailable', answer: null };
        } finally {
            inflight.delete(key);
        }
    })();
    inflight.set(key, run);
    return run;
}

/**
 * Refunzo's money for a seller's marketplace: per day for the last 365 days, plus the open balances.
 * `withItems` true = also the claims themselves (at most MAX_ITEMS per kind), for the Reimbursement page's tables;
 * false (default) = money only (dashboard card, QMate), a smaller and faster answer.
 */
async function read(userId, country, { withItems = false } = {}, deps = {}) {
    const d = { ...defaults, ...deps };
    return withItems
        ? cachedAsk(userId, country, { maxItems: MAX_ITEMS }, 'items', d)
        : cachedAsk(userId, country, { maxItems: 0 }, 'money', d);
}

const units = (n) => `${Number(n || 0).toLocaleString('en-US')} unit${Number(n) === 1 ? '' : 's'}`;
/** Pure: one claim as SellerQI shows it in "Biggest claims found". */
function claimOf(category, item) {
    const id = (v) => (v ? String(v).trim() : '');
    const product = id(item.asin) || id(item.sku) || id(item.fnsku);
    const pick = {
        shipment: () => ({ title: `Shipment ${id(item.shipmentId) || id(item.shipmentName)}`.trim(), detail: `${units(item.discrepancyUnits)} short` }),
        lost: () => ({ title: `Lost: ${product}`, detail: `${units(item.discrepancyUnits)} lost and not reimbursed` }),
        damaged: () => ({ title: `Damaged: ${product}`, detail: `${units(item.damagedUnits ?? item.units)} damaged in Amazon's care` }),
        disposed: () => ({ title: `Disposed: ${product}`, detail: `${units(item.disposedUnits ?? item.units)} disposed of by Amazon` }),
        missing: () => ({ title: `Missing: ${product}`, detail: `${units(item.missingUnits ?? item.units)} missing` }),
        underpaid: () => ({ title: `Underpaid: ${product}`, detail: `${units(item.reimbursedUnits)} reimbursed below their value` }),
    }[category.key]();
    return { kind: category.key, label: category.label, ...pick, amount: Math.round((Number(item.expectedAmount) || 0) * 100) / 100, date: item.date || null };
}

/** Pure: the `n` biggest claims across every category of an answer, biggest first. */
function biggestClaims(answer, n) {
    const all = [];
    for (const c of CATEGORIES) for (const item of answer?.kinds?.[c.kind]?.items || []) if ((Number(item.expectedAmount) || 0) > 0) all.push(claimOf(c, item));
    return all.sort((a, b) => b.amount - a.amount).slice(0, n);
}

/**
 * The `n` biggest claims Refunzo found for [startDate, endDate] (claims that happened inside it, and open balances), biggest first:
 * { status, claims }. Refunzo lists each kind's claims highest value first, so asking `n` per kind is enough.
 */
async function topClaims(userId, country, { startDate, endDate }, n = 3, deps = {}) {
    const d = { ...defaults, ...deps };
    const extra = { from: startDate, to: endDate, itemsFrom: startDate, maxItems: n };
    const { status, answer } = await cachedAsk(userId, country, extra, `top:${startDate}:${endDate}:${n}`, d);
    return { status, claims: answer ? biggestClaims(answer, n) : [] };
}

/** Whether the seller uses Refunzo themselves (not only a background account that fetches for eStore Factory). */
async function usesRefunzo(userId, deps = {}) {
    const AppAccount = deps.AppAccount || require('../../models/platform/AppAccountModel.js');
    return Boolean(await AppAccount.exists({ userId, app: 'refunzo', dataOnly: { $ne: true }, status: { $ne: 'failed' } }));
}

const DAY_MS = 86_400_000;
const ymd = (d) => new Date(d).toISOString().slice(0, 10);

/** Pure: the window SellerQI counts (a range as is, else the last 30 days up to `now`), as YYYY-MM-DD. */
function windowOf(range, now = new Date()) {
    if (range?.startDate && range?.endDate) return { startDate: String(range.startDate).slice(0, 10), endDate: String(range.endDate).slice(0, 10) };
    return { startDate: ymd(now.getTime() - 30 * DAY_MS), endDate: ymd(now) };
}

/**
 * Pure: a kind's claims money and count for [startDate, endDate]: the claims that happened on a day inside it, plus the open balances
 * (claims with no day: lost, fees, a shipment whose name has no date), which count in every window. Days and open are [total, count, claimTotal].
 */
function windowTotals(kindAnswer, startDate, endDate) {
    const open = Array.isArray(kindAnswer?.open) ? kindAnswer.open : [0, 0, 0];
    let amount = Number(open[2]) || 0;
    let count = Number(open[1]) || 0;
    for (const day of Object.keys(kindAnswer?.days || {}).sort()) {
        if (day < startDate || day > endDate) continue;
        const [, n, p] = kindAnswer.days[day];
        amount += Number(p) || 0;
        count += Number(n) || 0;
    }
    return { amount, count };
}

/** Pure: every category's money and count over a window, and the total. */
function categoryTotals(answer, window) {
    const parts = {};
    let total = 0;
    let count = 0;
    for (const c of CATEGORIES) {
        const t = windowTotals(answer?.kinds?.[c.kind], window.startDate, window.endDate);
        parts[c.key] = t.amount;
        parts[`${c.key}Count`] = t.count;
        total += t.amount;
        count += t.count;
    }
    return { ...parts, total, count };
}

// Reimbursement tasks look at the last 12 months of Refunzo's findings (the "In the last 12 months" line of the page)
// and name each kind's biggest claims.
const TASK_WINDOW_DAYS = 365;
const TASK_TOP = 3;
const money2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Pure: one entry per kind with something to claim over the window, in page order:
 * { key, label, amount, count, top: claimOf(...)[] } (top = the kind's `n` biggest claims, biggest first).
 */
function kindsForTasks(answer, window, n = TASK_TOP) {
    const out = [];
    for (const c of CATEGORIES) {
        const k = answer?.kinds?.[c.kind];
        const t = windowTotals(k, window.startDate, window.endDate);
        if (!(t.amount > 0)) continue;
        const top = (k?.items || [])
            .filter((item) => (Number(item.expectedAmount) || 0) > 0)
            .map((item) => claimOf(c, item))
            .sort((a, b) => b.amount - a.amount)
            .slice(0, n);
        out.push({ key: c.key, label: c.label, amount: money2(t.amount), count: t.count, top });
    }
    return out;
}

/**
 * What SellerQI's reimbursement tasks need from Refunzo for one marketplace: { status, window, kinds } (kindsForTasks).
 * status is statusOf's ('ok', 'not_connected', 'reconnect', 'loading', 'unavailable').
 */
async function forTasks(userId, country, deps = {}) {
    const d = { ...defaults, ...deps };
    const now = d.now();
    const window = { startDate: ymd(now.getTime() - TASK_WINDOW_DAYS * DAY_MS), endDate: ymd(now) };
    const extra = { from: window.startDate, to: window.endDate, itemsFrom: window.startDate, maxItems: TASK_TOP };
    const { status, answer } = await cachedAsk(userId, country, extra, `tasks:${window.endDate}`, d);
    return { status, window, kinds: answer && status === 'ok' ? kindsForTasks(answer, window, TASK_TOP) : [] };
}

module.exports = {
    enabled, tasksEnabled, read, topClaims, forTasks, kindsForTasks, usesRefunzo, statusOf, windowOf, windowTotals, categoryTotals,
    biggestClaims, claimOf, CATEGORIES, KINDS, MAX_ITEMS, CACHE_MINUTES, TASK_WINDOW_DAYS,
};
