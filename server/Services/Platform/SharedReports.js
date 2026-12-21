/**
 * Central fetch, Phase 3: SellerQI asks Amazon for a report once and hands Amazon's own file to BidBison and Refunzo.
 *
 * All three apps use the same Amazon report types (orders = GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL), so
 * each reader saves the file with the importer it already has and its numbers cannot drift from what Amazon sent.
 *
 * - keep(): the file is kept gzipped for KEEP_DAYS in the GridFS bucket `sharedReports`, and every app the person has an
 *   account in (data-only or not) gets the outbox message `data.document` naming it.
 * - The message carries a token signed with eStore Factory's key (audience `shared-report:<app>`, subject = the file id),
 *   so the reader downloads GET <ESF_BASE_URL>/internal/v1/data/documents/<id> with no login of its own.
 * - Which report types are shared: ESF_SHARE_REPORTS (comma-separated: `orders`, `listings`, `fees`). Unset = nothing
 *   is shared. Each type goes only to the apps that read it (READERS_BY_TYPE): orders to both, listings
 *   (GET_MERCHANT_LISTINGS_ALL_DATA) to BidBison, fees (GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA) to Refunzo.
 * - The file is kept byte for byte as Amazon sent it (only gzipped), so a report in another encoding stays readable.
 * - A report with no rows is never shared: a transiently empty report must not make a reader delete its rows.
 */
const zlib = require('zlib');
const { promisify } = require('util');
const mongoose = require('mongoose');
const logger = require('../../utils/Logger.js');
const AppAccounts = require('./AppAccounts.js');
const Outbox = require('./Outbox.js');
const { estorefactory } = require('../../config/estorefactory.js');
const { signingKeys } = require('./signingKeys.js');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const BUCKET = 'sharedReports';
const KEEP_DAYS = 3;
const TOKEN_TTL_SEC = KEEP_DAYS * 24 * 3600;
const READERS = ['bidbison', 'refunzo'];
const READERS_BY_TYPE = { orders: ['bidbison', 'refunzo'], listings: ['bidbison'], fees: ['refunzo'] };
const TYPES = new Set(Object.keys(READERS_BY_TYPE));

const sharedTypes = () => new Set(String(process.env.ESF_SHARE_REPORTS || '')
    .split(',').map((t) => t.trim().toLowerCase()).filter((t) => TYPES.has(t)));

const enabledFor = (type) => sharedTypes().has(type);
const anyEnabled = () => sharedTypes().size > 0;

const isGzip = (b) => Buffer.isBuffer(b) && b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** Amazon's bytes, decompressed when Amazon sent them gzipped. */
async function rawBytes(r) {
    if (Buffer.isBuffer(r.buffer)) return isGzip(r.buffer) ? gunzip(r.buffer) : r.buffer;
    if (r.buffer instanceof ArrayBuffer) return rawBytes({ buffer: Buffer.from(r.buffer) });
    return Buffer.from(String(r.text || ''), 'utf8');
}

/** Lines after the header line that hold something. */
const countRows = (bytes) => {
    let rows = -1;
    for (const line of bytes.toString('latin1').split('\n')) if (line.trim()) rows++;
    return Math.max(rows, 0);
};

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });

const audienceFor = (app) => `shared-report:${app}`;

/** The apps that should receive this person's reports: an account there (data-only included) and an internal API set. */
async function readersOf(userId, type) {
    const out = [];
    for (const app of READERS_BY_TYPE[type] || []) {
        if (!estorefactory().apps[app]?.internalUrl) continue;
        const status = await AppAccounts.status(userId, app).catch(() => 'none');
        if (status === 'ready' || status === 'pending') out.push(app);
    }
    return out;
}

/**
 * Keeps one downloaded report and tells the readers. Never throws: sharing must not break SellerQI's own fetch.
 * @param {{userId:string, type:string, country:string, region:string, marketplaceId:string, from:string, to:string, text?:string, buffer?:Buffer, rows?:number}} r
 *   from/to: the exact times SellerQI asked Amazon for (ISO 8601); a snapshot report gives the time it was asked for twice.
 *   text or buffer: the report (buffer = Amazon's bytes, gzipped or not). rows: counted from the file when not given.
 * @returns {Promise<string|null>} the file id, or null when nothing was shared
 */
async function keep(r) {
    try {
        if (!r || !enabledFor(r.type) || !r.userId || !(r.text || r.buffer)) return null;
        if (r.rows !== undefined && !(r.rows > 0)) return null;
        const readers = await readersOf(r.userId, r.type);
        if (readers.length === 0) return null;
        const bytes = await rawBytes(r);
        const rows = r.rows !== undefined ? r.rows : countRows(bytes);
        if (!(rows > 0)) return null;
        r = { ...r, rows };
        const body = await gzip(bytes);
        const metadata = {
            userId: String(r.userId), type: r.type, country: r.country, region: r.region,
            marketplaceId: r.marketplaceId, from: r.from, to: r.to, rows: r.rows, readers,
        };
        const id = await new Promise((resolve, reject) => {
            const upload = bucket().openUploadStream(`${r.type}_${r.marketplaceId}_${r.from}_${r.to}.tsv.gz`, { metadata });
            upload.on('error', reject);
            upload.on('finish', () => resolve(String(upload.id)));
            upload.end(body);
        });
        for (const app of readers) {
            await Outbox.add({ app, type: 'data.document', userId: r.userId, data: { documentId: id } });
        }
        logger.info(`[SharedReports] ${r.type} ${r.marketplaceId} ${r.from} → ${r.to} (${r.rows} rows) kept as ${id} for ${readers.join(', ')}`);
        return id;
    } catch (error) {
        logger.error(`[SharedReports] could not share ${r?.type} for ${r?.userId}: ${error.message}`);
        return null;
    }
}

/** The file's details, or null when it is gone. */
async function find(id) {
    let objectId;
    try { objectId = new mongoose.Types.ObjectId(String(id)); } catch { return null; }
    const files = await bucket().find({ _id: objectId }).limit(1).toArray();
    return files[0] || null;
}

/** The `data.document` message body for one reader: what the file holds, and how to download it. */
async function messageFor(app, documentId, sfUserId) {
    const file = await find(documentId);
    if (!file) return null;
    const m = file.metadata || {};
    const { token, expiresAt } = signingKeys().sign({ app }, { audience: audienceFor(app), subject: String(file._id), expiresInSec: TOKEN_TTL_SEC });
    return {
        sfUserId, type: m.type, marketplaceId: m.marketplaceId, country: m.country, from: m.from, to: m.to, rows: m.rows,
        documentId: String(file._id), path: `/internal/v1/data/documents/${file._id}`, token, expiresAt: expiresAt.toISOString(),
        gzip: true,
    };
}

/** Checks a reader's download token for this file. -> the app it was issued to, or null. */
function readerFor(token, documentId) {
    for (const app of READERS) {
        try {
            const claims = signingKeys().verify(String(token || ''), audienceFor(app));
            if (claims && String(claims.sub) === String(documentId) && claims.app === app) return app;
        } catch { /* not for this app */ }
    }
    return null;
}

/** Streams the gzipped file. */
function openDownload(documentId) {
    return bucket().openDownloadStream(new mongoose.Types.ObjectId(String(documentId)));
}

/** Deletes files older than KEEP_DAYS. -> how many were deleted. */
async function purgeExpired(now = new Date()) {
    const before = new Date(now.getTime() - KEEP_DAYS * 24 * 3600 * 1000);
    const old = await bucket().find({ uploadDate: { $lt: before } }).project({ _id: 1 }).toArray();
    for (const f of old) await bucket().delete(f._id).catch(() => undefined);
    return old.length;
}

module.exports = { keep, find, messageFor, readerFor, openDownload, purgeExpired, enabledFor, anyEnabled, countRows, KEEP_DAYS, audienceFor, READERS_BY_TYPE, readersOf };
