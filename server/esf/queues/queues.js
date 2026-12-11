// Queue names. They live under SellerQI's BullMQ prefix in its queue Redis, so they start with esf- to stay apart from its queues.
const QUEUES = {
    // Pushes one integration_outbox row to an app's internal API.
    appSync: 'esf-app-sync',
    // Repeating job that moves due outbox rows into app-sync.
    outboxDispatch: 'esf-outbox-dispatch',
    // Repeating job that invoices and charges Refunzo's monthly commission.
    refunzoCommission: 'esf-refunzo-commission'
};
const APP_SYNC_ATTEMPTS = 8;
// 8 tries with exponential backoff from 10 s: roughly 10s, 20s, 40s, ... about 42 minutes in total before the row is "failed".
const appSyncJobOptions = {
    attempts: APP_SYNC_ATTEMPTS,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { age: 24 * 3600, count: 5000 },
    removeOnFail: { age: 7 * 24 * 3600 }
};
const DISPATCH_EVERY_MS = 5_000;
const REFUNZO_COMMISSION_EVERY_MS = 60 * 60 * 1000;

module.exports = { QUEUES, APP_SYNC_ATTEMPTS, appSyncJobOptions, DISPATCH_EVERY_MS, REFUNZO_COMMISSION_EVERY_MS };
