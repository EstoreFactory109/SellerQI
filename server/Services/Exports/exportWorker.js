/**
 * exportWorker.js
 *
 * The BullMQ worker for the large-export queue ("report-exports").
 *
 * It normally runs INSIDE the integration worker (integrationWorker.js calls createExportWorker), so it
 * adds no PM2 process and no memory ceiling to the host's budget. It can also run on its own:
 *
 *   node server/Services/Exports/exportWorker.js
 *
 * Concurrency is 1 by default: one build at a time keeps peak memory predictable (measured peak was
 * ~370 MB for the biggest account's Your Products export).
 */

const { Worker } = require('bullmq');
const { getQueueRedisConnection } = require('../../config/queueRedisConn.js');
const { EXPORT_QUEUE_NAME } = require('./exportQueue.js');
const { processExport } = require('./exportProcessor.js');
const logger = require('../../utils/Logger.js');

const WORKER_CONCURRENCY = () => parseInt(process.env.EXPORT_WORKER_CONCURRENCY || '1', 10);
const WORKER_NAME = () => process.env.EXPORT_WORKER_NAME || `export-worker-${process.pid}`;

/**
 * Creates the worker. The caller owns the database connection and process signals (the integration
 * worker already has both), and closes the returned worker on shutdown.
 */
function createExportWorker() {
    const name = WORKER_NAME();
    const worker = new Worker(
        EXPORT_QUEUE_NAME,
        async (job) => {
            const { exportId } = job.data;
            const start = Date.now();
            logger.info(`[ExportWorker:${name}] Starting job ${job.id} (export ${exportId})`);
            const result = await processExport({ exportId });
            logger.info(`[ExportWorker:${name}] Finished job ${job.id} in ${Date.now() - start} ms`, result);
            return result;
        },
        {
            connection: getQueueRedisConnection(),
            prefix: 'bullmq',
            concurrency: WORKER_CONCURRENCY(),
            // A build can keep the event loop busy for seconds at a time, so give the lock room to be
            // renewed; if the process really dies, the job is picked up again after the stalled check.
            lockDuration: 5 * 60 * 1000,
            stalledInterval: 30 * 1000,
            maxStalledCount: 3,
        },
    );

    worker.on('failed', (job, err) => {
        logger.error(`[ExportWorker:${name}] Job ${job && job.id} failed`, { error: err && err.message });
    });
    worker.on('error', (err) => {
        logger.error(`[ExportWorker:${name}] Worker error`, { error: err && err.message });
    });

    logger.info(`[ExportWorker:${name}] Worker started (concurrency ${WORKER_CONCURRENCY()})`);
    return worker;
}

/** Standalone entry point: connects to the database, starts the worker and handles shutdown. */
async function startExportWorker() {
    // eslint-disable-next-line global-require
    require('dotenv').config();
    // eslint-disable-next-line global-require
    await require('../../config/dbConn.js')();
    const worker = createExportWorker();
    const shutdown = (signal) => {
        logger.info(`[ExportWorker] ${signal} received, closing worker...`);
        worker.close().then(() => process.exit(0)).catch(() => process.exit(1));
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
    return worker;
}

if (require.main === module) {
    startExportWorker().catch((err) => {
        logger.error('[ExportWorker] Failed to start', { error: err && err.message });
        process.exit(1);
    });
}

module.exports = { createExportWorker, startExportWorker };
