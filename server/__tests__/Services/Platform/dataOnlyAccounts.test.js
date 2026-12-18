/**
 * Central fetch: data-only accounts in BidBison and Refunzo for every customer with an Amazon connection.
 */
require('../../helpers/platformSetup.js');

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const AppAccount = require('../../../models/platform/AppAccountModel.js');
const IntegrationOutbox = require('../../../models/platform/IntegrationOutboxModel.js');
const AppAccounts = require('../../../Services/Platform/AppAccounts.js');
const Outbox = require('../../../Services/Platform/Outbox.js');
const DataOnly = require('../../../Services/Platform/DataOnlyAccounts.js');
const { buildMessages } = require('../../../Services/Platform/messages.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });
const ENV = ['APP_REFUNZO_INTERNAL_URL', 'APP_BIDBISON_INTERNAL_URL', 'ESF_DATA_ONLY_ACCOUNTS'];
const saved = {};
const userId = () => String(new mongoose.Types.ObjectId());

const sp = { country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1', spApiRefreshToken: 'Atzr|sp', spApiCredentials: 'new' };
const ads = { adsRefreshToken: 'Atzr|ads', adsProfileId: '123' };
const withAccounts = (accounts) => ({ accounts: async () => accounts });

describe('data-only accounts (central fetch)', () => {
    beforeAll(async () => {
        for (const k of ENV) saved[k] = process.env[k];
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('data_only_test'));
            await Promise.all([AppAccount, IntegrationOutbox].map((m) => m.syncIndexes()));
            ready = true;
        } catch (error) {
            console.warn(`[dataOnlyAccounts.test] no in-memory MongoDB, tests skipped: ${error.message}`);
        }
    }, 120000);
    afterAll(async () => {
        for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
        await mongoose.disconnect(); await replset?.stop();
    });
    beforeEach(async () => {
        process.env.APP_REFUNZO_INTERNAL_URL = 'https://refunzo.test/internal/v1';
        process.env.APP_BIDBISON_INTERNAL_URL = 'https://bidbison.test/internal/v1';
        process.env.ESF_DATA_ONLY_ACCOUNTS = 'true';
        if (ready) await Promise.all([AppAccount.deleteMany({}), IntegrationOutbox.deleteMany({})]);
    });

    it('gives each app that can fetch a data-only account, and sends it once', async () => {
        const id = userId();
        assert.deepEqual(await DataOnly.wantFor(id, withAccounts([{ ...sp, ...ads }])), ['refunzo', 'bidbison']);
        for (const app of ['refunzo', 'bidbison']) {
            const a = await AppAccounts.find(id, app);
            assert.equal(a.dataOnly, true);
            assert.equal(await Outbox.hasOpen(id, app, 'account.provision'), true);
            assert.equal(await AppAccounts.customerStatus(id, app), 'none'); // not the customer's: the pages and billing ignore it
        }
        await AppAccounts.markReady(id, 'refunzo', 'ref');
        assert.equal(await AppAccounts.status(id, 'refunzo'), 'ready');
        assert.equal(await AppAccounts.customerStatus(id, 'refunzo'), 'none');
        assert.deepEqual(await DataOnly.wantFor(id, withAccounts([{ ...sp, ...ads }])), []);
        assert.equal(await IntegrationOutbox.countDocuments({ userId: id }), 2);
    });

    it('only where the connection can serve the app, never over a customer\'s account, and only when switched on', async () => {
        const spOnly = userId();
        assert.deepEqual(await DataOnly.wantFor(spOnly, withAccounts([sp])), ['refunzo']); // no Ads: nothing for BidBison
        const noSeller = userId();
        assert.deepEqual(await DataOnly.wantFor(noSeller, withAccounts([{ ...sp, sellingPartnerId: null }])), []); // Refunzo needs the seller id
        const customer = userId();
        await AppAccounts.request(customer, 'refunzo');
        assert.deepEqual(await DataOnly.wantFor(customer, withAccounts([sp])), []);
        assert.equal((await AppAccounts.find(customer, 'refunzo')).dataOnly, false);
        process.env.ESF_DATA_ONLY_ACCOUNTS = 'false';
        assert.deepEqual(await DataOnly.wantFor(userId(), withAccounts([{ ...sp, ...ads }])), []);
    });

    it('becomes the customer\'s when they start the app: set up again without dataOnly', async () => {
        const id = userId();
        await DataOnly.wantFor(id, withAccounts([sp]));
        await AppAccounts.markReady(id, 'refunzo', 'ref');
        assert.equal(await AppAccounts.ensure(id, 'refunzo'), 'pending');
        const a = await AppAccounts.find(id, 'refunzo');
        assert.equal(a.dataOnly, false);
        assert.ok(a.activatedAt);
        assert.equal(await AppAccounts.customerStatus(id, 'refunzo'), 'pending');
        await AppAccounts.markReady(id, 'refunzo', 'ref');
        assert.equal(await AppAccounts.ensure(id, 'refunzo'), 'ready');
    });

    it('the gradual round gives at most `limit` people accounts, looking past people it cannot serve', async () => {
        const people = [userId(), userId(), userId(), userId()];
        const accounts = { [people[0]]: [], [people[1]]: [sp], [people[2]]: [sp], [people[3]]: [sp] };
        const out = await DataOnly.backfill({ limit: 2, candidates: async () => people, accounts: async (u) => accounts[u] });
        assert.deepEqual(out, { checked: 3, queued: 2 });
        assert.equal(await AppAccounts.status(people[3], 'refunzo'), 'none');
    });

    it('the account messages say dataOnly, and BidBison gets no plan for it', async () => {
        const id = userId();
        await AppAccounts.requestDataOnly(id, 'bidbison');
        await AppAccounts.requestDataOnly(id, 'refunzo');
        const b = buildMessages({
            person: async () => ({ sfUserId: 'sf-1', email: 'a@b.c' }),
            amazon: async () => [{ ...sp, ...ads }],
            latestBidBisonPlan: async () => null,
            appAccount: (u, app) => AppAccounts.find(u, app),
        });
        const row = { userId: id, seq: 1 };
        const bid = await b['bidbison:account.provision'].build(row);
        assert.equal(bid.body.dataOnly, true);
        assert.equal(bid.body.billing, undefined);
        assert.equal(bid.body.amazon.ads.length, 1);
        const ref = await b['refunzo:account.provision'].build(row);
        assert.equal(ref.body.dataOnly, true);
        await AppAccounts.ensure(id, 'refunzo');
        assert.equal((await b['refunzo:account.provision'].build(row)).body.dataOnly, undefined);
    });
});
