/**
 * A changed Amazon connection is sent again to the apps that already have the person's account.
 */
require('../../helpers/platformSetup.js');

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const AppAccount = require('../../../models/platform/AppAccountModel.js');
const IntegrationOutbox = require('../../../models/platform/IntegrationOutboxModel.js');
const AppAccounts = require('../../../Services/Platform/AppAccounts.js');
const Outbox = require('../../../Services/Platform/Outbox.js');
const { resendAmazonConnection, releaseRefunzoFirstFetch } = require('../../../Services/Platform/AmazonResync.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });
const ENV = ['APP_REFUNZO_INTERNAL_URL', 'APP_BIDBISON_INTERNAL_URL'];
const saved = {};
const userId = () => String(new mongoose.Types.ObjectId());
const open = (id, app) => Outbox.hasOpen(id, app, 'account.provision');

describe('resending the Amazon connection to BidBison and Refunzo', () => {
    beforeAll(async () => {
        for (const k of ENV) saved[k] = process.env[k];
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('amazon_resync_test'));
            await Promise.all([AppAccount, IntegrationOutbox].map((m) => m.syncIndexes()));
            ready = true;
        } catch (error) {
            console.warn(`[amazonResync.test] no in-memory MongoDB, tests skipped: ${error.message}`);
        }
    }, 120000);
    afterAll(async () => {
        for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
        await mongoose.disconnect(); await replset?.stop();
    });
    beforeEach(async () => {
        process.env.APP_REFUNZO_INTERNAL_URL = 'https://refunzo.test/internal/v1';
        process.env.APP_BIDBISON_INTERNAL_URL = 'https://bidbison.test/internal/v1';
        if (ready) await Promise.all([AppAccount.deleteMany({}), IntegrationOutbox.deleteMany({})]);
    });

    it('queues one message per app whose account is ready, and only one while it waits', async () => {
        const id = userId();
        for (const app of ['bidbison', 'refunzo']) { await AppAccounts.request(id, app); await AppAccounts.markReady(id, app, 'ref'); }
        assert.deepEqual(await resendAmazonConnection(id), ['bidbison', 'refunzo']);
        assert.equal(await open(id, 'bidbison'), true);
        assert.equal(await open(id, 'refunzo'), true);
        assert.deepEqual(await resendAmazonConnection(id), []); // the waiting message is built when sent: it carries the latest tokens
        assert.equal(await IntegrationOutbox.countDocuments({ userId: id }), 2);
    });

    it('tells Refunzo once that SellerQI\'s first fetch is done, only when its account is ready', async () => {
        const id = userId();
        assert.equal(await releaseRefunzoFirstFetch(id), false);
        await AppAccounts.request(id, 'refunzo'); await AppAccounts.markReady(id, 'refunzo', 'ref');
        assert.equal(await releaseRefunzoFirstFetch(id), true);
        assert.equal(await releaseRefunzoFirstFetch(id), false); // one waiting message is enough
        assert.equal(await Outbox.hasOpen(id, 'refunzo', 'first-fetch.release'), true);
        delete process.env.APP_REFUNZO_INTERNAL_URL;
        assert.equal(await releaseRefunzoFirstFetch(userId()), false);
    });

    it('leaves alone apps the person has no ready account in', async () => {
        const none = userId();
        assert.deepEqual(await resendAmazonConnection(none), []);
        const pending = userId();
        await AppAccounts.request(pending, 'refunzo');
        assert.deepEqual(await resendAmazonConnection(pending), []);
        assert.equal(await IntegrationOutbox.countDocuments({}), 0);
    });

    it('does nothing for an app that is not connected (no internal address), and never throws', async () => {
        const id = userId();
        await AppAccounts.request(id, 'bidbison'); await AppAccounts.markReady(id, 'bidbison', 'ref');
        delete process.env.APP_BIDBISON_INTERNAL_URL;
        assert.deepEqual(await resendAmazonConnection(id), []);
        assert.deepEqual(await resendAmazonConnection(null), []);
        await mongoose.disconnect();
        assert.deepEqual(await resendAmazonConnection(id), []); // database down: logged, not thrown
        await mongoose.connect(replset.getUri('amazon_resync_test'));
    });
});
