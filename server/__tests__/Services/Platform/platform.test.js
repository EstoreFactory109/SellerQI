// eStore Factory's links to BidBison and Refunzo (Services/Platform): app accounts, the outbox, sending one message,
// the dispatcher, the message bodies and "Open app". Runs against a real MongoDB (in memory); each test is skipped
// when there is no mongod to start.
require('../../helpers/platformSetup.js');

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const User = require('../../../models/user-auth/userModel.js');
const AppAccount = require('../../../models/platform/AppAccountModel.js');
const IntegrationOutbox = require('../../../models/platform/IntegrationOutboxModel.js');
const ProductSubscription = require('../../../models/billing/ProductSubscriptionModel.js');
const AppAccounts = require('../../../Services/Platform/AppAccounts.js');
const Outbox = require('../../../Services/Platform/Outbox.js');
const { sendMessage, dispatchOutbox } = require('../../../Services/Platform/AppSync.js');
const { buildMessages, bidbisonBillingOf } = require('../../../Services/Platform/messages.js');
const { AppLaunchService } = require('../../../Services/Platform/AppLaunchService.js');
const { SigningKeys } = require('../../../Services/Platform/signingKeys.js');
const { ServiceTokenService } = require('../../../Services/Platform/ServiceTokens.js');
const { fakeClientStore, makeKeyPem } = require('../../helpers/platformKeys.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });

const keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'kid-1', previousPublicKeys: [], issuer: 'estorefactory' });
const tokens = new ServiceTokenService(fakeClientStore(), keys);

let people = 0;
const newPerson = async (over = {}) => {
    people += 1;
    const _id = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id, email: `p${people}@example.com`, firstName: 'Ada', lastName: `Person${people}`, sfUserId: `00000000-0000-4000-8000-${String(people).padStart(12, '0')}`, ...over });
    return String(_id);
};

const T = 1_780_000_000;
const at = (s) => new Date(s * 1000);
const plan = (over = {}) => ({
    status: 'trialing', planKey: 'growth', priceId: 'price_g', billingInterval: 'month', stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1',
    amountCents: 7900, currency: 'USD', currentPeriodStart: at(T), currentPeriodEnd: at(T + 14 * 86400), trialStart: at(T), trialEnd: at(T + 14 * 86400),
    cancelAtPeriodEnd: false, canceledAt: null, ...over,
});
const account = (over = {}) => ({
    country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', isPrimary: true, sellingPartnerId: 'A1SELLER', spApiRefreshToken: 'Atzr|sp', adsRefreshToken: 'Atzr|ads',
    adsProfileId: '111', adsProfileName: 'My Brand', adsCurrencyCode: 'USD', adsTimezone: 'America/Los_Angeles', adsCountryCode: 'US', adsAccountInfoId: 'ENTITY1', adsAccountType: 'seller', ...over,
});

/** The message builders with fakes for what they read. */
const builders = (over = {}) => buildMessages({
    person: async () => (over.person === null ? null : { sfUserId: 'sf-1', email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555' }),
    amazon: async () => over.accounts ?? [account()],
    latestBidBisonPlan: async () => (over.plan === null ? null : plan(over.plan)),
    refunzoBillingState: async () => ({ status: 'active', unpaid: [] }),
    firstFetchRunning: async () => Boolean(over.firstFetchRunning),
});

const answer = (status, body = { ok: true }) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fakeFetch = (status, seen = [], body) => async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
    if (status instanceof Error) throw status;
    return answer(status, body);
};
const deps = (fetchImpl, over = {}) => ({
    store: Outbox,
    accounts: AppAccounts,
    builders: builders(over),
    internalUrl: (app) => (over.noUrl ? '' : `https://${app}.test/internal/v1`),
    mintToken: (app, scopes) => tokens.mintAppToken(app, scopes),
    fetch: fetchImpl,
});
const first = { attemptsMade: 0, maxAttempts: 8 };
const rowOf = (id) => IntegrationOutbox.findById(id).lean();

describe('eStore Factory platform links', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('platform_test'));
            await Promise.all([AppAccount, IntegrationOutbox, ProductSubscription].map((m) => m.syncIndexes()));
            ready = true;
        } catch (error) {
            console.warn(`[platform.test] no in-memory MongoDB, tests skipped: ${error.message}`);
        }
    }, 120000);
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });

    describe('app accounts', () => {
        it('asked for once per person and app; a ready one is left alone', async () => {
            const userId = await newPerson();
            assert.equal(await AppAccounts.status(userId, 'refunzo'), 'none');
            assert.equal(await AppAccounts.ensure(userId, 'refunzo'), 'pending');
            await Promise.all([AppAccounts.ensure(userId, 'refunzo'), AppAccounts.request(userId, 'refunzo')]);
            assert.equal(await AppAccount.countDocuments({ userId }), 1);
            await AppAccounts.markReady(userId, 'refunzo', 'rfz-9');
            await AppAccounts.markFailed(userId, 'refunzo', 'late refusal'); // never turns a ready account back
            const row = await AppAccounts.find(userId, 'refunzo');
            assert.equal(row.status, 'ready');
            assert.equal(row.appUserRef, 'rfz-9');
            assert.equal(await AppAccounts.ensure(userId, 'refunzo'), 'ready');
        });

        it('a failed one is asked again, until the attempt cap; then it answers 503 APP_ACCOUNT_FAILED', async () => {
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'bidbison');
            for (let i = 1; i < AppAccounts.MAX_PROVISIONING_ATTEMPTS; i += 1) {
                await AppAccounts.markFailed(userId, 'bidbison', `refused ${i}`);
                assert.equal(await AppAccounts.ensure(userId, 'bidbison'), 'pending');
            }
            await AppAccounts.markFailed(userId, 'bidbison', 'refused again');
            await assert.rejects(AppAccounts.ensure(userId, 'bidbison'), { statusCode: 503, code: 'APP_ACCOUNT_FAILED' });
            assert.equal(await AppAccounts.status(userId, 'bidbison'), 'failed');
        });
    });

    describe('outbox', () => {
        it('numbers every message in order, even when added in parallel', async () => {
            const userId = await newPerson();
            const ids = await Promise.all(Array.from({ length: 10 }, () => Outbox.add({ app: 'refunzo', type: 'billing.state', userId })));
            const seqs = (await IntegrationOutbox.find({ _id: { $in: ids } }).lean()).map((r) => r.seq).sort((a, b) => a - b);
            assert.equal(new Set(seqs).size, 10);
            assert.equal(seqs[9] - seqs[0], 9);
        });

        it('queued once, then sent / failed / dead; requeue; "is one still open" counts only waiting ones', async () => {
            const userId = await newPerson();
            const forRefunzo = Outbox.forApp('refunzo');
            const id = await forRefunzo.push(userId, 'billing.state');
            assert.equal(await forRefunzo.hasOpen(userId, 'billing.state'), true);
            assert.equal(await Outbox.markQueued(id), true);
            assert.equal(await Outbox.markQueued(id), false);
            assert.equal(await forRefunzo.hasOpen(userId, 'billing.state'), true);
            await Outbox.markFailed(id, 'x'.repeat(400));
            const failed = await rowOf(id);
            assert.equal(failed.status, 'failed');
            assert.equal(failed.lastError.length, 255);
            assert.equal(await forRefunzo.hasOpen(userId, 'billing.state'), false);
            await Outbox.requeue(id);
            assert.equal((await rowOf(id)).status, 'pending');
            await Outbox.markSent(id);
            assert.equal(await forRefunzo.hasOpen(userId, 'billing.state'), false);
            assert.equal((await rowOf(id)).attempts, 2);
            const dead = await Outbox.add({ app: 'refunzo', type: 'billing.state', userId });
            await Outbox.markDead(dead, 'refused');
            await Outbox.requeue(dead); // a refused message is never sent again on its own
            assert.equal((await rowOf(dead)).status, 'dead');
        });
    });

    describe('sending one message', () => {
        it('posts a signed call with an idempotency key, marks it sent, and the account ready with the app\'s id', async () => {
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'bidbison');
            const id = await Outbox.add({ app: 'bidbison', type: 'account.provision', userId });
            const seen = [];
            assert.equal(await sendMessage(id, first, deps(fakeFetch(201, seen, { data: { appUserRef: 4242 } }))), 'sent');
            assert.equal(seen.length, 1);
            assert.equal(seen[0].url, 'https://bidbison.test/internal/v1/accounts');
            assert.equal(seen[0].headers['idempotency-key'], id);
            assert.equal(keys.verify(seen[0].headers.authorization.slice(7), 'bidbison').scope, 'accounts:write');
            assert.equal(seen[0].body.data.user.sfUserId, 'sf-1');
            assert.equal((await rowOf(id)).status, 'sent');
            const acc = await AppAccounts.find(userId, 'bidbison');
            assert.equal(acc.status, 'ready');
            assert.equal(acc.appUserRef, '4242');
            // Done: a second delivery of the same job does nothing.
            assert.equal(await sendMessage(id, first, deps(fakeFetch(500))), 'skipped');
        });

        it('treats 409 as already delivered', async () => {
            const userId = await newPerson();
            const id = await Outbox.add({ app: 'refunzo', type: 'billing.state', userId });
            assert.equal(await sendMessage(id, first, deps(fakeFetch(409))), 'sent');
        });

        it('a 4xx is refused for good and marks the account failed; 429, 5xx and network errors are retried', async () => {
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'refunzo');
            const id = await Outbox.add({ app: 'refunzo', type: 'account.provision', userId });
            for (const failure of [503, 429, new TypeError('socket hang up')]) {
                await assert.rejects(sendMessage(id, first, deps(fakeFetch(failure))), (error) => error.name !== 'UnrecoverableError');
            }
            assert.equal((await rowOf(id)).attempts, 3);
            assert.equal(await AppAccounts.status(userId, 'refunzo'), 'pending');
            await assert.rejects(sendMessage(id, first, deps(fakeFetch(422))), { name: 'UnrecoverableError' });
            assert.equal((await rowOf(id)).status, 'dead');
            const acc = await AppAccounts.find(userId, 'refunzo');
            assert.equal(acc.status, 'failed');
            assert.equal(acc.attempts, 1);
        });

        it('waits 60 s for an account to be set up and 15 s for anything else', async () => {
            const spy = jest.spyOn(AbortSignal, 'timeout');
            try {
                const userId = await newPerson();
                await AppAccounts.ensure(userId, 'bidbison');
                const provision = await Outbox.add({ app: 'bidbison', type: 'account.provision', userId });
                await sendMessage(provision, first, deps(fakeFetch(201, [], { data: { appUserRef: 1 } })));
                assert.equal(spy.mock.calls.at(-1)[0], 60_000);
                const billingState = await Outbox.add({ app: 'bidbison', type: 'billing.state', userId });
                await sendMessage(billingState, first, deps(fakeFetch(200)));
                assert.equal(spy.mock.calls.at(-1)[0], 15_000);
            } finally {
                spy.mockRestore();
            }
        });

        it('on the last attempt the message is failed (never left queued) and the account can be asked again', async () => {
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'refunzo');
            const id = await Outbox.add({ app: 'refunzo', type: 'account.provision', userId });
            await assert.rejects(sendMessage(id, { attemptsMade: 7, maxAttempts: 8 }, deps(fakeFetch(503))));
            assert.equal((await rowOf(id)).status, 'failed');
            assert.equal(await AppAccounts.status(userId, 'refunzo'), 'failed');
            assert.equal(await AppAccounts.ensure(userId, 'refunzo'), 'pending');
        });

        it('refuses an unknown type for good, waits for a missing app URL, and drops a message with nothing left to send', async () => {
            const userId = await newPerson();
            const unknown = await Outbox.add({ app: 'refunzo', type: 'no.such.thing', userId });
            await assert.rejects(sendMessage(unknown, first, deps(fakeFetch(200))), { name: 'UnrecoverableError' });
            const noUrl = await Outbox.add({ app: 'refunzo', type: 'billing.state', userId });
            await assert.rejects(sendMessage(noUrl, first, deps(fakeFetch(200), { noUrl: true })), /APP_REFUNZO_INTERNAL_URL/);
            assert.equal((await rowOf(noUrl)).status, 'pending');
            const gone = await Outbox.add({ app: 'bidbison', type: 'billing.state', userId });
            await assert.rejects(sendMessage(gone, first, deps(fakeFetch(200), { plan: null })), { name: 'UnrecoverableError' });
            assert.equal((await rowOf(gone)).status, 'dead');
        });
    });

    describe('the dispatcher', () => {
        it('queues due messages for the enabled apps only, and puts back ones whose queue job vanished', async () => {
            await IntegrationOutbox.deleteMany({});
            const userId = await newPerson();
            const bb = await Outbox.add({ app: 'bidbison', type: 'billing.state', userId });
            const rz = await Outbox.add({ app: 'refunzo', type: 'billing.state', userId });
            const jobs = new Set();
            const run = (over = {}) => dispatchOutbox({ store: Outbox, addJob: async (id) => { jobs.add(id); }, jobExists: async (id) => jobs.has(id), enabledApps: ['bidbison'], ...over });
            assert.deepEqual(await run(), { queued: 1, recovered: 0 });
            assert.deepEqual([...jobs], [bb]);
            assert.equal((await rowOf(rz)).status, 'pending');
            // Redis lost the job: after a while the message goes back to pending, then is queued again.
            jobs.clear();
            assert.deepEqual(await run({ staleAfterMs: -1000 }), { queued: 0, recovered: 1 });
            assert.equal((await rowOf(bb)).status, 'pending');
            assert.deepEqual(await run(), { queued: 1, recovered: 0 });
        });
    });

    describe('what the messages carry', () => {
        const row = { _id: 'o1', seq: 42, userId: 'u1', createdAt: new Date() };

        it('BidBison set-up: the person, the plan with the outbox seq, and every connected marketplace with its tokens', async () => {
            const request = await builders({ accounts: [account(), account({ country: 'CA', marketplaceId: 'A2EUQ1WTGCTBG2', isPrimary: false, adsRefreshToken: null }), account({ country: 'MX', spApiRefreshToken: null })] })['bidbison:account.provision'].build(row);
            assert.equal(request.path, '/accounts');
            assert.equal(request.body.user.email, 'ada@example.com');
            assert.equal(request.body.billing.seq, 42);
            assert.equal(request.body.billing.paymentStatus, 'trialing');
            assert.equal(request.body.billing.renewalDate, T + 14 * 86400);
            assert.deepEqual(request.body.amazon.spApi.map((a) => a.country), ['US', 'CA']); // MX has no Seller Central token
            assert.deepEqual(request.body.amazon.ads.map((a) => [a.country, a.profileId, a.accountName]), [['US', '111', 'My Brand']]);
        });

        it('sends nothing when the person or the plan is gone', async () => {
            assert.equal(await builders({ person: null })['bidbison:account.provision'].build(row), null);
            assert.equal(await builders({ plan: null })['bidbison:billing.state'].build(row), null);
            assert.equal(await builders({ person: null })['refunzo:billing.state'].build(row), null);
        });

        it('maps Stripe\'s state to what BidBison stores', () => {
            assert.equal(bidbisonBillingOf(plan({ status: 'active', cancelAtPeriodEnd: true }), 1).paymentStatus, 'canceling');
            assert.equal(bidbisonBillingOf(plan({ status: 'unpaid' }), 1).paymentStatus, 'past_due');
            const active = bidbisonBillingOf(plan({ status: 'active' }), 7);
            assert.equal(active.renewalDate, T + 14 * 86400);
            assert.equal(active.seq, 7);
        });

        it('Refunzo: the person with Seller Central only, and the commission state', async () => {
            const b = builders();
            const provision = await b['refunzo:account.provision'].build(row);
            assert.deepEqual(Object.keys(provision.body.amazon), ['spApi']);
            const state = await b['refunzo:billing.state'].build(row);
            assert.deepEqual(state.body, { sfUserId: 'sf-1', seq: 42, status: 'active', unpaid: [] });
            assert.equal(state.scope, 'billing:write');
        });

        it('Refunzo: holds its first fetch while SellerQI\'s runs, and is told when it is done', async () => {
            const held = await builders({ firstFetchRunning: true })['refunzo:account.provision'].build(row);
            assert.equal(held.body.amazon.waitForSellerQi, true);
            const release = await builders()['refunzo:first-fetch.release'].build(row);
            assert.deepEqual(release, { path: '/accounts/first-fetch-release', scope: 'accounts:write', body: { sfUserId: 'sf-1' } });
            assert.equal(await builders({ person: null })['refunzo:first-fetch.release'].build(row), null);
        });
    });

    describe('opening an app', () => {
        const ENV = ['APP_REFUNZO_SHARED_LOGIN', 'APP_BIDBISON_SHARED_LOGIN', 'APP_REFUNZO_INTERNAL_URL', 'APP_BIDBISON_INTERNAL_URL'];
        const saved = {};
        beforeAll(() => { for (const k of ENV) saved[k] = process.env[k]; });
        afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
        const on = () => {
            process.env.APP_REFUNZO_SHARED_LOGIN = 'true';
            process.env.APP_BIDBISON_SHARED_LOGIN = 'true';
            process.env.APP_REFUNZO_INTERNAL_URL = 'https://refunzo.test/internal/v1';
            process.env.APP_BIDBISON_INTERNAL_URL = 'https://bidbison.test/internal/v1';
        };
        const launcher = (over = {}) => new AppLaunchService({ cardsRequired: () => true, hasCard: async () => true, hasBidBisonAccess: async () => true, ...over });
        const open = (userId, app) => Outbox.hasOpen(userId, app, 'account.provision');

        it('the dashboard is this backend: it opens straight away; its admin side only for admins', async () => {
            const userId = await newPerson();
            const admin = await newPerson({ accessType: 'superAdmin' });
            assert.deepEqual(await launcher().launch(userId, 'sellerqi', false), { url: 'https://dashboard.example.com' });
            await assert.rejects(launcher().launch(userId, 'sellerqi', true), { statusCode: 403 });
            assert.deepEqual(await launcher().launch(admin, 'sellerqi', true), { url: 'https://dashboard.example.com/manage-accounts' });
            assert.equal(await launcher().status(userId, 'sellerqi'), 'ready');
        });

        it('answers 404 for an unknown app and 501 for an app not on the shared sign-in yet', async () => {
            const userId = await newPerson();
            await assert.rejects(launcher().launch(userId, 'nope', false), { statusCode: 404 });
            delete process.env.APP_REFUNZO_SHARED_LOGIN;
            await assert.rejects(launcher().launch(userId, 'refunzo', false), { statusCode: 501, code: 'APP_LOGIN_NOT_CONFIGURED' });
        });

        it('Refunzo needs a saved card to start; nothing is pushed without one', async () => {
            on();
            const userId = await newPerson();
            await assert.rejects(launcher({ hasCard: async () => false }).launch(userId, 'refunzo', false), { statusCode: 402, code: 'CARD_REQUIRED' });
            assert.equal(await open(userId, 'refunzo'), false);
            assert.equal(await AppAccounts.status(userId, 'refunzo'), 'none');
        });

        it('Refunzo: asks for the account once and waits; once the app confirms and its data is in, it opens', async () => {
            on();
            const userId = await newPerson();
            const ready = launcher({ appDataStatus: async () => ({ state: 'ready', done: 5, total: 5 }) });
            assert.deepEqual(await ready.launch(userId, 'refunzo', false), { status: 'provisioning' });
            await ready.launch(userId, 'refunzo', false);
            assert.equal(await IntegrationOutbox.countDocuments({ userId, app: 'refunzo', type: 'account.provision' }), 1);
            await AppAccounts.markReady(userId, 'refunzo', 'r1');
            assert.deepEqual(await ready.launch(userId, 'refunzo', false), { url: 'https://refunzo.estorefactory.com/app' });
        });

        it('Refunzo asks for a card on every open (moved customers left theirs behind)', async () => {
            on();
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'refunzo');
            await AppAccounts.markReady(userId, 'refunzo', 'r1');
            await AppAccounts.markDataReady(userId, 'refunzo');
            await assert.rejects(launcher({ hasCard: async () => false }).launch(userId, 'refunzo', false), { statusCode: 402, code: 'CARD_REQUIRED' });
            assert.deepEqual(await launcher().launch(userId, 'refunzo', false), { url: 'https://refunzo.estorefactory.com/app' });
        });

        it('Refunzo: start, then locked until its first fetch is in, then remembered', async () => {
            on();
            const userId = await newPerson();
            let answer = { state: 'loading', done: 2, total: 8 };
            let asked = 0;
            const l = launcher({ appDataStatus: async (u, app) => { asked += 1; assert.equal(app, 'refunzo'); return answer; } });
            assert.deepEqual(await l.data(userId, 'refunzo'), { state: 'start', done: 0, total: 0 });
            await AppAccounts.ensure(userId, 'refunzo');
            assert.equal((await l.data(userId, 'refunzo')).state, 'setup');
            await AppAccounts.markReady(userId, 'refunzo', 'r1');
            assert.deepEqual(await l.data(userId, 'refunzo'), answer);
            await assert.rejects(l.launch(userId, 'refunzo', false), { statusCode: 409, code: 'DATA_NOT_READY', message: /Refunzo/ });
            answer = { state: 'ready', done: 8, total: 8 };
            assert.deepEqual(await l.launch(userId, 'refunzo', false), { url: 'https://refunzo.estorefactory.com/app' });
            // remembered: ready whatever Refunzo now says about its first fetch; it is asked only whether the Amazon connection still works
            answer = { state: 'loading', done: 0, total: 8 };
            assert.deepEqual(await l.data(userId, 'refunzo'), { state: 'ready', done: 0, total: 0 });
        });

        it('Refunzo: once ready, still says when its Amazon connection must be reconnected, and the tool still opens', async () => {
            on();
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'refunzo');
            await AppAccounts.markReady(userId, 'refunzo', 'r1');
            await AppAccounts.markDataReady(userId, 'refunzo');
            let answer = { state: 'ready', done: 8, total: 8, amazon: 'reconnect' };
            const l = launcher({ appDataStatus: async () => answer });
            assert.deepEqual(await l.data(userId, 'refunzo'), { state: 'ready', done: 0, total: 0, amazon: 'reconnect' });
            assert.deepEqual(await l.launch(userId, 'refunzo', false), { url: 'https://refunzo.estorefactory.com/app' });
            answer = { state: 'ready', done: 8, total: 8, amazon: 'ok' };
            assert.deepEqual(await l.data(userId, 'refunzo'), { state: 'ready', done: 0, total: 0 });
            answer = null; // Refunzo not answering: still ready, nothing to say
            assert.deepEqual(await l.data(userId, 'refunzo'), { state: 'ready', done: 0, total: 0 });
        });

        it('a set-up the app refused is asked again on the next open (the old one never sat stuck)', async () => {
            on();
            const userId = await newPerson();
            await launcher().launch(userId, 'refunzo', false);
            const [msg] = await IntegrationOutbox.find({ userId, app: 'refunzo' }).lean();
            await assert.rejects(sendMessage(String(msg._id), first, deps(fakeFetch(400))), { name: 'UnrecoverableError' });
            assert.deepEqual(await launcher().launch(userId, 'refunzo', false), { status: 'provisioning' });
            assert.equal(await IntegrationOutbox.countDocuments({ userId, app: 'refunzo', status: 'pending' }), 1);
        });

        it('BidBison is pushed only for a plan that gives access', async () => {
            on();
            const userId = await newPerson();
            assert.deepEqual(await launcher({ hasBidBisonAccess: async () => false }).launch(userId, 'bidbison', false), { status: 'provisioning' });
            assert.equal(await open(userId, 'bidbison'), false);
            assert.deepEqual(await launcher().launch(userId, 'bidbison', false), { status: 'provisioning' });
            assert.equal(await open(userId, 'bidbison'), true);
        });

        it('BidBison stays locked until its first Amazon fetch is in, then remembers it', async () => {
            on();
            const userId = await newPerson();
            let answer = { state: 'loading', done: 10, total: 100 };
            let asked = 0;
            const l = launcher({ appDataStatus: async () => { asked += 1; return answer; } });
            assert.deepEqual(await l.data(userId, 'bidbison'), { state: 'setup', done: 0, total: 0 });
            await AppAccounts.ensure(userId, 'bidbison');
            await AppAccounts.markReady(userId, 'bidbison', '678');
            assert.deepEqual(await l.data(userId, 'bidbison'), answer);
            await assert.rejects(l.launch(userId, 'bidbison', false), { statusCode: 409, code: 'DATA_NOT_READY', message: /BidBison/ });
            answer = null;
            assert.equal((await l.data(userId, 'bidbison')).state, 'loading');
            await assert.rejects(l.launch(userId, 'bidbison', false), { code: 'DATA_NOT_READY' });
            answer = { state: 'ready', done: 100, total: 100 };
            assert.equal((await l.data(userId, 'bidbison')).state, 'ready');
            const before = asked;
            assert.deepEqual(await l.launch(userId, 'bidbison', false), { url: 'https://advertising.estorefactory.com' });
            assert.equal(asked, before);
        });

        it('a BidBison set-up that failed is reported as such', async () => {
            on();
            const userId = await newPerson();
            await AppAccounts.ensure(userId, 'bidbison');
            await AppAccounts.markFailed(userId, 'bidbison', 'refused');
            assert.equal((await launcher({ appDataStatus: async () => null }).data(userId, 'bidbison')).state, 'setup_failed');
        });

        it('without the app\'s internal URL the account waits and nothing is queued', async () => {
            on();
            delete process.env.APP_REFUNZO_INTERNAL_URL;
            const userId = await newPerson();
            assert.deepEqual(await launcher().launch(userId, 'refunzo', false), { status: 'provisioning' });
            assert.equal(await open(userId, 'refunzo'), false);
        });
    });
});
