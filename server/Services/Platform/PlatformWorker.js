/**
 * eStore Factory's background work, inside the API process (SellerQI's PM2 memory budget has no room for another
 * process): sends outbox messages to BidBison and Refunzo, and runs Refunzo's hourly commission round. The queues live
 * in SellerQI's queue Redis (config/queueRedisConn.js) under names starting with esf-. Several API processes may run
 * it: BullMQ hands each job to one of them.
 *
 * Started from api/app.js after the database is connected, when eStore Factory is on (ESF_PAGES_ORIGIN) and
 * ESF_RUN_WORKER is not 'false'.
 */
const { Queue, Worker } = require('bullmq');
const Redis = require('ioredis');
const { getQueueRedisConnection } = require('../../config/queueRedisConn.js');
const { estorefactory } = require('../../config/estorefactory.js');
const { signingKeys } = require('./signingKeys.js');
const { serviceTokens } = require('./ServiceTokens.js');
const Outbox = require('./Outbox.js');
const AppAccounts = require('./AppAccounts.js');
const { messages } = require('./messages.js');
const { sendMessage, dispatchOutbox } = require('./AppSync.js');
const logger = require('../../utils/Logger.js');

const QUEUES = {
    appSync: 'esf-app-sync', // one outbox message to an app
    outboxDispatch: 'esf-outbox-dispatch', // repeating: moves due messages into app-sync
    refunzoCommission: 'esf-refunzo-commission', // repeating: invoices and charges Refunzo's commission
    dataState: 'esf-data-state', // repeating (ESF_DATA_STATE): the shared "data up to" date per seller marketplace
    dataOnly: 'esf-data-only', // repeating (ESF_DATA_ONLY_ACCOUNTS): data-only accounts for existing customers, gradually
};
const PREFIX = 'bullmq';
const APP_SYNC_ATTEMPTS = 8;
// 8 tries with exponential backoff from 10 s: about 42 minutes in total before a message is "failed".
const APP_SYNC_JOB_OPTIONS = { attempts: APP_SYNC_ATTEMPTS, backoff: { type: 'exponential', delay: 10_000 }, removeOnComplete: { age: 24 * 3600, count: 5000 }, removeOnFail: { age: 7 * 24 * 3600 } };
const DISPATCH_EVERY_MS = 5_000;
const REFUNZO_COMMISSION_EVERY_MS = 60 * 60 * 1000;
const DATA_ONLY_EVERY_MS = 60 * 60 * 1000;
const DATA_STATE_EVERY_MS = 60 * 60 * 1000;

/** A BullMQ connection to SellerQI's queue Redis (or `url` in tests). One error line per 30 s while it is down. */
const connect = (url) => {
    const base = url ? {} : getQueueRedisConnection();
    const options = { ...base, maxRetriesPerRequest: null };
    const connection = url ? new Redis(url, options) : new Redis(options);
    let lastLogged = 0;
    connection.on('error', (error) => {
        if (Date.now() - lastLogged < 30_000) return;
        lastLogged = Date.now();
        logger.error(`[Platform] queue Redis not reachable: ${error.message}`);
    });
    return connection;
};

/**
 * Starts the queues and workers. Options are for tests (a test Redis, fake stores); the defaults are production's.
 * Returns { appSyncQueue, dispatchQueue, commissionQueue, close }.
 */
const startPlatformWorker = async (options = {}) => {
    const esf = estorefactory();
    const keys = signingKeys();
    // Without keys nothing could be signed: leave every message pending rather than burning its retries.
    const enabledApps = keys.configured ? Object.values(esf.apps).filter((app) => app.internalUrl).map((app) => app.id) : [];
    if (!keys.configured) logger.warn('[Platform] JWT signing keys are not set: nothing is sent to BidBison or Refunzo (npm run platform:keys).');
    const {
        redisUrl, prefix = PREFIX, dispatchEveryMs = DISPATCH_EVERY_MS, concurrency = 5,
        store = Outbox, accounts = AppAccounts, builders = messages(),
        internalUrl = (app) => esf.apps[app]?.internalUrl || '', mintToken = (app, scopes) => serviceTokens().mintAppToken(app, scopes),
        commission = process.env.STRIPE_SECRET_KEY ? { run: () => require('../Billing/index.js').refunzoCommission().run() } : null,
        apps = enabledApps,
        dataOnly = require('./DataOnlyAccounts.js').enabled() && apps.length ? { run: () => require('./DataOnlyAccounts.js').backfill() } : null,
        dataState = require('./DataState.js').enabled() && apps.length ? { run: () => require('./DataState.js').sweep() } : null,
    } = options;

    const producer = connect(redisUrl);
    const appSyncQueue = new Queue(QUEUES.appSync, { connection: producer, prefix, defaultJobOptions: APP_SYNC_JOB_OPTIONS });
    const dispatchQueue = new Queue(QUEUES.outboxDispatch, { connection: producer, prefix });
    const connections = [producer, connect(redisUrl), connect(redisUrl)];
    const appSyncWorker = new Worker(
        QUEUES.appSync,
        (job) => sendMessage(job.data.outboxId, { attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts ?? APP_SYNC_ATTEMPTS }, { store, accounts, builders, internalUrl, mintToken, fetch: options.fetch }),
        { connection: connections[1], prefix, concurrency }
    );
    // concurrency 1 + one scheduler = never two dispatch rounds at once.
    // Shared report files (central fetch) are deleted after SharedReports.KEEP_DAYS, checked at most once an hour.
    let lastPurge = 0;
    const purgeSharedReports = () => {
        if (Date.now() - lastPurge < 3600 * 1000 || !require('./SharedReports.js').anyEnabled()) return;
        lastPurge = Date.now();
        require('./SharedReports.js').purgeExpired()
            .then((n) => n && logger.info(`[Platform] deleted ${n} shared report files older than the keep time`))
            .catch((error) => logger.error(`[Platform] shared report clean-up failed: ${error.message}`));
    };
    const dispatchWorker = new Worker(QUEUES.outboxDispatch, () => (purgeSharedReports(), dispatchOutbox({
        store, enabledApps: apps,
        addJob: async (outboxId) => { await appSyncQueue.add('push', { outboxId }, { jobId: outboxId }); },
        jobExists: async (outboxId) => Boolean(await appSyncQueue.getJob(outboxId)),
    })), { connection: connections[2], prefix, concurrency: 1 });
    const workers = [appSyncWorker, dispatchWorker];

    // One commission round at a time, so an invoice is never charged by two rounds at once.
    let commissionQueue = null;
    if (commission) {
        commissionQueue = new Queue(QUEUES.refunzoCommission, { connection: producer, prefix });
        connections.push(connect(redisUrl));
        const commissionWorker = new Worker(QUEUES.refunzoCommission, () => commission.run(), { connection: connections.at(-1), prefix, concurrency: 1 });
        commissionWorker.on('failed', (_job, error) => logger.error(`[Platform] Refunzo commission round failed: ${error.message}`));
        workers.push(commissionWorker);
    }
    // One gradual round an hour, so BidBison and Refunzo take on the existing customers' first fetches a few at a time.
    let dataOnlyQueue = null;
    if (dataOnly) {
        dataOnlyQueue = new Queue(QUEUES.dataOnly, { connection: producer, prefix });
        connections.push(connect(redisUrl));
        const dataOnlyWorker = new Worker(QUEUES.dataOnly, () => dataOnly.run(), { connection: connections.at(-1), prefix, concurrency: 1 });
        dataOnlyWorker.on('failed', (_job, error) => logger.error(`[Platform] central fetch backfill round failed: ${error.message}`));
        workers.push(dataOnlyWorker);
    }
    let dataStateQueue = null;
    if (dataState) {
        dataStateQueue = new Queue(QUEUES.dataState, { connection: producer, prefix });
        connections.push(connect(redisUrl));
        const dataStateWorker = new Worker(QUEUES.dataState, () => dataState.run(), { connection: connections.at(-1), prefix, concurrency: 1 });
        dataStateWorker.on('failed', (_job, error) => logger.error(`[Platform] data-up-to round failed: ${error.message}`));
        workers.push(dataStateWorker);
    }
    for (const worker of workers) worker.on('error', (error) => logger.error(`[Platform] worker ${worker.name}: ${error.message}`));
    dispatchWorker.on('failed', (_job, error) => logger.error(`[Platform] outbox dispatch round failed: ${error.message}`));

    await dispatchQueue.upsertJobScheduler('outbox-dispatch-every', { every: dispatchEveryMs }, { name: 'dispatch', opts: { removeOnComplete: 50, removeOnFail: 50 } });
    if (commissionQueue) {
        await commissionQueue.upsertJobScheduler('refunzo-commission-every', { every: commission.everyMs ?? REFUNZO_COMMISSION_EVERY_MS }, { name: 'commission', opts: { removeOnComplete: 50, removeOnFail: 100 } });
    }
    if (dataOnlyQueue) {
        await dataOnlyQueue.upsertJobScheduler('data-only-every', { every: dataOnly.everyMs ?? DATA_ONLY_EVERY_MS }, { name: 'backfill', opts: { removeOnComplete: 50, removeOnFail: 100 } });
    }
    if (dataStateQueue) {
        await dataStateQueue.upsertJobScheduler('data-state-every', { every: dataState.everyMs ?? DATA_STATE_EVERY_MS }, { name: 'sweep', opts: { removeOnComplete: 50, removeOnFail: 100 } });
    }
    logger.info(`[Platform] worker started; sending to: ${apps.join(', ') || '(no app has an APP_<APP>_INTERNAL_URL yet)'}`);
    return {
        appSyncQueue,
        dispatchQueue,
        commissionQueue,
        dataOnlyQueue,
        dataStateQueue,
        // Lets running jobs finish, then disconnects (BullMQ does not close connections it was given).
        close: async () => {
            await Promise.all(workers.map((w) => w.close()));
            await Promise.all([appSyncQueue.close(), dispatchQueue.close(), commissionQueue?.close(), dataOnlyQueue?.close(), dataStateQueue?.close()]);
            for (const connection of connections) connection.disconnect();
        },
    };
};

module.exports = { startPlatformWorker, QUEUES, APP_SYNC_ATTEMPTS, APP_SYNC_JOB_OPTIONS };
