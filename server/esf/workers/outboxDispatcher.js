const { logger } = require('../utils/logger.js');
// One dispatch round: moves due rows into the queue, and puts back rows whose job has disappeared (e.g. Redis was flushed).
const dispatchOutbox = async (deps) => {
    const { store, addJob, jobExists, enabledApps, batchSize = 100, staleAfterMs = 15 * 60_000 } = deps;
    let queued = 0;
    for (const row of await store.listDue(enabledApps, batchSize)) {
        // Job first, then the row: if we stop in between, the next round adds the same job id again, which changes nothing.
        await addJob(row.id);
        if (await store.markQueued(row.id))
            queued += 1;
    }
    let recovered = 0;
    for (const row of await store.listStaleQueued(new Date(Date.now() - staleAfterMs), batchSize)) {
        if (!(await jobExists(row.id))) {
            await store.requeue(row.id);
            recovered += 1;
        }
    }
    if (queued || recovered)
        logger.info('Outbox dispatched', { queued, recovered });
    return { queued, recovered };
};

module.exports = { dispatchOutbox };
