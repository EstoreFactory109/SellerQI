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
    };
}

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
