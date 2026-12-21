/**
 * Central fetch, Phase 3 step 3: Refunzo owns the ledger and reimbursement reports.
 *
 * Refunzo tells SellerQI about each of these reports it finished for a seller (POST /internal/v1/data/reports): the Amazon
 * reportDocumentId, not the file. All three apps use the same Amazon app, so SellerQI can download that document itself with
 * its own token for the seller (a ledger detail file can be hundreds of MB; nothing is copied between servers). A token made
 * with another Amazon app is refused by Amazon: then SellerQI marks the report failed and asks Amazon itself, as before.
 *
 * ESF_SHARED_REFUNDS: own (default, as before) | compare (SellerQI still asks Amazon; the shared document is read too and
 * compared row by row, the result kept in the record's note) | shared (a document received in the last FRESH_HOURS is used
 * and Amazon is not asked).
 */
const SharedAppReport = require('../../models/platform/SharedAppReportModel.js');
const User = require('../../models/user-auth/userModel.js');
const { marketplaceConfig } = require('../../controllers/config/config.js');
const logger = require('../../utils/Logger.js');

const TYPES = {
    ledger_summary: 'GET_LEDGER_SUMMARY_VIEW_DATA',
    ledger_detail: 'GET_LEDGER_DETAIL_VIEW_DATA',
    reimbursements: 'GET_FBA_REIMBURSEMENTS_DATA',
};
const REGIONS = new Set(['NA', 'EU', 'FE']);
const KEEP_MS = 3 * 86_400_000;
const FRESH_HOURS = 36;
const MAX_COMPARE_ROWS = 200_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Months of ledger and reimbursements SellerQI asks Amazon for itself: 9 as before; ESF_REFUNDS_WINDOW_MONTHS up to 12 (Refunzo's). */
const windowMonths = () => {
    const n = Number.parseInt(process.env.ESF_REFUNDS_WINDOW_MONTHS || '', 10);
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 12) : 9;
};

const mode = () => {
    const v = String(process.env.ESF_SHARED_REFUNDS || 'own').trim().toLowerCase();
    return v === 'compare' || v === 'shared' ? v : 'own';
};

const countryOf = (marketplaceId) => Object.keys(marketplaceConfig).find((c) => marketplaceConfig[c] === marketplaceId) || null;

const bad = (message) => Object.assign(new Error(message), { statusCode: 400, code: 'BAD_REQUEST' });

/** Records a report Refunzo announced. Answers { kept } (false when SellerQI does not use it now). */
async function receive(app, body, now = new Date()) {
    const b = body || {};
    if (typeof b.sfUserId !== 'string' || !UUID.test(b.sfUserId)) throw bad('Unknown person.');
    if (!TYPES[b.type]) throw bad(`Unknown report type ${b.type}.`);
    const region = String(b.region || '').trim().toUpperCase();
    if (!REGIONS.has(region)) throw bad('Unknown region.');
    const country = countryOf(String(b.marketplaceId || ''));
    if (!country) throw bad('Unknown marketplace.');
    for (const k of ['reportId', 'reportDocumentId']) if (typeof b[k] !== 'string' || !b[k].trim() || b[k].length > 200) throw bad(`${k} is required.`);
    const from = new Date(b.from), to = new Date(b.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) throw bad('from and to must be times, from first.');
    if (mode() === 'own') return { kept: false, reason: 'ESF_SHARED_REFUNDS is own' };
    const user = await User.findOne({ sfUserId: b.sfUserId }).select('_id').lean();
    if (!user) throw Object.assign(new Error('Unknown person.'), { statusCode: 404, code: 'NOT_FOUND' });
    await SharedAppReport.updateOne(
        { userId: user._id, type: b.type, reportDocumentId: b.reportDocumentId.trim() },
        { $setOnInsert: {
            app, country, region, marketplaceId: b.marketplaceId, reportId: b.reportId.trim(), from, to,
            status: 'waiting', receivedAt: now, expireAt: new Date(now.getTime() + KEEP_MS),
        } },
        { upsert: true },
    );
    logger.info(`[AppReports] ${app} shared ${b.type} for ${country}/${region} (user ${user._id})`);
    return { kept: true };
}

/** The newest report of that type announced for the seller's marketplace in the last FRESH_HOURS that has not failed. */
async function latest(userId, country, region, type, now = new Date()) {
    return SharedAppReport.findOne({
        userId, country, region, type, status: { $ne: 'failed' },
        receivedAt: { $gte: new Date(now.getTime() - FRESH_HOURS * 3_600_000) },
    }).sort({ receivedAt: -1 }).lean();
}

const mark = (id, status, note) => SharedAppReport.updateOne({ _id: id }, { $set: { status, note: note ? String(note).slice(0, 1000) : null } }).catch(() => {});

/**
 * In shared mode: the document to read instead of asking Amazon, or null (ask Amazon as before).
 * `type` is ledger_summary | ledger_detail | reimbursements.
 */
async function sharedDocument(userId, country, region, type) {
    if (mode() !== 'shared') return null;
    try {
        return await latest(userId, country, region, type);
    } catch (e) {
        logger.warn(`[AppReports] could not read shared ${type}: ${e.message}`);
        return null;
    }
}

/**
 * Runs `read(reportDocumentId)` on the shared document and answers its result, or null when it failed: the record is then
 * marked failed, so this try and the next ask Amazon as before.
 */
async function useShared(doc, read) {
    try {
        const result = await read(doc.reportDocumentId);
        await mark(doc._id, 'used', 'read by SellerQI instead of asking Amazon');
        logger.info(`[AppReports] ${doc.type} ${doc.country}/${doc.region}: used Refunzo's report, Amazon not asked`);
        return result ?? { success: true };
    } catch (e) {
        const status = e?.response?.status || e?.statusCode || '';
        await mark(doc._id, 'failed', `SellerQI could not read it (${status} ${e.message}): Amazon asked instead`);
        logger.warn(`[AppReports] ${doc.type} ${doc.country}/${doc.region}: shared report unreadable (${status} ${e.message}); asking Amazon`);
        return null;
    }
}

// The async report engine stores a report id per step; a shared document is carried as this id instead.
const HANDLE = 'shared|';
const handleOf = (doc) => `${HANDLE}${doc._id}|${doc.reportDocumentId}`;
const isHandle = (reportId) => typeof reportId === 'string' && (reportId.startsWith(HANDLE) || reportId === 'owner|refunzo');
/** The engine's status answer for a shared handle: ready at once, the document named (an owner handle: nothing to read). */
const handleStatus = (reportId) => {
    if (reportId === 'owner|refunzo') return { ready: true, handle: { owner: true } };
    const [, id, reportDocumentId] = reportId.split('|');
    return { ready: true, handle: { reportDocumentId, sharedId: id } };
};
// ESF_SHARED_REFUNDS=owner: Refunzo has a fresh copy that the readers read directly (Platform/OwnerRefunds.js): nothing is asked or saved.
const OWNER_HANDLE = 'owner|refunzo';
const isOwnerHandle = (reportId) => reportId === OWNER_HANDLE;
/** True when SellerQI skips its own fetch of this report: owner mode and Refunzo has a fresh, readable copy. */
async function ownerSkip(userId, country, region, type) {
    // Nothing in SellerQI reads this report any more (ESF_SKIP_UNUSED_REFUND_REPORTS): skipped like a report Refunzo owns.
    if (require('./UnusedRefundReports.js').skips(type, `${country}/${region}`)) return true;
    const skip = await require('./OwnerRefunds.js').ownerHasFresh(userId, country, region, type);
    if (skip) logger.info(`[AppReports] ${type} ${country}/${region}: read from Refunzo, Amazon not asked`);
    return skip;
}

async function useSharedById(id, reportDocumentId, read) {
    const doc = await SharedAppReport.findById(id).lean().catch(() => null);
    return useShared(doc || { _id: id, reportDocumentId, type: '?', country: '?', region: '?' }, read);
}

const rowKey = (row) => JSON.stringify(Object.keys(row).sort().map((k) => [k, String(row[k] ?? '').trim()]));
const dateKeyOf = (rows) => (rows[0] ? Object.keys(rows[0]).find((k) => /date/i.test(k)) : null);
const dayOf = (v) => {
    const s = String(v || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/) || s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (!m) return null;
    return m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[1]}-${m[2]}`;
};

/** The first day SellerQI's own fetch covers (the same start its own report request uses). */
function windowStartDay(now = new Date()) {
    const start = new Date(now);
    start.setMonth(start.getMonth() - windowMonths());
    start.setHours(0, 0, 0, 0);
    return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
}

/**
 * Rows of a shared Refunzo report limited to SellerQI's own window: Refunzo asks 12 months, SellerQI 9 unless widened, and
 * lost-inventory and reimbursement totals add up every stored row, so the older months would change them. Undated rows stay.
 */
function keepWindow(rows, now = new Date()) {
    if (!Array.isArray(rows) || !rows.length) return rows;
    const key = dateKeyOf(rows);
    if (!key) return rows;
    const first = windowStartDay(now);
    const kept = rows.filter((row) => { const day = dayOf(row[key]); return !day || day >= first; });
    if (kept.length !== rows.length) logger.info(`[AppReports] left out ${rows.length - kept.length} rows dated before ${first} (SellerQI's ${windowMonths()}-month window)`);
    return kept;
}

/**
 * Compares SellerQI's own rows with the shared document's rows, whole rows, counted both ways. Only the days both files cover
 * count (Refunzo asks 12 months, SellerQI 9 unless widened): rows dated before the later start are left out of both.
 */
function compareRows(own, shared) {
    const key = dateKeyOf(own) || dateKeyOf(shared);
    const days = (rows) => rows.map((r) => dayOf(r[key])).filter(Boolean).sort();
    let since = null;
    if (key) {
        const a = days(own)[0], b = days(shared)[0];
        since = a && b ? (a > b ? a : b) : null;
    }
    const inWindow = (r) => !since || !key || !dayOf(r[key]) || dayOf(r[key]) >= since;
    const count = (rows) => {
        const m = new Map();
        for (const r of rows) if (inWindow(r)) { const k = rowKey(r); m.set(k, (m.get(k) || 0) + 1); }
        return m;
    };
    const a = count(own), b = count(shared);
    let both = 0, onlyOwn = 0, onlyShared = 0;
    for (const [k, n] of a) { const m = b.get(k) || 0; both += Math.min(n, m); onlyOwn += Math.max(0, n - m); }
    for (const [k, n] of b) onlyShared += Math.max(0, n - (a.get(k) || 0));
    return { since, both, onlyOwn, onlyShared, same: onlyOwn === 0 && onlyShared === 0 };
}

/** compare mode: reads the shared document's rows with `readRows(reportDocumentId)` and records how they match SellerQI's own. */
async function compareWithShared(userId, country, region, type, ownRows, readRows) {
    if (mode() !== 'compare' || !Array.isArray(ownRows)) return null;
    let doc;
    try { doc = await latest(userId, country, region, type); } catch { return null; }
    if (!doc) return null;
    try {
        if (ownRows.length > MAX_COMPARE_ROWS) {
            await mark(doc._id, 'waiting', `compare skipped: ${ownRows.length} rows is too many to compare`);
            return null;
        }
        const shared = await readRows(doc.reportDocumentId);
        if (shared.length > MAX_COMPARE_ROWS) {
            await mark(doc._id, 'waiting', `compare skipped: ${shared.length} shared rows is too many to compare`);
            return null;
        }
        const r = compareRows(ownRows, shared);
        const note = `compare ${r.same ? 'same' : 'DIFFERENT'}${r.since ? ` from ${r.since}` : ''}: ${r.both} rows in both, ${r.onlyShared} only in Refunzo's, ${r.onlyOwn} only in SellerQI's`;
        await mark(doc._id, 'waiting', note);
        logger.info(`[AppReports] ${type} ${country}/${region} ${note}`);
        return r;
    } catch (e) {
        await mark(doc._id, 'waiting', `compare could not read it (${e?.response?.status || ''} ${e.message})`);
        return null;
    }
}

module.exports = {
    keepWindow, windowStartDay, ownerSkip, OWNER_HANDLE, isOwnerHandle,
    TYPES, mode, windowMonths, receive, latest, sharedDocument, useShared, useSharedById, handleOf, isHandle, handleStatus,
    compareRows, compareWithShared, countryOf, FRESH_HOURS,
};
