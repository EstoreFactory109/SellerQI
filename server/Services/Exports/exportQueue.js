/**
 * exportQueue.js
 *
 * Dedicated BullMQ queue for the large-export jobs ("report-exports"). Independent of the daily data
 * pipeline queues; processed by exportWorker.js (its own PM2 app, "export-worker").
 *
 * Modelled on deleteUserQueue.js. A job carries only the ExportJob id; everything else is read from
 * the ExportJob document, which is also what the app shows and polls.
 */

const { Queue } = require('bullmq');
const { getQueueRedisConnection } = require('../../config/queueRedisConn.js');
const logger = require('../../utils/Logger.js');

const EXPORT_QUEUE_NAME = 'report-exports';

const queueConfig = {
    connection: getQueueRedisConnection(),
    prefix: 'bullmq',
    defaultJobOptions: {
        removeOnComplete: { age: 60 * 60, count: 200 },
        removeOnFail: { age: 24 * 60 * 60, count: 200 },
        // A failed build is a real error (the processor records it on the ExportJob and does not
        // throw), so BullMQ only re-runs a job whose worker died mid-way (stalled), never a failure.
        attempts: 1,
    },
};

let exportQueue = null;

const getExportQueue = () => {
    if (!exportQueue) {
        exportQueue = new Queue(EXPORT_QUEUE_NAME, queueConfig);
        exportQueue.on('error', (error) => logger.error('[ExportQueue] Queue error', { error: error && error.message }));
    }
    return exportQueue;
};

/** Queues the build of one ExportJob. The job id is unique per export (never reused). */
const enqueueExport = async (exportId) => {
    const queue = getExportQueue();
    const job = await queue.add('build-export', { exportId: String(exportId) }, { jobId: `export-${exportId}` });
    logger.info(`[ExportQueue] Queued export ${exportId} as job ${job.id}`);
    return job;
};

const closeExportQueue = async () => {
    if (exportQueue) {
        await exportQueue.close();
        exportQueue = null;
    }
};

module.exports = { EXPORT_QUEUE_NAME, getExportQueue, enqueueExport, closeExportQueue };
