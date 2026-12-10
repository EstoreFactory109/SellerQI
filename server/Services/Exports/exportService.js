/**
 * exportService.js
 *
 * What the API does for the large-export feature: start an export, list a seller's exports, read one,
 * and open its file for download. Ownership is by userId only; every read filters on it, so one
 * seller can never see or download another's export.
 *
 * Everything is behind EXPORTS_ENABLED (default ON; set it to "false" to switch the feature off): while
 * it is off, nothing can be started and the list is empty, so the app falls back to its direct
 * browser download.
 */

const mongoose = require('mongoose');
const ExportJob = require('../../models/system/ExportJobModel.js');
const { KINDS, FORMATS, EXPORT_TTL_MS } = require('../../models/system/ExportJobModel.js');
const { ApiError } = require('../../utils/ApiError.js');
const store = require('./exportStore.js');
const { enqueueExport } = require('./exportQueue.js');
const logger = require('../../utils/Logger.js');

const MAX_EXPORTS_PER_HOUR = 3;

const { exportsEnabled: isEnabled } = require('./exportsFlag.js');

/** Validates and trims what the browser sent, per kind. Throws ApiError(400) when it cannot be used. */
const normalizeRequest = (kind, rawParams) => {
    const params = rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams : {};
    try {
        if (kind === 'your-products') {
            // eslint-disable-next-line global-require
            const { normalizeParams } = require('./builders/yourProductsExport.js');
            const { currency, sort, preamble } = normalizeParams(params);
            return { currency, sort, preamble };
        }
        // eslint-disable-next-line global-require
        const { normalizeTasksParams } = require('./builders/tasksExport.js');
        return { filters: normalizeTasksParams(params) };
    } catch (error) {
        throw new ApiError(400, error.message || 'The export request is not valid.');
    }
};

/** What the app is given about an export (never the GridFS id or the stored params). */
const toPublic = (job, now = new Date()) => {
    const expired = job.status === 'ready' && job.expiresAt && new Date(job.expiresAt) <= now;
    return {
        id: String(job._id),
        kind: job.kind,
        format: job.format,
        country: job.country,
        region: job.region,
        status: expired ? 'expired' : job.status,
        progress: job.progress ? { stage: job.progress.stage || '', rowsDone: job.progress.rowsDone || 0 } : { stage: '', rowsDone: 0 },
        fileName: job.fileName || '',
        sizeBytes: job.sizeBytes || 0,
        rowCount: job.rowCount || 0,
        error: job.error || '',
        createdAt: job.createdAt,
        finishedAt: job.finishedAt || null,
        expiresAt: job.expiresAt || null,
    };
};

/**
 * Starts an export, or returns the seller's running one of the same kind.
 * @returns {Promise<{ export: object, alreadyRunning: boolean }>}
 */
const startExport = async ({ userId, country, region, kind, format, params, adminId = null }) => {
    if (!isEnabled()) throw new ApiError(503, 'Background exports are not available yet.');
    if (!KINDS.includes(kind)) throw new ApiError(400, 'Unknown export type.');
    if (!FORMATS.includes(format)) throw new ApiError(400, 'Choose CSV or Excel.');
    if (!country || !region) throw new ApiError(400, 'Choose a marketplace first.');

    const clean = normalizeRequest(kind, params);

    const running = await ExportJob.findOne({ userId: String(userId), kind, active: true });
    if (running) return { export: toPublic(running), alreadyRunning: true };

    const since = new Date(Date.now() - EXPORT_TTL_MS);
    const recent = await ExportJob.countDocuments({ userId: String(userId), createdAt: { $gte: since } });
    if (recent >= MAX_EXPORTS_PER_HOUR) {
        throw new ApiError(429, `You can prepare up to ${MAX_EXPORTS_PER_HOUR} reports an hour. Please download one you already prepared or try again later.`);
    }

    let job;
    try {
        job = await ExportJob.create({
            userId: String(userId),
            country: String(country).toUpperCase(),
            region: String(region).toUpperCase(),
            kind,
            format,
            params: clean,
            status: 'queued',
            active: true,
            requestedByAdminId: adminId ? String(adminId) : null,
        });
    } catch (error) {
        // two clicks at once: the unique partial index let only one through
        if (error && error.code === 11000) {
            const existing = await ExportJob.findOne({ userId: String(userId), kind, active: true });
            if (existing) return { export: toPublic(existing), alreadyRunning: true };
        }
        throw error;
    }

    try {
        await enqueueExport(job._id);
    } catch (error) {
        logger.error(`[ExportService] Could not queue export ${job._id}`, { error: error && error.message });
        await ExportJob.updateOne({ _id: job._id }, { $set: { status: 'failed', active: false, error: 'We could not start this report. Please try again.', finishedAt: new Date() } });
        throw new ApiError(503, 'We could not start this report. Please try again.');
    }
    return { export: toPublic(job), alreadyRunning: false };
};

/** The seller's exports from the last hour (and any still running), newest first. */
const listExports = async ({ userId }) => {
    if (!isEnabled()) return { enabled: false, exports: [] };
    const since = new Date(Date.now() - EXPORT_TTL_MS);
    const jobs = await ExportJob.find({
        userId: String(userId),
        $or: [{ active: true }, { createdAt: { $gte: since } }, { expiresAt: { $gte: new Date() } }],
    }).sort({ createdAt: -1 }).limit(20).lean();
    return { enabled: true, exports: jobs.map((job) => toPublic(job)) };
};

const findOwned = async (userId, id) => {
    if (!mongoose.isValidObjectId(id)) return null;
    return ExportJob.findOne({ _id: id, userId: String(userId) }).lean();
};

const getExport = async ({ userId, id }) => {
    const job = await findOwned(userId, id);
    if (!job) throw new ApiError(404, 'Export not found.');
    return toPublic(job);
};

/**
 * Opens a ready export's file. 404 when it is not the seller's, 409 while it is still being built,
 * 410 once it has expired or its file is gone.
 * @returns {Promise<{ stream, fileName, contentType, gzipped, sizeBytes }>}
 */
const openExportFile = async ({ userId, id }) => {
    const job = await findOwned(userId, id);
    if (!job) throw new ApiError(404, 'Export not found.');
    if (job.status === 'queued' || job.status === 'running') throw new ApiError(409, 'This report is still being prepared.');
    if (job.status === 'failed') throw new ApiError(409, job.error || 'This report could not be prepared.');
    if (job.status === 'expired' || !job.fileId || (job.expiresAt && new Date(job.expiresAt) <= new Date())) {
        throw new ApiError(410, 'This report has expired. Please prepare it again.');
    }
    const file = await store.findFile(job.fileId);
    if (!file) throw new ApiError(410, 'This report has expired. Please prepare it again.');
    const meta = file.metadata || {};
    return {
        stream: store.openDownload(job.fileId),
        fileName: job.fileName,
        contentType: meta.contentType || 'application/octet-stream',
        gzipped: meta.encoding === 'gzip',
        sizeBytes: file.length,
    };
};

module.exports = { isEnabled, normalizeRequest, toPublic, startExport, listExports, getExport, openExportFile, MAX_EXPORTS_PER_HOUR };
