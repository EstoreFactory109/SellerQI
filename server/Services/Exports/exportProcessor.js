/**
 * exportProcessor.js
 *
 * Builds one export: marks the ExportJob running, streams the report through the right writer into a
 * GridFS file, then marks it ready (downloadable until expiresAt, one hour on) or failed. Never throws
 * for a build error: the error is recorded on the ExportJob for the seller to see, and BullMQ does not
 * retry it. A worker that dies mid-build (a deploy) leaves the job "running"; BullMQ's stalled-job
 * recovery runs it again from the start and the sweeper removes the half-written file.
 */

const zlib = require('zlib');
const { Transform } = require('stream');
const ExportJob = require('../../models/system/ExportJobModel.js');
const { EXPORT_TTL_MS } = require('../../models/system/ExportJobModel.js');
const store = require('./exportStore.js');
const { createCsvSink } = require('./csvWriter.js');
const { createXlsxSink } = require('./xlsxWriter.js');
const logger = require('../../utils/Logger.js');

const PROGRESS_EVERY_MS = 2000;

/** Largest stored file (after gzip for CSV). Stops one export from flooding the shared database. */
const maxBytes = () => parseInt(process.env.EXPORT_MAX_BYTES || String(200 * 1024 * 1024), 10);

class ExportTooLargeError extends Error {}

/** Passes bytes through and fails the stream once more than `limit` have gone by. */
const createByteCap = (limit) => {
    let total = 0;
    return new Transform({
        transform(chunk, _enc, cb) {
            total += chunk.length;
            if (total > limit) return cb(new ExportTooLargeError(`Export is larger than ${limit} bytes`));
            return cb(null, chunk);
        },
    });
};

const CONTENT_TYPES = {
    csv: 'text/csv; charset=utf-8',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const KIND_FILE_PREFIX = { 'your-products': 'Your_Products_Report', tasks: 'tasks' };

/** e.g. Your_Products_Report_US_2026-12-10.csv */
const buildFileName = (job, now = new Date()) =>
    `${KIND_FILE_PREFIX[job.kind] || 'export'}_${String(job.country || '').toUpperCase()}_${now.toISOString().slice(0, 10)}.${job.format}`;

/** What the seller sees when a build fails (the real error is in the logs). */
const FRIENDLY_ERROR = 'We could not build this report. Please try again in a few minutes.';
const TOO_LARGE_ERROR = 'This report is too large to prepare. Please narrow it down (for example with filters) and try again.';

/** Resolved lazily: the builders pull in large modules the API process does not need to load for a status call. */
const defaultBuilders = () => ({
    // eslint-disable-next-line global-require
    'your-products': require('./builders/yourProductsExport.js').buildYourProductsExport,
    // eslint-disable-next-line global-require
    tasks: require('./builders/tasksExport.js').buildTasksExport,
});

/**
 * @param {{ exportId: string }} data
 * @param {object} [deps]  test seams: { builders, store, now }
 */
const processExport = async ({ exportId }, deps = {}) => {
    const builders = deps.builders || defaultBuilders();
    const fileStore = deps.store || store;
    const now = deps.now || (() => new Date());

    const job = await ExportJob.findOneAndUpdate(
        { _id: exportId, status: { $in: ['queued', 'running'] } },
        { $set: { status: 'running', startedAt: now(), error: '', 'progress.stage': 'Starting', 'progress.rowsDone': 0 } },
        { new: true },
    );
    if (!job) {
        logger.info(`[ExportProcessor] Export ${exportId} is not queued or running, nothing to do`);
        return { skipped: true };
    }

    const gzipped = job.format === 'csv';
    const upload = fileStore.openUpload(buildFileName(job, now()), {
        userId: job.userId,
        exportId: job._id,
        encoding: gzipped ? 'gzip' : 'identity',
        contentType: CONTENT_TYPES[job.format],
    });
    // sink -> [gzip for CSV] -> byte cap -> GridFS
    const cap = createByteCap(maxBytes());
    cap.pipe(upload);
    const gzip = gzipped ? zlib.createGzip() : null;
    if (gzip) gzip.pipe(cap);
    const out = gzip || cap;
    const finished = new Promise((resolve, reject) => {
        upload.once('finish', resolve);
        upload.once('error', reject);
        cap.once('error', reject);
        if (gzip) gzip.once('error', reject);
    });
    // a failure while nobody is awaiting `finished` must not become an unhandled rejection
    finished.catch(() => {});

    let lastProgress = 0;
    const onProgress = ({ stage, rowsDone }) => {
        const t = Date.now();
        if (t - lastProgress < PROGRESS_EVERY_MS) return;
        lastProgress = t;
        ExportJob.updateOne({ _id: job._id }, { $set: { 'progress.stage': stage || '', 'progress.rowsDone': rowsDone || 0 } })
            .catch((error) => logger.warn(`[ExportProcessor] Progress update failed for ${job._id}: ${error.message}`));
    };

    try {
        const builder = builders[job.kind];
        if (!builder) throw new Error(`Unknown export kind "${job.kind}"`);

        let result;
        if (job.kind === 'tasks') {
            result = await builder({ userId: job.userId, country: job.country, region: job.region, params: job.params, out, onProgress });
            await new Promise((resolve, reject) => { out.once('error', reject); out.end(resolve); });
        } else {
            const sink = job.format === 'xlsx' ? createXlsxSink(out) : createCsvSink(out);
            result = await builder({ userId: job.userId, country: job.country, region: job.region, params: job.params, sink, onProgress });
            await sink.end();
        }
        await finished;

        const file = await fileStore.findFile(upload.id);
        const finishedAt = now();
        await ExportJob.updateOne({ _id: job._id }, {
            $set: {
                status: 'ready',
                active: false,
                fileId: upload.id,
                fileName: buildFileName(job, finishedAt),
                sizeBytes: file ? file.length : 0,
                rowCount: (result && result.rows) || 0,
                finishedAt,
                expiresAt: new Date(finishedAt.getTime() + EXPORT_TTL_MS),
                'progress.stage': 'Done',
                'progress.rowsDone': (result && result.rows) || 0,
            },
        });
        logger.info(`[ExportProcessor] Export ${job._id} (${job.kind}, ${job.format}) ready: ${(result && result.rows) || 0} rows, ${file ? file.length : 0} bytes`);
        return { ready: true, rows: (result && result.rows) || 0 };
    } catch (error) {
        logger.error(`[ExportProcessor] Export ${job._id} failed`, { error: error && error.message, stack: error && error.stack });
        // drop the half-written file (abort removes written chunks; delete covers a finished one)
        try { if (typeof upload.abort === 'function') await upload.abort(); } catch (_) { /* already finished or gone */ }
        try { await fileStore.deleteFile(upload.id); } catch (_) { /* best effort; the sweeper removes strays */ }
        await ExportJob.updateOne({ _id: job._id }, {
            $set: {
                status: 'failed',
                active: false,
                error: error instanceof ExportTooLargeError ? TOO_LARGE_ERROR : FRIENDLY_ERROR,
                finishedAt: now(),
                fileId: null,
            },
        });
        return { failed: true };
    }
};

module.exports = { processExport, buildFileName, createByteCap, ExportTooLargeError, FRIENDLY_ERROR, TOO_LARGE_ERROR, CONTENT_TYPES };
