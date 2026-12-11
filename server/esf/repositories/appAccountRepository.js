const { randomUUID } = require('crypto');
const { collection, specs, toRow, toRows } = require('../db/schema.js');
const accounts = () => collection(specs.appAccounts);
class AppAccountRepository {
    async find(userId, app) {
        return toRow(specs.appAccounts, await accounts().findOne({ userId, app }));
    }
    async findById(id) {
        return toRow(specs.appAccounts, await accounts().findOne({ _id: id }));
    }
    async listForUser(userId) {
        return toRows(specs.appAccounts, await accounts().find({ userId }).toArray());
    }
    // Marks the person as wanted in the app (eStore Factory's worker then pushes them). Safe to call repeatedly (one row per user and app);
    // a `failed` row below the attempt cap is queued again.
    async request(userId, app, maxAttempts) {
        const now = new Date();
        await accounts().updateOne({ userId, app }, {
            $setOnInsert: { _id: randomUUID(), userId, app, status: 'pending', attempts: 0, lastError: null, appUserRef: null, claimedAt: null, readyAt: null, requestedAt: now, createdAt: now, updatedAt: now }
        }, { upsert: true });
        await accounts().updateOne({ userId, app, status: 'failed', attempts: { $lt: maxAttempts } }, { $set: { status: 'pending', requestedAt: now, lastError: null, updatedAt: now } });
        return (await this.find(userId, app));
    }
    // The app confirmed (over the push API) that the person now exists there.
    async markReady(userId, app, appUserRef) {
        await accounts().updateOne({ userId, app }, { $set: { status: 'ready', readyAt: new Date(), appUserRef, lastError: null, updatedAt: new Date() } });
    }
}

module.exports = { AppAccountRepository };
