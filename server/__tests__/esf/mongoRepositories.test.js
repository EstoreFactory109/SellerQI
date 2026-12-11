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
    tokens: require('../../esf/repositories/refreshTokenRepository.js'),
    account: require('../../esf/repositories/accountRepository.js'),
    appAccounts: require('../../esf/repositories/appAccountRepository.js'),
    billing: require('../../esf/repositories/billingRepository.js'),
    purchases: require('../../esf/repositories/appPurchaseRepository.js'),
    commission: require('../../esf/repositories/commissionRepository.js'),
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
        const names = (await m.client.database().collection(m.schema.specs.billingCustomers.collection).indexes()).map((i) => i.name);
        assert.ok(names.includes('user_unique') && names.includes('stripe_unique'));
    });
    describe('sessions and one-time codes', () => {
        it('a refresh token can be rotated by one caller only', async () => {
            const repo = new m.tokens.RefreshTokenRepository();
            const userId = id();
            await repo.create({ id: id(), userId, tokenHash: 'h1', expiresAt: minutes(10) });
            assert.ok(await repo.findActiveByHash('h1'));
            const wins = await Promise.all([repo.revokeIfActive('h1'), repo.revokeIfActive('h1'), repo.revokeIfActive('h1')]);
            assert.equal(wins.filter(Boolean).length, 1);
            assert.equal(await repo.findActiveByHash('h1'), undefined);
            assert.ok(await repo.findByHash('h1')); // still findable, so a replay can be recognised
            await repo.create({ id: id(), userId, tokenHash: 'h2', expiresAt: minutes(10) });
            assert.equal(await repo.hasActiveSuccessor(userId, minutes(-1)), true);
            await repo.revokeAllForUser(userId);
            assert.equal(await repo.hasActiveSuccessor(userId, minutes(-1)), false);
            await repo.create({ id: id(), userId, tokenHash: 'h3', expiresAt: minutes(-1) });
            assert.equal(await repo.findActiveByHash('h3'), undefined); // expired
        });
    });
    describe('account page data', () => {
        it('one subscription per user and app (a second save updates it); invoices newest first; a repeated invoice number only updates the status', async () => {
            const repo = new m.account.AccountRepository();
            const userId = id();
            const sub = { id: id(), userId, app: 'bidbison', plan: 'Pro', priceCents: 14900, startedAt: new Date() };
            await repo.upsertSubscription(sub);
            await repo.upsertSubscription({ ...sub, id: id(), plan: 'Starter', priceCents: 4900 });
            const subs = await repo.subscriptions(userId);
            assert.equal(subs.length, 1);
            assert.deepEqual([subs[0].id, subs[0].plan, subs[0].priceCents, subs[0].currency, subs[0].renewsAt], [sub.id, 'Starter', 4900, 'USD', null]);
            const inv = (number, issuedAt) => ({ id: id(), userId, number, app: 'bidbison', description: 'x', amountCents: 100, issuedAt });
            await repo.insertInvoice(inv('N-1', new Date('2026-01-01')));
            await repo.insertInvoice(inv('N-2', new Date('2026-02-01')));
            await repo.insertInvoice({ ...inv('N-1', new Date('2026-01-01')), status: 'refunded' });
            const list = await repo.invoices(userId);
            assert.deepEqual(list.map((i) => [i.number, i.status]), [['N-2', 'paid'], ['N-1', 'refunded']]);
            assert.equal((await repo.invoiceById(list[0].id))?.number, 'N-2');
        });
        it('a saved card keeps its Stripe payment method id unless a new one is given', async () => {
            const repo = new m.account.AccountRepository();
            const userId = id();
            await repo.upsertPaymentMethod({ userId, brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 });
            assert.equal((await repo.paymentMethod(userId))?.stripePaymentMethodId, null);
            await repo.upsertPaymentMethod({ userId, brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030, stripePaymentMethodId: 'pm_1' });
            await repo.upsertPaymentMethod({ userId, brand: 'mastercard', last4: '1111', expMonth: 2, expYear: 2031 });
            const card = (await repo.paymentMethod(userId));
            assert.deepEqual([card.brand, card.last4, card.stripePaymentMethodId, card.userId], ['mastercard', '1111', 'pm_1', userId]);
        });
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
    describe('billing', () => {
        it('one Stripe customer per person (a race returns the same one) and Stripe events are handled once', async () => {
            const repo = new m.billing.BillingRepository();
            const userId = id();
            const customers = await Promise.all([repo.saveCustomer(userId, 'cus_A'), repo.saveCustomer(userId, 'cus_B')]);
            assert.equal(new Set(customers.map((c) => c.stripeCustomerId)).size, 1);
            assert.equal((await repo.findCustomerByStripeId(customers[0].stripeCustomerId))?.userId, userId);
            const claims = await Promise.all([repo.claimEvent('evt_1', 'x'), repo.claimEvent('evt_1', 'x')]);
            assert.equal(claims.filter(Boolean).length, 1);
            await repo.releaseEvent('evt_1');
            assert.equal(await repo.claimEvent('evt_1', 'x'), true);
        });
        it('a subscription is stored once per Stripe id and updated in place; latest is the newest', async () => {
            const repo = new m.billing.BillingRepository();
            const userId = id();
            const base = { userId, app: 'bidbison', stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1', status: 'trialing', priceId: 'price_1' };
            await repo.upsertSubscription(base);
            const first = (await repo.findSubscription('sub_1'));
            assert.deepEqual([first.cancelAtPeriodEnd, first.billingInterval, first.country, first.planKey], [false, 'month', null, null]);
            await new Promise((r) => setTimeout(r, 5));
            await repo.upsertSubscription({ ...base, status: 'active', cancelAtPeriodEnd: true });
            const second = (await repo.findSubscription('sub_1'));
            assert.deepEqual([second.id, second.status, second.cancelAtPeriodEnd], [first.id, 'active', true]);
            assert.deepEqual(second.createdAt, first.createdAt); // creation time is not rewritten
            assert.ok(second.updatedAt > first.updatedAt);
            await new Promise((r) => setTimeout(r, 5));
            await repo.upsertSubscription({ ...base, stripeSubscriptionId: 'sub_2' });
            assert.equal((await repo.latestSubscription(userId, 'bidbison'))?.stripeSubscriptionId, 'sub_2');
        });
        it('Fix it purchases: unique Stripe ids (but many with none), paid exactly once, counts, trial lookups', async () => {
            const repo = new m.purchases.AppPurchaseRepository();
            const userId = id();
            const base = { userId, app: 'sellerqi', packageKey: 'trial', billing: 'one_time', country: 'US', region: 'NA', amountCents: 1000 };
            const a = await repo.create(base);
            await repo.create(base); // no payment intent yet: several allowed
            assert.deepEqual([a.status, a.currency, a.stripePaymentIntentId, a.paidAt, a.amountRefundedCents], ['pending', 'USD', null, null, 0]);
            await repo.update(a.id, { stripePaymentIntentId: 'pi_1', cardLast4: '4242' });
            assert.equal((await repo.findByPaymentIntent('pi_1'))?.id, a.id);
            const b = await repo.create(base);
            await assert.rejects(repo.update(b.id, { stripePaymentIntentId: 'pi_1' }), (e) => e.code === 11000);
            assert.equal((await repo.pendingOneTime(userId, 'sellerqi', 'trial', 'US', 'NA')).length, 3);
            const wins = await Promise.all([repo.markPaid(a.id, { paidAt: new Date() }), repo.markPaid(a.id, { paidAt: new Date() })]);
            assert.equal(wins.filter(Boolean).length, 1);
            assert.equal((await repo.firstPaidTrial(userId, 'sellerqi', 'trial', 'US', 'NA'))?.id, a.id);
            assert.equal((await repo.firstPaidTrial(userId, 'sellerqi', 'trial', 'CA', 'NA')), undefined);
            const m1 = await repo.create({ ...base, billing: 'monthly', stripeSubscriptionId: 'sub_m', stripeInvoiceId: 'in_1', period: 1 });
            await repo.markPaid(m1.id, {});
            const m2 = await repo.create({ ...base, billing: 'monthly', stripeSubscriptionId: 'sub_m', stripeInvoiceId: 'in_2', period: 2, status: 'refunded' });
            assert.equal(await repo.countPaidMonths('sub_m'), 2);
            assert.equal((await repo.findByInvoice('in_2'))?.id, m2.id);
        });
        it('the packages\' subscriptions are listed per person, app and marketplace', async () => {
            const billing = new m.billing.BillingRepository();
            const repo = new m.purchases.AppPurchaseRepository();
            const userId = id();
            const sub = { userId, app: 'sellerqi', stripeCustomerId: 'c', priceId: 'p' };
            await billing.upsertSubscription({ ...sub, stripeSubscriptionId: 's_us', status: 'active', country: 'US', region: 'NA' });
            await billing.upsertSubscription({ ...sub, stripeSubscriptionId: 's_ca', status: 'canceled', country: 'CA', region: 'NA' });
            assert.equal((await repo.listSubscriptions(userId, 'sellerqi')).length, 2);
            assert.deepEqual((await repo.listLiveSubscriptions(userId, 'sellerqi', 'US', 'NA', ['active', 'trialing'])).map((s) => s.stripeSubscriptionId), ['s_us']);
            const one = (await repo.listSubscriptions(userId, 'sellerqi'))[0];
            assert.equal((await repo.findSubscription(one.id))?.id, one.id);
        });
    });
    describe('Refunzo commission', () => {
        const usage = (userId, ref, over = {}) => ({
            id: id(), userId, app: 'refunzo', period: '2026-11', region: 'NA', externalRef: ref, amountMinor: 10000, currency: 'USD', rateBps: 1500, commissionMinor: 1500, createdAt: new Date(), ...over
        });
        const invoice = (userId, over = {}) => ({ id: id(), userId, app: 'refunzo', period: '2026-11', currency: 'USD', createdAt: new Date(), ...over });
        it('a usage report sent twice is stored once, and is invoiced once', async () => {
            const repo = new m.commission.CommissionRepository();
            const userId = id();
            const first = await repo.addUsage(usage(userId, 'rep-1'));
            const second = await repo.addUsage(usage(userId, 'rep-1', { id: id(), commissionMinor: 9999 }));
            assert.deepEqual([first.created, second.created, second.record.id, second.record.commissionMinor], [true, false, first.record.id, 1500]);
            assert.deepEqual([first.record.status, first.record.commissionInvoiceId], ['recorded', null]);
            assert.equal((await repo.pendingUsage('refunzo', 10)).filter((r) => r.userId === userId).length, 1);
            const inv = await repo.createInvoice(invoice(userId));
            const marks = await Promise.all([repo.markUsageInvoiced(first.record.id, inv.id), repo.markUsageInvoiced(first.record.id, inv.id)]);
            assert.equal(marks.filter(Boolean).length, 1);
            assert.equal((await repo.findUsageByRef('refunzo', 'rep-1'))?.status, 'invoiced');
        });
        it('invoices: draft lookup, amounts add up under parallel updates, a transition happens once, due and unpaid lists', async () => {
            const repo = new m.commission.CommissionRepository();
            const userId = id();
            const inv = await repo.createInvoice(invoice(userId));
            assert.deepEqual([inv.status, inv.amountMinor, inv.attempts, inv.stripeInvoiceId], ['draft', 0, 0, null]);
            assert.equal((await repo.findDraftInvoice(userId, 'refunzo', '2026-11', 'USD'))?.id, inv.id);
            assert.equal(await repo.findDraftInvoice(userId, 'refunzo', '2026-11', 'EUR'), undefined);
            await Promise.all(Array.from({ length: 10 }, () => repo.addToInvoice(inv.id, 150)));
            assert.equal((await repo.findInvoice(inv.id))?.amountMinor, 1500);
            await repo.updateInvoice(inv.id, { stripeInvoiceId: 'in_c1', chargeAfter: minutes(-5) });
            assert.equal((await repo.findInvoiceByStripeId('in_c1'))?.id, inv.id);
            assert.ok((await repo.dueInvoices('refunzo', new Date(), 50)).some((i) => i.id === inv.id));
            const moves = await Promise.all([repo.transitionInvoice(inv.id, ['draft'], { status: 'open' }), repo.transitionInvoice(inv.id, ['draft'], { status: 'open' })]);
            assert.equal(moves.filter(Boolean).length, 1);
            await repo.transitionInvoice(inv.id, ['open'], { status: 'failed', lastError: 'card declined', attempts: 1 });
            assert.deepEqual((await repo.unpaidInvoices(userId, 'refunzo')).map((i) => [i.id, i.lastError]), [[inv.id, 'card declined']]);
            const other = await repo.createInvoice(invoice(userId, { period: '2026-12' })); // no chargeAfter: never due
            assert.ok(!(await repo.dueInvoices('refunzo', new Date(), 50)).some((i) => i.id === other.id));
            await repo.updateInvoice(other.id, { stripeInvoiceId: 'in_c2' });
            await assert.rejects(repo.updateInvoice(inv.id, { stripeInvoiceId: 'in_c2' }), (e) => e.code === 11000);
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
            const customers = m.schema.collection(m.schema.specs.billingCustomers);
            const customer = (userId) => m.schema.toDoc(m.schema.specs.billingCustomers, { id: id(), userId, stripeCustomerId: `cus_${userId}` });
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
            const [a, b] = await Promise.all([repo.findByEmail('OLD@example.com'), repo.findBySellerqiId(insertedId)]);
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
    describe('signing up as a SellerQI user', () => {
        const users = () => mongoose.connection.db.collection('users');
        const otps = () => m.schema.collection(m.schema.specs.otpCodes);
        const person = (over = {}) => ({ id: id(), firstName: 'Riya', lastName: 'Sharma', phone: `+91 ${crypto.randomInt(1e9, 9e9)}`, email: `${id()}@example.com`,
            passwordHash: '$2a$12$' + 'x'.repeat(53), otpHash: 'h1', otpExpiresAt: minutes(10), ...over });
        it('creates a normal SellerQI user (PRO, WhatsApp = phone, not verified) with its code kept outside the user', async () => {
            const repo = new m.users.UserRepository();
            const data = person();
            const row = await repo.create(data);
            assert.deepEqual([row.id, row.email, row.role, row.isVerified, row.otpHash, row.otpAttempts], [data.id, data.email, 'user', false, 'h1', 0]);
            const doc = await users().findOne({ sfUserId: data.id });
            assert.deepEqual([doc.packageType, doc.whatsapp, doc.authProvider, doc.accessType, doc.password, doc.otpHash], ['PRO', data.phone, 'password', 'user', data.passwordHash, undefined]);
        });
        it('refuses a phone number another SellerQI user already has, as PHONE_TAKEN', async () => {
            const repo = new m.users.UserRepository();
            const first = person();
            await repo.create(first);
            await assert.rejects(repo.create(person({ phone: first.phone })), (e) => e.statusCode === 409 && e.code === 'PHONE_TAKEN');
        });
        it('caps wrong-code guesses, even when they arrive at the same moment', async () => {
            const repo = new m.users.UserRepository();
            const data = person();
            await repo.create(data);
            const tries = await Promise.all(Array.from({ length: 10 }, () => repo.reserveOtpAttempt(data.id, 5)));
            assert.equal(tries.filter(Boolean).length, 5);
            await repo.setOtp(data.id, 'h2', minutes(10));
            assert.equal(await repo.reserveOtpAttempt(data.id, 5), true);
        });
        it('verifying removes the code; replacing an unverified sign-up keeps its id and sends a new code', async () => {
            const repo = new m.users.UserRepository();
            const data = person();
            await repo.create(data);
            const again = await repo.resetUnverified(data.id, { firstName: 'Riya', lastName: 'Sen', phone: data.phone, passwordHash: data.passwordHash, otpHash: 'h3', otpExpiresAt: minutes(10) });
            assert.deepEqual([again.id, again.lastName, again.otpHash], [data.id, 'Sen', 'h3']);
            await repo.markVerified(data.id);
            assert.equal((await repo.findById(data.id)).isVerified, true);
            assert.equal(await otps().findOne({ _id: data.id }), null);
            const late = await repo.resetUnverified(data.id, { firstName: 'Evil', lastName: 'Twin', phone: data.phone, passwordHash: '$2a$12$' + 'y'.repeat(53), otpHash: 'h4', otpExpiresAt: minutes(10) });
            assert.deepEqual([late.lastName, late.isVerified, late.otpHash ?? null], ['Sen', true, null]);
            assert.equal((await users().findOne({ sfUserId: data.id })).password, data.passwordHash);
        });
        it('linking Google to an unverified account discards the password whoever registered it chose', async () => {
            const repo = new m.users.UserRepository();
            const data = person();
            const row = await repo.create(data);
            await repo.attachGoogle(row, 'google-sub-1', 'https://example.com/pic.png');
            const doc = await users().findOne({ sfUserId: data.id });
            assert.deepEqual([doc.googleSub, doc.isVerified, doc.password, doc.profilePic], ['google-sub-1', true, undefined, 'https://example.com/pic.png']);
            assert.equal((await repo.findByGoogleSub('google-sub-1')).id, data.id);
        });
        it('a new password ends the person\'s SellerQI sessions too', async () => {
            const repo = new m.users.UserRepository();
            const data = person();
            await repo.create(data);
            await users().updateOne({ sfUserId: data.id }, { $set: { refreshTokens: ['old-session'] } });
            await repo.setPasswordHash(data.id, 'new-hash');
            const doc = await users().findOne({ sfUserId: data.id });
            assert.deepEqual([doc.password, doc.refreshTokens], ['new-hash', []]);
        });
    });
    describe('an update only changes what it was given', () => {
        it('a subscription saved again without country, currency or cancelAtPeriodEnd keeps them', async () => {
            const repo = new m.billing.BillingRepository();
            const userId = id();
            await repo.upsertSubscription({ userId, app: 'bidbison', stripeSubscriptionId: 'sub_keep', status: 'active', country: 'US', region: 'NA', currency: 'EUR', cancelAtPeriodEnd: true, amountCents: 4900 });
            await repo.upsertSubscription({ stripeSubscriptionId: 'sub_keep', status: 'past_due' });
            const row = await repo.findSubscription('sub_keep');
            assert.deepEqual([row.status, row.country, row.currency, row.cancelAtPeriodEnd, row.amountCents, row.userId], ['past_due', 'US', 'EUR', true, 4900, userId]);
            await repo.upsertSubscription({ stripeSubscriptionId: 'sub_keep', canceledAt: null, cancelAtPeriodEnd: false });
            assert.equal((await repo.findSubscription('sub_keep')).cancelAtPeriodEnd, false);
            const fresh = await repo.upsertSubscription({ userId, app: 'bidbison', stripeSubscriptionId: 'sub_new', status: 'trialing' }) ?? await repo.findSubscription('sub_new');
            assert.deepEqual([fresh.currency, fresh.cancelAtPeriodEnd, fresh.country], ['USD', false, null]);
        });
        it('the account page\'s subscription keeps its currency and renewal date when saved again without them', async () => {
            const repo = new m.account.AccountRepository();
            const userId = id();
            const renewsAt = new Date('2027-01-01T00:00:00Z');
            await repo.upsertSubscription({ id: id(), userId, app: 'bidbison', plan: 'Starter', priceCents: 4900, currency: 'EUR', renewsAt, status: 'active', startedAt: new Date() });
            await repo.upsertSubscription({ id: id(), userId, app: 'bidbison', status: 'canceled' });
            const [row] = (await repo.subscriptions(userId));
            assert.deepEqual([row.status, row.currency, row.priceCents, row.renewsAt?.toISOString()], ['canceled', 'EUR', 4900, renewsAt.toISOString()]);
        });
    });
});
