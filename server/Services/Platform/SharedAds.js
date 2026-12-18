/**
 * Central fetch, Phase 3 step 4: BidBison owns the Ads reports.
 *
 * BidBison already asks Amazon Ads for every campaign report, one day at a time, and re-downloads the last 30 days every
 * night. SellerQI asks BidBison which of those reports it has for a profile and a range of days
 * (POST <bidbison internal>/data/ads-reports, scope data:read). It gets Amazon report ids back, and reads those reports
 * from Amazon with its own Ads token: both apps use the same Ads app, so nothing is copied between the servers.
 *
 * The shared rows are used only when BidBison has a fresh report for EVERY day of SellerQI's window and every row carries
 * every column SellerQI asks for. Otherwise SellerQI asks Amazon itself, as before.
 *
 * ESF_SHARED_ADS: own (default, as before) | compare (SellerQI still asks Amazon; BidBison's reports are read too and
 * compared row by row, the result logged with the tag [SharedAds]) | shared (BidBison's reports are used and Amazon is
 * not asked for a new report).
 */
const logger = require('../../utils/Logger.js');

const MODES = new Set(['own', 'compare', 'shared']);
const mode = () => (MODES.has(String(process.env.ESF_SHARED_ADS || '').trim()) ? String(process.env.ESF_SHARED_ADS).trim() : 'own');

const ASK_TIMEOUT_MS = 10_000;

const defaults = {
    internalUrl: () => require('../../config/estorefactory.js').estorefactory().apps?.bidbison?.internalUrl || '',
    mintToken: (app, scopes) => require('./ServiceTokens.js').serviceTokens().mintAppToken(app, scopes),
    sfIdOf: (userId) => require('../Billing/people.js').sfIdOf(userId),
    fetch: (...a) => fetch(...a),
};

/** BidBison's answer { reports: [{ reportId, startDate, endDate }], noData: [day], missing: [day] }, or null. */
async function askBidBison({ userId, profileId, adProduct, reportTypeId, from, to }, deps = {}) {
    const d = { ...defaults, ...deps };
    const base = d.internalUrl();
    if (!base) return null;
    try {
        const sfUserId = await d.sfIdOf(userId);
        if (!sfUserId) return null;
        const response = await d.fetch(`${base}/data/ads-reports`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${d.mintToken('bidbison', ['data:read'])}` },
            body: JSON.stringify({ sfUserId, profileId: String(profileId), adProduct, reportTypeId, from, to }),
        });
        if (!response.ok) {
            logger.info(`[SharedAds] BidBison has no ${reportTypeId} reports for this account (HTTP ${response.status})`);
            return null;
        }
        const data = (await response.json().catch(() => ({}))).data;
        if (!data || !Array.isArray(data.reports) || !Array.isArray(data.missing)) return null;
        return data;
    } catch (error) {
        logger.warn(`[SharedAds] asking BidBison failed: ${error.message}`);
        return null;
    }
}

const dayOf = (v) => String(v ?? '').slice(0, 10);

/**
 * Rows of SellerQI's report built from BidBison's reports: rows dated inside [from, to], only SellerQI's columns.
 * null when a report cannot be read or a row lacks a column SellerQI asks for (the caller then asks Amazon itself).
 */
function projectRows(reportsRows, columns, from, to) {
    const out = [];
    for (const rows of reportsRows) {
        if (!Array.isArray(rows)) return null;
        for (const row of rows) {
            if (!row || typeof row !== 'object') return null;
            const day = dayOf(row.date);
            if (!day || day < from || day > to) continue;
            const picked = {};
            for (const column of columns) {
                if (!Object.prototype.hasOwnProperty.call(row, column)) return null;
                picked[column] = row[column];
            }
            out.push(picked);
        }
    }
    return out;
}

/**
 * The rows of one campaign report for [from, to] from BidBison's reports, or null.
 * reader: { status(reportId) -> { ready, handle: { location } } | other, download(location) -> rows[] }
 */
async function sharedRows({ userId, profileId, adProduct, reportTypeId, columns, from, to }, reader, deps = {}) {
    const answer = await askBidBison({ userId, profileId, adProduct, reportTypeId, from, to }, deps);
    if (!answer) return null;
    if (answer.missing.length) {
        logger.info(`[SharedAds] ${reportTypeId}: BidBison misses ${answer.missing.length} day(s) of ${from}..${to}, asking Amazon`);
        return null;
    }
    const all = [];
    for (const report of answer.reports) {
        try {
            const status = await reader.status(report.reportId);
            if (!status || !status.ready || !status.handle?.location) {
                logger.info(`[SharedAds] ${reportTypeId}: BidBison's report ${report.reportId} cannot be read now, asking Amazon`);
                return null;
            }
            all.push(await reader.download(status.handle.location));
        } catch (error) {
            logger.info(`[SharedAds] ${reportTypeId}: reading BidBison's report failed (${error.response?.status || error.message}), asking Amazon`);
            return null;
        }
    }
    const rows = projectRows(all, columns, from, to);
    if (!rows) logger.info(`[SharedAds] ${reportTypeId}: BidBison's report lacks a column SellerQI needs, asking Amazon`);
    return rows;
}

const NUMBER_PLACES = 4;
const rowKey = (row, columns) => JSON.stringify(columns.map((c) => {
    const v = row?.[c];
    if (typeof v === 'number') return Number(v.toFixed(NUMBER_PLACES));
    return v ?? null;
}));

/** Rows in both, only in BidBison's, only in SellerQI's (whole rows, numbers to 4 places). */
function compareRows(ownRows, theirRows, columns) {
    const counts = new Map();
    for (const row of ownRows || []) {
        const day = dayOf(row?.date);
        if (!day) continue;
        const k = rowKey(row, columns);
        counts.set(k, (counts.get(k) || 0) + 1);
    }
    let both = 0;
    let onlyTheirs = 0;
    for (const row of theirRows || []) {
        const k = rowKey(row, columns);
        const n = counts.get(k) || 0;
        if (n > 0) { both += 1; counts.set(k, n - 1); } else onlyTheirs += 1;
    }
    let onlyOurs = 0;
    for (const n of counts.values()) onlyOurs += n;
    return { both, onlyTheirs, onlyOurs, same: onlyTheirs === 0 && onlyOurs === 0 };
}

/** compare mode: reads BidBison's reports for the same window and logs how they match SellerQI's own rows. Never throws. */
async function compareWithShared(args, ownRows, reader, deps = {}) {
    if (mode() !== 'compare') return null;
    try {
        const theirs = await sharedRows(args, reader, deps);
        if (!theirs) return null;
        const own = projectRows([ownRows || []], args.columns, args.from, args.to) || [];
        const result = compareRows(own, theirs, args.columns);
        logger.info(`[SharedAds] compare ${result.same ? 'same' : 'DIFFERENT'} ${args.reportTypeId} user ${args.userId} ${args.from}..${args.to}: ` +
            `${result.both} rows in both, ${result.onlyTheirs} only in BidBison's, ${result.onlyOurs} only in SellerQI's`);
        return result;
    } catch (error) {
        logger.warn(`[SharedAds] compare failed: ${error.message}`);
        return null;
    }
}

// ---------------------------------------------------------------- one helper for every daily Ads report

// Rows read from BidBison's reports, kept in this process until the report is processed (at most an hour). A report id that
// starts with SHARED_PREFIX is one of these: status checks answer ready and downloads return the kept rows.
const SHARED_PREFIX = 'shared-ads:';
const CACHE_MS = 3_600_000;
const cache = new Map();
const isShared = (id) => typeof id === 'string' && id.startsWith(SHARED_PREFIX);
function keepRows(rows) {
    const now = Date.now();
    for (const [k, v] of cache) if (v.at < now - CACHE_MS) cache.delete(k);
    const id = `${SHARED_PREFIX}${now.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    cache.set(id, { rows, at: now });
    return id;
}
/** The kept rows of a shared id, or throws (the process restarted: the next run asks again). */
function takeRows(id) {
    const hit = cache.get(id);
    if (!hit) throw new Error("BidBison's Ads report is no longer held here; the next run reads it again");
    return hit.rows;
}

/** Reads any Ads v3 report by id with SellerQI's own token (both apps use the same Ads app). */
function amazonReader(accessToken, profileId, region) {
    const axios = require('axios');
    const zlib = require('zlib');
    const { BASE_URIS } = require('../AmazonAds/GetPPCMetrics.js');
    const headers = {
        Authorization: `Bearer ${accessToken}`,
        'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
        'Amazon-Advertising-API-Scope': String(profileId),
    };
    return {
        status: async (reportId) => {
            const base = BASE_URIS[region];
            if (!base) throw new Error(`Invalid region: ${region}`);
            const response = await axios.get(`${base}/reporting/reports/${encodeURIComponent(reportId)}`, { headers, timeout: 30_000 });
            return response.data?.status === 'COMPLETED' && response.data?.url ? { ready: true, handle: { location: response.data.url } } : null;
        },
        download: async (location) => {
            const response = await axios.get(location, { responseType: 'arraybuffer', decompress: false, timeout: 120_000 });
            return JSON.parse(zlib.gunzipSync(response.data).toString('utf8'));
        },
    };
}

/**
 * shared mode: BidBison's rows for this report, kept and named by a shared id the service hands on as its report id; null =
 * the service asks Amazon as before. args: { userId, profileId, region, accessToken, adProduct, reportTypeId, columns, from, to }.
 */
async function preload(args, deps = {}) {
    if (mode() !== 'shared' || !args.userId) return null;
    const rows = await sharedRows(args, deps.reader || amazonReader(args.accessToken, args.profileId, args.region), deps);
    if (!rows) return null;
    logger.info(`[SharedAds] ${args.reportTypeId}: used BidBison's reports for ${args.from}..${args.to}`);
    return keepRows(rows);
}

/** compare mode: SellerQI's own downloaded rows against BidBison's. Never throws. */
function compareOwn(args, ownRows, deps = {}) {
    return compareWithShared(args, ownRows, deps.reader || amazonReader(args.accessToken, args.profileId, args.region), deps);
}

/**
 * Wraps a service's async specs (adsAsync.buildSpecs): submit hands BidBison's rows on as a shared id (shared mode), the status
 * check answers ready for it, and the service's own download returns the kept rows (it starts with takeRows for a shared id).
 * compare mode: after the service's own report is ready, its rows are compared with BidBison's.
 */
function wrapSpec(spec, args, deps = {}) {
    return {
        ...spec,
        submit: async () => (await preload(args, deps)) || spec.submit(),
        checkStatusOnce: (reportId) => (isShared(reportId) ? Promise.resolve({ ready: true, handle: { location: reportId } }) : spec.checkStatusOnce(reportId)),
        finalize: async (handle) => {
            if (mode() === 'compare' && handle?.location && !isShared(handle.location)) {
                try {
                    const own = await (deps.reader || amazonReader(args.accessToken, args.profileId, args.region)).download(handle.location);
                    await compareOwn(args, Array.isArray(own) ? own : [], deps);
                } catch (error) {
                    logger.warn(`[SharedAds] compare download failed: ${error.message}`);
                }
            }
            return spec.finalize(handle);
        },
    };
}

module.exports = {
    mode, askBidBison, projectRows, sharedRows, compareRows, compareWithShared,
    SHARED_PREFIX, isShared, keepRows, takeRows, amazonReader, preload, compareOwn, wrapSpec,
};
