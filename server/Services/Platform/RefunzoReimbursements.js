/**
 * SellerQI's reimbursement numbers from Refunzo's own findings (ESF_REFUNZO_REIMBURSEMENTS=true).
 *
 * SellerQI shows nothing Refunzo does not have: the Reimbursement page, the Dashboard's "Money Amazon Owes You" card, the
 * all-marketplaces tile and QMate read Refunzo's claims (POST <refunzo internal>/data/reimbursements, scope data:read) instead of
 * working them out from SellerQI's own ledger copy. Off (the default), everything stays as before.
 *
 * Categories: shipment shortages, lost, damaged, disposed, missing inventory and underpaid reimbursements (Refunzo's FBA fee category
 * is not shown). "Refunds not returned" has no Refunzo equivalent and is not shown.
 *
 * A claim counts on the day Refunzo found it (its dashboard's rule), and only claims with something to claim count (expected amount
 * above 0, as SellerQI always did). Refunzo answers the money and claim count per day for the last 365 days, so any window inside
 * them adds up exactly, plus the claims themselves (at most MAX_ITEMS per category).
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
const KEY = 'rz:reimb:v1';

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

async function ask(d, sfUserId, marketplaceId, withItems) {
    const base = d.internalUrl();
    if (!base) throw new Error('Refunzo internal URL is not set');
    const response = await d.fetch(`${base}/data/reimbursements`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('refunzo', ['data:read'])}` },
        body: JSON.stringify({ sfUserId, marketplaceId, kinds: KINDS, maxItems: withItems ? MAX_ITEMS : 0 }),
    });
    if (response.status === 404) throw new NotConnected('Refunzo has no account for this person');
    if (!response.ok) throw new Error(`Refunzo answered HTTP ${response.status}`);
    const data = (await response.json().catch(() => ({}))).data;
    if (!data || !data.kinds) throw new Error('Refunzo answered without kinds');
    return data;
}

const inflight = new Map();

/**
 * Refunzo's answer for a seller's marketplace: { status, answer } (answer null when there is nothing to show).
 * `withItems` false = money per day only (the tile, QMate's totals), a smaller and faster answer.
 */
async function read(userId, country, { withItems = true } = {}, deps = {}) {
    const d = { ...defaults, ...deps };
    const marketplaceId = d.marketplaceIdOf(country);
    if (!marketplaceId) return { status: 'unavailable', answer: null };
    const sfUserId = await d.sfIdOf(userId);
    if (!sfUserId) return { status: 'not_connected', answer: null };
    const key = `${KEY}:${String(userId)}:${String(country).toUpperCase()}:${withItems ? 'items' : 'money'}`;
    const cached = await cacheGet(d, `${key}:fresh`);
    if (cached) return { status: statusOf(cached), answer: cached };
    if (inflight.has(key)) return inflight.get(key);
    const run = (async () => {
        try {
            const answer = await ask(d, sfUserId, marketplaceId, withItems);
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

module.exports = { enabled, read, statusOf, windowOf, windowTotals, categoryTotals, CATEGORIES, KINDS, MAX_ITEMS, CACHE_MINUTES };
