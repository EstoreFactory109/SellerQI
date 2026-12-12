// The repositories against a REAL MongoDB (an in-memory replica set, so transactions work like Atlas), through mongoose's
// connection as in production. The other tests use fakes, so this is what proves the unique rules, "only the first caller
// wins" updates, all-or-nothing writes, defaults and nulls. It needs a mongod binary: the first run downloads one
// (mongodb-memory-server); set MONGOMS_SYSTEM_BINARY to use one you have. Without one the tests pass without running.
require('./setup.js');
const assert = require('assert/strict');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const m = {
    client: require('../../esf/db/client.js'),
    indexes: require('../../esf/db/indexes.js'),
    schema: require('../../esf/db/schema.js'),
    users: require('../../esf/repositories/userRepository.js'),
    amazon: require('../../esf/repositories/amazonConnectionRepository.js'),
    appAccounts: require('../../esf/repositories/appAccountRepository.js'),
    outbox: require('../../esf/repositories/integrationOutboxRepository.js'),
    service: require('../../esf/repositories/serviceClientRepository.js')
};
jest.setTimeout(120_000);
let replset;
let ready = false;
const id = () => crypto.randomUUID();
const minutes = (n) => new Date(Date.now() + n * 60_000);
// Each test is skipped (passes without running) when there is no mongod to start.
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });
describe('MongoDB repositories', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('esf_test'));
            await m.indexes.ensureIndexes();
            ready = true;
        }
        catch (error) {
            console.warn(`SKIPPING mongoRepositories: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    });
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });
    it('creates the indexes, and creating them again is harmless', async () => {
        await m.indexes.ensureIndexes();
        await m.indexes.ensureIndexes();
        const names = (await m.client.database().collection(m.schema.specs.serviceClients.collection).indexes()).map((i) => i.name);
        assert.ok(names.includes('client_id_unique') && names.includes('app_idx'));
    });
    describe('app accounts', () => {
        it('app accounts: asked for once per user and app, a failed one is asked again only under the attempt cap, markReady', async () => {
            const repo = new m.appAccounts.AppAccountRepository();
            const userId = id();
            const rows = await Promise.all([repo.request(userId, 'sellerqi', 3), repo.request(userId, 'sellerqi', 3), repo.request(userId, 'sellerqi', 3)]);
            assert.equal(new Set(rows.map((r) => r.id)).size, 1);
            assert.deepEqual((await repo.listForUser(userId)).map((r) => r.status), ['pending']);
            const coll = m.schema.collection(m.schema.specs.appAccounts);
            await coll.updateOne({ userId, app: 'sellerqi' }, { $set: { status: 'failed', attempts: 3, lastError: 'boom' } });
            assert.equal((await repo.request(userId, 'sellerqi', 3)).status, 'failed'); // cap reached
            await coll.updateOne({ userId, app: 'sellerqi' }, { $set: { attempts: 1 } });
            const again = await repo.request(userId, 'sellerqi', 3);
            assert.deepEqual([again.status, again.lastError], ['pending', null]);
            await repo.markReady(userId, 'sellerqi', 'mongo-1');
            const ready = (await repo.find(userId, 'sellerqi'));
            assert.deepEqual([ready.status, ready.appUserRef], ['ready', 'mongo-1']);
            assert.equal((await repo.findById(ready.id))?.userId, userId);
        });
    });
    describe('outbox', () => {
        const add = (repo, userId, type = 'account.provision') => repo.add({ app: 'sellerqi', type, userId, data: { a: 1 } });
        it('numbers every message, in order, even when added in parallel', async () => {
            const repo = new m.outbox.IntegrationOutboxRepository();
            const userId = id();
            const ids = await Promise.all(Array.from({ length: 15 }, () => add(repo, userId)));
            const rows = await Promise.all(ids.map((i) => repo.find(i)));
            const seqs = rows.map((r) => r.seq);
            assert.equal(new Set(seqs).size, 15);
            assert.ok(seqs.every((s) => Number.isInteger(s) && s > 0));
            const due = (await repo.listDue(['sellerqi'], 1000)).filter((r) => r.userId === userId);
            assert.deepEqual(due.map((r) => r.seq), [...seqs].sort((a, b) => a - b));
            assert.deepEqual([rows[0].status, rows[0].attempts, rows[0].data, rows[0].lastError], ['pending', 0, '{"a":1}', null]);
        });
        it('queued once, then sent / failed / dead, requeue, and "is one still open"', async () => {
            const repo = new m.outbox.IntegrationOutboxRepository();
            const userId = id();
            const row = await add(repo, userId);
            assert.equal(await repo.hasOpen(userId, 'sellerqi', 'account.provision'), true);
            assert.equal(await repo.hasOpen(userId, 'refunzo', 'account.provision'), false);
            const queued = await Promise.all([repo.markQueued(row), repo.markQueued(row)]);
            assert.equal(queued.filter(Boolean).length, 1);
            assert.equal((await repo.listDue(['sellerqi'], 1000)).some((r) => r.id === row), false);
            await repo.recordAttempt(row, 'timeout');
            assert.deepEqual([(await repo.find(row)).attempts, (await repo.find(row)).lastError], [1, 'timeout']);
            assert.equal((await repo.listStaleQueued(minutes(1), 1000)).some((r) => r.id === row), true);
            await repo.markFailed(row, 'x'.repeat(400));
            const failed = (await repo.find(row));
            assert.deepEqual([failed.status, failed.attempts, failed.lastError.length], ['failed', 2, 255]);
            await repo.requeue(row);
            assert.equal((await repo.find(row)).status, 'pending');
            await repo.markSent(row);
            const sent = (await repo.find(row));
            assert.deepEqual([sent.status, sent.lastError, sent.sentAt instanceof Date], ['sent', null, true]);
            assert.equal(await repo.hasOpen(userId, 'sellerqi', 'account.provision'), false);
            await repo.requeue(row); // a sent message is not requeued
            assert.equal((await repo.find(row)).status, 'sent');
            const dead = await add(repo, userId);
            await repo.markDead(dead, 'refused');
            assert.equal((await repo.find(dead)).status, 'dead');
        });
        it('a message written with its change commits with it, and disappears with it when the change fails', async () => {
            const repo = new m.outbox.IntegrationOutboxRepository();
            const customers = m.schema.collection(m.schema.specs.appAccounts);
            const customer = (userId) => m.schema.toDoc(m.schema.specs.appAccounts, { id: id(), userId, app: 'bidbison' });
            const okUser = id(), badUser = id();
            let okMessage = '', badMessage = '';
            await m.client.withTransaction(async (session) => {
                await customers.insertOne(customer(okUser), { session });
                okMessage = await repo.add({ app: 'bidbison', type: 'plan.changed', userId: okUser }, session);
            });
            await assert.rejects(m.client.withTransaction(async (session) => {
                await customers.insertOne(customer(badUser), { session });
                badMessage = await repo.add({ app: 'bidbison', type: 'plan.changed', userId: badUser }, session);
                throw new Error('the change failed');
            }), /the change failed/);
            assert.ok(await repo.find(okMessage));
            assert.equal(await customers.findOne({ userId: badUser }), null);
            assert.equal(await repo.find(badMessage), undefined);
        });
    });
    describe('service clients', () => {
        it('a client is found by its id, and a refresh token is rotated once; reuse revokes the family', async () => {
            const repo = new m.service.ServiceClientRepository();
            await repo.createClient({ app: 'sellerqi', clientId: 'cid-1', secretHash: 'sh', scopes: 'a b' });
            const client = (await repo.findClient('cid-1'));
            assert.deepEqual([client.status, client.rotatedAt, client.app], ['active', null, 'sellerqi']);
            await assert.rejects(repo.createClient({ app: 'sellerqi', clientId: 'cid-1', secretHash: 'x', scopes: 'a' }), (e) => e.code === 11000);
            const family = id();
            const t1 = id(), t2 = id();
            await repo.createRefreshToken({ id: t1, clientId: 'cid-1', tokenHash: 'th1', familyId: family, scopes: 'a', expiresAt: minutes(60) });
            await repo.createRefreshToken({ id: t2, clientId: 'cid-1', tokenHash: 'th2', familyId: family, scopes: 'a', expiresAt: minutes(60) });
            const rotated = await Promise.all([repo.rotateRefreshToken(t1, t2), repo.rotateRefreshToken(t1, t2)]);
            assert.equal(rotated.filter(Boolean).length, 1);
            assert.deepEqual([(await repo.findRefreshToken('th1')).replacedBy, (await repo.findRefreshToken('th2')).revokedAt], [t2, null]);
            await repo.revokeFamily(family);
            assert.ok((await repo.findRefreshToken('th2')).revokedAt instanceof Date);
        });
    });
    describe('security events', () => {
        it('are stored with nulls for what is missing and clipped to their column sizes', async () => {
            const { SecurityEventRepository } = require('../../esf/repositories/securityEventRepository.js');
            await new SecurityEventRepository().insert({ type: 'login_failed', ipAddress: 'x'.repeat(100), userAgent: 'y'.repeat(300) });
            const doc = (await m.schema.collection(m.schema.specs.securityEvents).find({ type: 'login_failed' }).toArray())[0];
            assert.deepEqual([doc.userId, doc.detail, doc.ipAddress.length, doc.userAgent.length], [null, null, 64, 255]);
        });
    });
    describe('people are SellerQI users', () => {
        const users = () => mongoose.connection.db.collection('users');
        it('a person is found by sfUserId; one from before the merge gets an sfUserId once, even when asked twice at once', async () => {
            const repo = new m.users.UserRepository();
            const sfUserId = id();
            await users().insertOne({ firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555', email: 'ada@example.com', accessType: 'superAdmin', isVerified: true, sfUserId });
            const ada = await repo.findById(sfUserId);
            assert.deepEqual([ada.id, ada.email, ada.role, ada.isVerified], [sfUserId, 'ada@example.com', 'admin', true]);
            assert.equal(await repo.findById(id()), undefined);
            const { insertedId } = await users().insertOne({ firstName: 'Old', lastName: 'Seller', phone: '+1 556', email: 'old@example.com', accessType: 'user', sfUserId: null });
            const [a, b] = await Promise.all([repo.findBySellerqiId(insertedId), repo.findBySellerqiId(insertedId)]);
            assert.ok(a.id && a.id === b.id);
            assert.equal(a.role, 'user');
            assert.equal((await users().findOne({ _id: insertedId })).sfUserId, a.id);
        });
        it('the Amazon connection is read from Seller and RegionGrant (the only copy), with the Ads profile\'s details', async () => {
            const sfUserId = id();
            const { insertedId: userId } = await users().insertOne({ email: `${sfUserId}@example.com`, sfUserId, accessType: 'user' });
            await mongoose.connection.db.collection('sellers').insertOne({ User: userId, selling_partner_id: id(), createdAt: new Date(), sellerAccount: [
                { selling_partner_id: id(), country: 'US', region: 'NA', spiRefreshToken: 'Atzr|sp-na', adsRefreshToken: 'Atzr|ads-na', ProfileId: '111', countryCode: 'USD' },
                { selling_partner_id: id(), country: 'CA', region: 'NA', spiRefreshToken: 'Atzr|sp-na' },
                { selling_partner_id: id(), country: 'DE', region: 'EU', spiRefreshToken: 'Atzr|sp-eu' }
            ] });
            await mongoose.connection.db.collection('regiongrants').insertMany([
                { User: userId, region: 'NA', sellingPartnerId: 'A1SELLER', primaryCountry: 'US', plannedCountries: ['US', 'CA'], adsProfiles: [{ profileId: '111', countryCode: 'US', currencyCode: 'USD', name: 'Ada Store', type: 'seller', sellerId: 'ENTITY1', timezone: 'America/Los_Angeles' }] },
                { User: userId, region: 'EU', sellingPartnerId: 'A2SELLER', primaryCountry: null, adsProfiles: [] }
            ]);
            const rows = await new m.amazon.AmazonConnectionRepository().listAccountsWithTokens(sfUserId);
            const us = rows.find((r) => r.country === 'US');
            assert.deepEqual([us.isPrimary, us.marketplaceId, us.sellingPartnerId, us.spApiRefreshToken, us.adsRefreshToken, us.adsProfileId], [true, 'ATVPDKIKX0DER', 'A1SELLER', 'Atzr|sp-na', 'Atzr|ads-na', '111']);
            assert.deepEqual([us.adsCurrencyCode, us.adsTimezone, us.adsAccountInfoId, us.adsProfileName, us.adsAccountType], ['USD', 'America/Los_Angeles', 'ENTITY1', 'Ada Store', 'seller']);
            const de = rows.find((r) => r.country === 'DE');
            assert.deepEqual([de.isPrimary, de.sellingPartnerId, de.adsProfileId, de.adsTimezone], [false, 'A2SELLER', null, null]);
            assert.equal(rows.length, 3);
            assert.deepEqual(await new m.amazon.AmazonConnectionRepository().listAccountsWithTokens(id()), []);
        });
    });
});
