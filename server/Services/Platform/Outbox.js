/**
 * The messages waiting for BidBison and Refunzo (models/platform/IntegrationOutboxModel.js). A change adds one; the
 * worker sends it (Services/Platform/AppSync.js). The body is built when it is sent, so one waiting message per
 * person, app and type is enough.
 */
const IntegrationOutbox = require('../../models/platform/IntegrationOutboxModel.js');
const PlatformCounter = require('../../models/platform/PlatformCounterModel.js');

const clip = (message) => String(message || '').slice(0, 255);

const nextSeq = async () => (await PlatformCounter.findOneAndUpdate({ _id: 'integration_outbox' }, { $inc: { seq: 1 } }, { upsert: true, new: true }).lean()).seq;

/** Adds a message; returns its id. */
const add = async ({ app, type, userId = null, data = null }) => {
    const row = await IntegrationOutbox.create({ seq: await nextSeq(), app, type, userId, data, status: 'pending', nextAttemptAt: new Date() });
    return String(row._id);
};

/** A message of this type for this person still waiting to be sent (pending, or handed to the queue). */
const hasOpen = async (userId, app, type) => Boolean(await IntegrationOutbox.exists({ userId, app, type, status: { $in: ['pending', 'queued'] } }));

const find = (id) => IntegrationOutbox.findById(id).lean();

const listDue = (apps, limit) => (apps.length
    ? IntegrationOutbox.find({ status: 'pending', nextAttemptAt: { $lte: new Date() }, app: { $in: apps } }).sort({ seq: 1 }).limit(limit).lean()
    : Promise.resolve([]));

const markQueued = async (id) => (await IntegrationOutbox.updateOne({ _id: id, status: 'pending' }, { $set: { status: 'queued', queuedAt: new Date() } })).matchedCount > 0;

const listStaleQueued = (before, limit) => IntegrationOutbox.find({ status: 'queued', queuedAt: { $lt: before } }).limit(limit).lean();

/** Back to pending: its queue job was lost (Redis flushed), or an operator retries a failed one. */
const requeue = (id) => IntegrationOutbox.updateOne({ _id: id, status: { $in: ['queued', 'failed'] } }, { $set: { status: 'pending', nextAttemptAt: new Date(), queuedAt: null } });

const recordAttempt = (id, error) => IntegrationOutbox.updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { lastError: clip(error) } });
const markSent = (id) => IntegrationOutbox.updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { status: 'sent', sentAt: new Date(), lastError: null } });
/** Retries used up. */
const markFailed = (id, error) => IntegrationOutbox.updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { status: 'failed', lastError: clip(error) } });
/** The app refused it for good (4xx), or there is nothing to send. Not retried. */
const markDead = (id, error) => IntegrationOutbox.updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { status: 'dead', lastError: clip(error) } });

/** Messages to one app, for the billing and launch code. */
const forApp = (app) => ({
    hasOpen: (userId, type) => hasOpen(userId, app, type),
    push: (userId, type) => add({ app, type, userId }),
});

module.exports = { add, hasOpen, find, listDue, markQueued, listStaleQueued, requeue, recordAttempt, markSent, markFailed, markDead, forApp };
