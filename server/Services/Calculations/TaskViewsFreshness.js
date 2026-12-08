/**
 * Saved task views ("What to fix first", "Top Products to Fix") and when they go out of date.
 *
 * The daily job saves both views so a page can read them in milliseconds instead of walking
 * every open task (15-20 s on the biggest accounts). Between daily runs tasks still change:
 * the seller ticks one done, an Amazon fix goes through, the team closes one. Each of those
 * calls noteTaskViewsChanged, which stamps `tasksChangedAt` on the saved copies. A copy
 * generated before that stamp is out of date: the page rebuilds it (small accounts, live) or
 * keeps showing it while a background rebuild saves a fresh one (large accounts).
 */
const mongoose = require('mongoose');
const logger = require('../../utils/Logger.js');

const toObjectId = (id) => (typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : id);

/** Stamp both saved views of this marketplace as changed. Never throws. */
async function markTaskViewsChanged(userId, country, region) {
    if (!userId || !country || !region) return;
    const TopOpportunities = require('../../models/system/TopOpportunitiesModel.js');
    const TopProducts = require('../../models/system/TopProductsModel.js');
    const filter = { userId: toObjectId(userId), country, region };
    const update = { $set: { tasksChangedAt: new Date() } };
    try {
        await Promise.all([TopOpportunities.updateOne(filter, update), TopProducts.updateOne(filter, update)]);
    } catch (error) {
        logger.warn('[TaskViewsFreshness] could not mark views changed', { userId: String(userId), country, region, error: error.message });
    }
    // The cached page answers built from the tasks go too (never throws).
    await clearSavedViewCaches(userId, country, region);
}

/**
 * Drop the cached page answers built from the saved views, so the next load reads the fresh
 * copy. Called after a task change and after a background rebuild saves. Never throws.
 */
async function clearSavedViewCaches(userId, country, region) {
    try {
        const { clearTaskViewCaches } = require('../../middlewares/redisCache.js');
        await clearTaskViewCaches(String(userId), country, region);
    } catch (error) {
        logger.warn('[TaskViewsFreshness] could not clear cached task views', { error: error.message });
    }
}

/** Fire-and-forget form for request handlers: the response never waits on it. */
function noteTaskViewsChanged(userId, country, region) {
    markTaskViewsChanged(userId, country, region).catch(() => {});
}

/** A saved copy is current unless a task changed after it was generated. */
function isSavedCopyFresh(stored) {
    if (!stored) return false;
    if (!stored.tasksChangedAt) return true;
    if (!stored.generatedAt) return false;
    return new Date(stored.tasksChangedAt).getTime() <= new Date(stored.generatedAt).getTime();
}

// One background rebuild per key at a time, and not again within MIN_GAP_MS of the last start
// (a burst of page loads on a big account must not start a burst of 20 s rebuilds).
const MIN_GAP_MS = 60 * 1000;
const running = new Set();
const lastStarted = new Map();

/**
 * Run `fn` in the background unless the same key is running or started within the last minute.
 * @returns {boolean} whether it was started
 */
function refreshInBackground(key, fn) {
    const now = Date.now();
    if (running.has(key)) return false;
    if (lastStarted.has(key) && now - lastStarted.get(key) < MIN_GAP_MS) return false;
    running.add(key);
    lastStarted.set(key, now);
    if (lastStarted.size > 5000) {
        for (const [k, t] of lastStarted) if (now - t >= MIN_GAP_MS) lastStarted.delete(k);
    }
    setImmediate(() => {
        Promise.resolve()
            .then(fn)
            .catch((error) => logger.warn('[TaskViewsFreshness] background rebuild failed', { key, error: error.message }))
            .finally(() => running.delete(key));
    });
    return true;
}

function resetBackgroundState() {
    running.clear();
    lastStarted.clear();
}

module.exports = {
    markTaskViewsChanged,
    noteTaskViewsChanged,
    clearSavedViewCaches,
    isSavedCopyFresh,
    refreshInBackground,
    resetBackgroundState,
    MIN_GAP_MS,
};
