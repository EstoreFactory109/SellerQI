const { Queue, Worker } = require('bullmq');
const { createRedis } = require('../queues/connection.js');
const { appSyncJobOptions, APP_SYNC_ATTEMPTS, DISPATCH_EVERY_MS, QUEUES, REFUNZO_COMMISSION_EVERY_MS } = require('../queues/queues.js');
const { logger } = require('../utils/logger.js');
const { processAppSync } = require('./appSyncWorker.js');
const { dispatchOutbox } = require('./outboxDispatcher.js');
// Starts the queues and workers of the background process. Separate from src/workers/index.ts so tests can run it against
// a real Redis with fake stores.
const startWorkers = async (options) => {
    const { redisUrl, prefix, dispatchEveryMs = DISPATCH_EVERY_MS, concurrency = 5 } = options;
    const producer = createRedis('worker', redisUrl);
    const appSyncQueue = new Queue(QUEUES.appSync, { connection: producer, prefix, defaultJobOptions: appSyncJobOptions });
    const dispatchQueue = new Queue(QUEUES.outboxDispatch, { connection: producer, prefix });
    const dispatchDeps = {
        ...options.dispatch,
        addJob: async (outboxId) => {
            await appSyncQueue.add('push', { outboxId }, { jobId: outboxId });
        },
        jobExists: async (outboxId) => Boolean(await appSyncQueue.getJob(outboxId))
    };
    // BullMQ does not close connections it was given, so keep them to close ourselves.
    const appSyncConnection = createRedis('worker', redisUrl);
    const dispatchConnection = createRedis('worker', redisUrl);
    const appSyncWorker = new Worker(QUEUES.appSync, async (job) => processAppSync(job.data.outboxId, { attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts ?? APP_SYNC_ATTEMPTS }, options.appSync), { connection: appSyncConnection, prefix, concurrency });
    // concurrency 1 + one scheduler = never two dispatch rounds at once.
    const dispatchWorker = new Worker(QUEUES.outboxDispatch, async () => dispatchOutbox(dispatchDeps), { connection: dispatchConnection, prefix, concurrency: 1 });
    // One round at a time (concurrency 1, one scheduler), so an invoice is never charged by two rounds at once.
    const commissionQueue = options.commission ? new Queue(QUEUES.refunzoCommission, { connection: producer, prefix }) : null;
    const commissionConnection = options.commission ? createRedis('worker', redisUrl) : null;
    const commissionWorker = options.commission && commissionConnection
        ? new Worker(QUEUES.refunzoCommission, async () => options.commission.run(), { connection: commissionConnection, prefix, concurrency: 1 })
        : null;
    commissionWorker?.on('failed', (_job, error) => logger.error('Refunzo commission round failed', error));
    for (const worker of [appSyncWorker, dispatchWorker, ...(commissionWorker ? [commissionWorker] : [])]) {
        worker.on('error', (error) => logger.error(`Worker ${worker.name} error`, error));
    }
    dispatchWorker.on('failed', (_job, error) => logger.error('Outbox dispatch round failed', error));
    await dispatchQueue.upsertJobScheduler('outbox-dispatch-every', { every: dispatchEveryMs }, { name: 'dispatch', opts: { removeOnComplete: 50, removeOnFail: 50 } });
    if (commissionQueue) {
        await commissionQueue.upsertJobScheduler('refunzo-commission-every', { every: options.commission?.everyMs ?? REFUNZO_COMMISSION_EVERY_MS }, { name: 'commission', opts: { removeOnComplete: 50, removeOnFail: 100 } });
    }
    return {
        appSyncQueue,
        dispatchQueue,
        commissionQueue,
        // Lets running jobs finish (up to BullMQ's own limits), then disconnects.
        close: async () => {
            await Promise.all([appSyncWorker.close(), dispatchWorker.close(), commissionWorker?.close()]);
            await Promise.all([appSyncQueue.close(), dispatchQueue.close(), commissionQueue?.close()]);
            for (const connection of [producer, appSyncConnection, dispatchConnection, commissionConnection])
                connection?.disconnect();
        }
    };
};

module.exports = { startWorkers };
