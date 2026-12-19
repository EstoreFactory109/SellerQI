// The one-time move of BidBison customers onto the eStore Factory sign-in, against a real MongoDB (in memory) and a
// fake BidBison. Each test is skipped when there is no mongod to start.
require('../helpers/platformSetup.js');
jest.mock('../../Services/Email/SendOtp.js', () => ({ sendEmail: jest.fn(async () => true) }));
jest.mock('../../Services/Email/SendEmailOnRegistered.js', () => ({ sendRegisteredEmail: jest.fn(async () => true) }));
jest.mock('../../Services/BackgroundJobs/UserSchedulingService.js', () => ({ UserSchedulingService: { initializeUserSchedule: jest.fn(async () => true) } }));
jest.mock('../../Services/Email/SendResetLink.js', () => ({ sendEmailResetLink: jest.fn(async () => true) }));

const assert = require('assert/strict');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const UserModel = require('../../models/user-auth/userModel.js');
const AppAccount = require('../../models/platform/AppAccountModel.js');
const { loginUser } = require('../../controllers/user-auth/UserController.js');
const { moveBidBisonAccounts, bidbisonMoveClient, namesOf } = require('../../scripts/migrations/linkBidBisonAccounts.js');
const MovedConnection = require('../../models/platform/MovedConnectionModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const movedDashboard = require('../../Services/Platform/MovedDashboardAccess.js');
const IntegrationOutbox = require('../../models/platform/IntegrationOutboxModel.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });

const fakeRes = () => {
    const res = { statusCode: 200, body: undefined, cookies: {} };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    res.cookie = (name, value, options) => { res.cookies[name] = { value, options }; return res; };
    res.clearCookie = () => res;
    return res;
};
const call = (handler, req) => new Promise((resolve, reject) => {
    const res = fakeRes();
    const json = res.json;
    res.json = (body) => { json(body); resolve(res); return res; };
    handler({ headers: {}, cookies: {}, ip: '127.0.0.1', get: () => undefined, ...req }, res, (err) => (err ? reject(err) : resolve(res)));
});

/** A fake BidBison: its accounts, and the links it was told. */
function fakeBidBison(accounts) {
    const links = new Map(accounts.filter((a) => a.sfUserId).map((a) => [a.appUserRef, a.sfUserId]));
    return {
        links,
        async exportPage(afterId) {
            const page = accounts.filter((a) => Number(a.appUserRef) > afterId).slice(0, 2)
                .map((a) => ({ ...a, sfUserId: links.get(a.appUserRef) ?? null }));
            return { accounts: page, nextAfterId: page.length === 2 ? Number(page[1].appUserRef) : null };
        },
        async link({ appUserRef, email, sfUserId }) {
            const a = accounts.find((x) => x.appUserRef === appUserRef);
            if (!a) return { ok: false, status: 404, message: 'No such account' };
            if (a.email !== email) return { ok: false, status: 409, message: 'The email does not match this account' };
            const held = links.get(appUserRef);
            if (held && held !== sfUserId) return { ok: false, status: 409, message: 'linked to another person' };
            links.set(appUserRef, sfUserId);
            return { ok: true };
        },
        async connections({ appUserRef, sfUserId }) {
            const a = accounts.find((x) => x.appUserRef === appUserRef);
            if (!a || links.get(appUserRef) !== sfUserId) throw new Error('BidBison connections refused: HTTP 404');
            if (a.connectionsFail) throw new Error('BidBison connections refused: HTTP 500');
            return a.connections ?? { spApi: [], ads: [] };
        },
    };
}

/** BidBison's answer for a US + Canada seller: Seller Central on both (made with BidBison's client), Ads on the US. */
const amazonConnections = () => ({
    spApi: [
        { marketplaceId: 'ATVPDKIKX0DER', countryCode: 'US', sellingPartnerId: 'A1SELLER', sellerName: 'Sam Co', refreshToken: 'Atzr|bb-sp-us', credentials: 'bidbison', isPrimary: true, needsReconnect: false },
        { marketplaceId: 'A2EUQ1WTGCTBG2', countryCode: 'CA', sellingPartnerId: 'A1SELLER', sellerName: 'Sam Co', refreshToken: 'Atzr|bb-sp-us', credentials: 'bidbison', isPrimary: false, needsReconnect: false },
    ],
    ads: [
        { marketplaceId: 'ATVPDKIKX0DER', countryCode: 'US', profileId: '111', currencyCode: 'USD', timezone: 'America/Los_Angeles', accountInfoId: 'A1SELLER', accountName: 'Sam Co', accountType: 'seller', refreshToken: 'Atzr|bb-ads', needsReconnect: false },
    ],
});

const bb = (ref, email, over = {}) => ({
    appUserRef: String(ref), email, name: 'Sam Lee', firstName: '', lastName: '', countryCode: 'US',
    passwordHash: bcrypt.hashSync('BidBison1!', 4).replace(/^\$2a\$/, '$2b$'), userType: 3, sfUserId: null,
    billingOwner: null, stripeStatus: 'active', paysBidBison: true, ...over,
});

describe('BidBison move to the eStore Factory sign-in', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('bb_move_test'));
            ready = true;
        } catch (error) {
            console.warn(`SKIPPING BidBison move tests: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    }, 120000);
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });
    beforeEach(async () => {
        if (!ready) return;
        await UserModel.deleteMany({});
        await AppAccount.deleteMany({});
        await MovedConnection.deleteMany({});
        await Seller.deleteMany({});
        await RegionGrant.deleteMany({});
        await IntegrationOutbox.deleteMany({});
    });

    it('preview writes nothing and says what would happen', async () => {
        const client = fakeBidBison([bb(1, 'new@example.com'), bb(2, 'had@example.com', { paysBidBison: false })]);
        await UserModel.create({ firstName: 'Had', lastName: 'Account', phone: '+15550000001', whatsapp: '+15550000001', email: 'had@example.com', isVerified: true, allTermsAndConditionsAgreed: true });
        const report = await moveBidBisonAccounts({ client });
        assert.deepEqual(report.created, ['new@example.com']);
        assert.deepEqual(report.linkedExisting, ['had@example.com']);
        assert.deepEqual(report.paysBidBison, ['new@example.com']);
        assert.equal(await UserModel.countDocuments({}), 1);
        assert.equal(await AppAccount.countDocuments({}), 0);
        assert.equal(client.links.size, 0);
    });

    it('creates the account with the BidBison password, links it, and BidBison opens at once', async () => {
        const client = fakeBidBison([bb(7, 'sam@example.com')]);
        const report = await moveBidBisonAccounts({ client, apply: true });
        assert.deepEqual(report.created, ['sam@example.com']);
        const user = await UserModel.findOne({ email: 'sam@example.com' }).lean();
        assert.equal(user.firstName, 'Sam');
        assert.equal(user.lastName, 'Lee');
        assert.equal(user.movedFrom, 'bidbison');
        assert.equal(user.needsPhoneUpdate, true);
        assert.equal(client.links.get('7'), user.sfUserId);
        const app = await AppAccount.findOne({ userId: user._id, app: 'bidbison' }).lean();
        assert.equal(app.status, 'ready');
        assert.equal(app.appUserRef, '7');
        assert.ok(app.dataReadyAt);

        const res = await call(loginUser, { body: { email: 'sam@example.com', password: 'BidBison1!' } });
        assert.equal(res.statusCode, 200);
        const wrong = await call(loginUser, { body: { email: 'sam@example.com', password: 'nope-nope' } }).catch((e) => e);
        assert.notEqual(wrong?.statusCode, 200);
    });

    it('a second run changes nothing', async () => {
        const client = fakeBidBison([bb(7, 'sam@example.com'), bb(8, 'kim@example.com', { userType: 2, name: 'Kim' })]);
        await moveBidBisonAccounts({ client, apply: true });
        const again = await moveBidBisonAccounts({ client, apply: true });
        assert.deepEqual(again.created, []);
        assert.deepEqual(again.already.sort(), ['kim@example.com', 'sam@example.com']);
        assert.equal(await UserModel.countDocuments({}), 2);
        assert.equal(await AppAccount.countDocuments({}), 2);
    });

    it('keeps an existing SellerQI account as it is and only links it; skips staff', async () => {
        await UserModel.create({ firstName: 'Had', lastName: 'Account', phone: '+15550000001', whatsapp: '+15550000001', email: 'had@example.com', isVerified: true, allTermsAndConditionsAgreed: true, authProvider: 'google' });
        await UserModel.create({ firstName: 'Ad', lastName: 'Min', phone: '+15550000002', whatsapp: '+15550000002', email: 'boss@example.com', isVerified: true, allTermsAndConditionsAgreed: true, accessType: 'superAdmin' });
        const client = fakeBidBison([bb(3, 'had@example.com'), bb(4, 'boss@example.com')]);
        const report = await moveBidBisonAccounts({ client, apply: true });
        assert.deepEqual(report.linkedExisting, ['had@example.com']);
        assert.deepEqual(report.skippedStaff, ['boss@example.com (superAdmin)']);
        const had = await UserModel.findOne({ email: 'had@example.com' }).lean();
        assert.equal(had.authProvider, 'google');
        assert.ok(had.sfUserId);
        assert.equal(client.links.get('3'), had.sfUserId);
        assert.equal(client.links.has('4'), false);
    });

    it('when BidBison refuses the link, the new account is taken back and listed', async () => {
        const client = fakeBidBison([bb(9, 'x@example.com')]);
        client.link = async () => ({ ok: false, status: 409, message: 'linked to another person' });
        const report = await moveBidBisonAccounts({ client, apply: true });
        assert.deepEqual(report.clashes, ['x@example.com (linked to another person)']);
        assert.equal(await UserModel.countDocuments({ email: 'x@example.com' }), 0);
    });

    it('one failing account does not stop the run', async () => {
        const client = fakeBidBison([bb(1, 'a@example.com', { passwordHash: 'md5stuff' }), bb(2, 'b@example.com')]);
        const report = await moveBidBisonAccounts({ client, apply: true });
        assert.equal(report.failed.length, 1);
        assert.deepEqual(report.created, ['b@example.com']);
    });
    it('copies Amazon connections with the move, and starts nothing', async () => {
        const client = fakeBidBison([
            bb(1, 'sam@example.com', { connections: amazonConnections() }),
            bb(2, 'none@example.com'),
            bb(3, 'own@example.com', { connections: amazonConnections() }),
            bb(4, 'broken@example.com', { connectionsFail: true }),
        ]);
        const own = await UserModel.create({ firstName: 'Own', lastName: 'Account', phone: '+15550000003', whatsapp: '+15550000003', email: 'own@example.com', isVerified: true, allTermsAndConditionsAgreed: true });
        await Seller.create({ User: own._id, selling_partner_id: 'own-sp', sellerAccount: [{ selling_partner_id: 'own-sp-us', country: 'US', region: 'NA', spiRefreshToken: 'Atzr|own' }] });

        const report = await moveBidBisonAccounts({ client, apply: true });
        assert.deepEqual(report.connectionsCopied, ['sam@example.com']);
        assert.deepEqual(report.connectionsNone, ['none@example.com']);
        assert.deepEqual(report.connectionsOwn, ['own@example.com']);
        assert.equal(report.connectionsFailed.length, 1);
        assert.match(report.connectionsFailed[0], /^broken@example.com \(BidBison connections refused: HTTP 500\)$/);
        assert.equal(report.created.length, 3); // a copy that failed does not undo the move

        const sam = await UserModel.findOne({ email: 'sam@example.com' }).lean();
        const held = await MovedConnection.findOne({ userId: sam._id }).select('+marketplaces').lean();
        assert.equal(held.status, 'offered');
        assert.deepEqual(held.summary.map((m) => [m.country, m.region, m.primary, m.ads]), [['US', 'NA', true, true], ['CA', 'NA', false, false]]);
        assert.equal(held.marketplaces[0].spApiCredentials, 'bidbison');
        // Nothing SellerQI fetches from: no seller document, no region grant.
        assert.equal(await Seller.countDocuments({ User: sam._id }), 0);
        assert.equal(await RegionGrant.countDocuments({ User: sam._id }), 0);
        // The offer never shows tokens.
        const offer = await movedDashboard.offerFor(sam._id);
        assert.equal(offer.offer, true);
        assert.equal(JSON.stringify(offer).includes('Atzr'), false);

        // Run again: still one copy.
        await moveBidBisonAccounts({ client, apply: true });
        assert.equal(await MovedConnection.countDocuments({ userId: sam._id }), 1);
    });

    it('on yes, writes the connections where SellerQI reads them and starts the first fetch', async () => {
        process.env.BIDBISON_SPAPI_CLIENT_ID = 'bb-client';
        process.env.BIDBISON_SPAPI_CLIENT_SECRET = 'bb-secret';
        const client = fakeBidBison([bb(1, 'sam@example.com', { connections: amazonConnections() })]);
        await moveBidBisonAccounts({ client, apply: true });
        const sam = await UserModel.findOne({ email: 'sam@example.com' }).lean();
        const startFetches = jest.fn(async () => ({ started: ['US', 'CA'] }));
        const updateUserSellerAccounts = jest.fn(async () => undefined);
        const onboarding = { ...require('../../Services/Onboarding/multiMarketplaceOnboarding.js'), startFetches };
        // A live Pro plan: eStore Factory serves the person where the connection allows.
        await UserModel.updateOne({ _id: sam._id }, { $set: { isVerified: true, packageType: 'PRO', subscriptionStatus: 'active' } });

        const out = await movedDashboard.accept(sam._id, { onboarding, scheduling: { updateUserSellerAccounts } });
        assert.deepEqual(out.connected, ['US', 'CA']);
        // BidBison is told to keep fetching (working Ads connection); Refunzo is not: the Seller Central token is
        // BidBison's own client, which Refunzo cannot renew.
        const served = await IntegrationOutbox.find({ userId: sam._id, type: 'account.served' }).lean();
        assert.deepEqual(served.map((r) => [r.app, r.data.served]), [['bidbison', true]]);
        assert.deepEqual(out.started, ['US', 'CA']);
        assert.equal(startFetches.mock.calls[0][0].scope, 'all');
        assert.equal(updateUserSellerAccounts.mock.calls.length, 1);

        const seller = await Seller.findOne({ User: sam._id }).lean();
        const us = seller.sellerAccount.find((a) => a.country === 'US');
        const ca = seller.sellerAccount.find((a) => a.country === 'CA');
        assert.equal(us.spiRefreshToken, 'Atzr|bb-sp-us');
        assert.equal(us.spApiCredentials, 'bidbison');
        assert.equal(us.adsRefreshToken, 'Atzr|bb-ads');
        assert.equal(us.ProfileId, '111');
        assert.equal(us.countryCode, 'USD');
        assert.equal(ca.adsRefreshToken, undefined);
        const grant = await RegionGrant.findOne({ User: sam._id, region: 'NA' }).select('+spiRefreshToken +adsRefreshToken').lean();
        assert.equal(grant.primaryCountry, 'US');
        assert.equal(grant.spApiCredentials, 'bidbison');
        assert.equal(grant.adsProfiles[0].profileId, '111');

        // The copy's tokens are gone; the offer is over; asking again changes nothing.
        const held = await MovedConnection.findOne({ userId: sam._id }).select('+marketplaces').lean();
        assert.equal(held.status, 'accepted');
        assert.equal(held.marketplaces.length, 0);
        assert.equal((await movedDashboard.offerFor(sam._id)).offer, false);
        const again = await movedDashboard.accept(sam._id, { onboarding, scheduling: { updateUserSellerAccounts } });
        assert.equal(again.status, 'accepted');
        assert.equal(startFetches.mock.calls.length, 2); // asking again only restarts a first fetch that is not running
        assert.equal((await Seller.findOne({ User: sam._id }).lean()).sellerAccount.length, 2);
    });

    it('will not turn the dashboard on without BidBison\'s client set, and keeps the offer', async () => {
        delete process.env.BIDBISON_SPAPI_CLIENT_ID;
        const client = fakeBidBison([bb(1, 'sam@example.com', { connections: amazonConnections() })]);
        await moveBidBisonAccounts({ client, apply: true });
        const sam = await UserModel.findOne({ email: 'sam@example.com' }).lean();
        await assert.rejects(movedDashboard.accept(sam._id, { scheduling: { updateUserSellerAccounts: jest.fn() } }), (e) => e.statusCode === 503);
        assert.equal((await movedDashboard.offerFor(sam._id)).offer, true);
        assert.equal(await Seller.countDocuments({ User: sam._id }), 0);
    });

    it('does not offer a copied connection that no longer works in Refunzo: the page asks to connect Amazon', async () => {
        const client = fakeBidBison([bb(1, 'sam@example.com', { connections: amazonConnections() })]);
        await moveBidBisonAccounts({ client, apply: true });
        const sam = await UserModel.findOne({ email: 'sam@example.com' }).lean();
        assert.deepEqual(await movedDashboard.offerFor(sam._id, { refunzoCopyBroken: async () => true }), { offer: false, status: 'reconnect', marketplaces: [] });
        assert.equal((await movedDashboard.offerFor(sam._id, { refunzoCopyBroken: async () => false })).offer, true);
        // someone not moved from Refunzo is never checked there
        assert.equal(await movedDashboard.refunzoCopyBroken(sam._id), false);
    });

    it('a person who never had an offer gets none, and yes is refused', async () => {
        const user = await UserModel.create({ firstName: 'No', lastName: 'Offer', phone: '+15550000009', whatsapp: '+15550000009', email: 'no@example.com', isVerified: true, allTermsAndConditionsAgreed: true });
        assert.deepEqual(await movedDashboard.offerFor(user._id), { offer: false, status: null, marketplaces: [] });
        await assert.rejects(movedDashboard.accept(user._id), (e) => e.statusCode === 404);
    });
});

describe('BidBison move helpers', () => {
    global.it('builds names that fit the model', () => {
        assert.deepEqual(namesOf({ firstName: 'Ana', lastName: 'Ruiz', name: 'x', email: 'a@x.com' }), { firstName: 'Ana', lastName: 'Ruiz' });
        assert.deepEqual(namesOf({ name: 'Madonna', email: 'm@x.com' }), { firstName: 'Madonna', lastName: '--' });
        assert.deepEqual(namesOf({ name: '', email: 'jo.smith@x.com' }), { firstName: 'jo smith', lastName: '--' });
        assert.deepEqual(namesOf({ name: 'J', email: 'j@x.com' }), { firstName: 'Customer', lastName: '--' });
    });

    global.it('the client signs each call with the scope it needs and never follows a redirect', async () => {
        const calls = [];
        const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ data: { accounts: [], nextAfterId: null } }) }; };
        const client = bidbisonMoveClient({ internalUrl: 'http://bb/internal/v1', mintToken: (app, scopes) => `${app}:${scopes.join(',')}`, fetchImpl });
        await client.exportPage(0);
        await client.link({ appUserRef: '1', email: 'a@x.com', sfUserId: 'u' });
        assert.equal(calls[0].url, 'http://bb/internal/v1/accounts/export');
        assert.equal(calls[0].init.headers.authorization, 'Bearer bidbison:accounts:export');
        assert.equal(calls[1].init.headers.authorization, 'Bearer bidbison:accounts:write');
        assert.equal(calls[0].init.redirect, 'error');
    });

});

describe('toMarketplaces (BidBison connections in SellerQI\'s shape)', () => {
    global.it('keeps marketplaces with Seller Central, joins their Ads profile and names one main marketplace', () => {
        const { marketplaces, skipped } = movedDashboard.toMarketplaces({
            spApi: [
                { marketplaceId: 'A1F83G8C2ARO7P', refreshToken: 'Atzr|uk', credentials: 'new', isPrimary: false },
                { marketplaceId: 'A1PA6795UKMFR9', refreshToken: 'Atzr|de', credentials: 'weird', isPrimary: false, needsReconnect: true },
                { marketplaceId: 'NOT-A-MARKETPLACE', refreshToken: 'Atzr|x' },
                { marketplaceId: 'A1F83G8C2ARO7P', refreshToken: 'Atzr|uk-again' },
            ],
            ads: [
                { marketplaceId: 'A1F83G8C2ARO7P', profileId: 9, countryCode: 'GB', currencyCode: 'GBP', refreshToken: 'Atzr|ads' },
                { marketplaceId: 'ATVPDKIKX0DER', profileId: '1', refreshToken: 'Atzr|ads-us' },
            ],
        });
        assert.deepEqual(marketplaces.map((m) => [m.country, m.region, m.primary, m.spApiCredentials, m.spNeedsReconnect, m.adsProfile?.countryCode ?? null]),
            [['UK', 'EU', true, 'new', false, 'UK'], ['DE', 'EU', false, 'bidbison', true, null]]);
        assert.deepEqual(skipped, [
            { country: 'NOT-A-MARKETPLACE', reason: 'marketplace not supported here' },
            { country: 'US', reason: 'Amazon Ads without Seller Central' },
        ]);
    });
});
