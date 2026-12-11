const { randomUUID } = require('crypto');
const { database } = require('../db/client.js');
const { collection, COUNTERS, specs, toDoc, toRow, toRows } = require('../db/schema.js');
const clip = (message) => message.slice(0, 255);
const outbox = () => collection(specs.integrationOutbox);
// MongoDB cannot auto-number rows, so `seq` comes from a counter that goes up by one for every message.
const nextSeq = async (session) => {
    const counter = await database().collection(COUNTERS)
        .findOneAndUpdate({ _id: 'integration_outbox' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
    return counter.seq;
};
class IntegrationOutboxRepository {
    // Pass the `session` of withTransaction(...) so the message commits together with the change it reports.
    async add(input, session) {
        const id = randomUUID();
        const now = new Date();
        await outbox().insertOne(toDoc(specs.integrationOutbox, {
            id,
            seq: await nextSeq(session),
            app: input.app,
            type: input.type,
            userId: input.userId ?? null,
            aggregateId: input.aggregateId ?? null,
            data: input.data ? JSON.stringify(input.data) : null,
            status: 'pending',
            nextAttemptAt: now,
            createdAt: now
        }), { session });
        return id;
    }
    // Is a message of this type for this person not sent yet? (Used to queue an account set-up only once.) A row the app refused
    // ('dead') or that ran out of retries ('failed') counts too: re-queueing it automatically would push the same refused
    // message again and again while the services page polls. Only an operator's requeue restarts it.
    async hasOpen(userId, app, type) {
        const row = await outbox().findOne({ userId, app, type, status: { $in: ['pending', 'queued', 'failed', 'dead'] } }, { projection: { _id: 1 } });
        return Boolean(row);
    }
    async find(id) {
        return toRow(specs.integrationOutbox, await outbox().findOne({ _id: id }));
    }
    async listDue(apps, limit) {
        if (!apps.length)
            return [];
        return toRows(specs.integrationOutbox, await outbox().find({ status: 'pending', nextAttemptAt: { $lte: new Date() }, app: { $in: apps } })
            .sort({ seq: 1 }).limit(limit).toArray());
    }
    async markQueued(id) {
        const result = await outbox().updateOne({ _id: id, status: 'pending' }, { $set: { status: 'queued', queuedAt: new Date() } });
        return result.matchedCount > 0;
    }
    async listStaleQueued(before, limit) {
        return toRows(specs.integrationOutbox, await outbox().find({ status: 'queued', queuedAt: { $lt: before } }).limit(limit).toArray());
    }
    // Back to pending (its job was lost, e.g. Redis was flushed). Also how an operator retries a failed row.
    async requeue(id) {
        await outbox().updateOne({ _id: id, status: { $in: ['queued', 'failed'] } }, { $set: { status: 'pending', nextAttemptAt: new Date(), queuedAt: null } });
    }
    async recordAttempt(id, error) {
        await outbox().updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { lastError: clip(error) } });
    }
    async markSent(id) {
        await outbox().updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { status: 'sent', sentAt: new Date(), lastError: null } });
    }
    // Retries used up. An operator can look at lastError and call requeue().
    async markFailed(id, error) {
        await outbox().updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { status: 'failed', lastError: clip(error) } });
    }
    // The app refused it for good (4xx) or there is nothing that can send it. Not retried.
    async markDead(id, error) {
        await outbox().updateOne({ _id: id }, { $inc: { attempts: 1 }, $set: { status: 'dead', lastError: clip(error) } });
    }
}

module.exports = { IntegrationOutboxRepository };
