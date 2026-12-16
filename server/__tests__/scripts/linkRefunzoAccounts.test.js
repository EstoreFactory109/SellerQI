// The one-time move of Refunzo customers onto the eStore Factory sign-in, against a real MongoDB (in memory) and a
// fake Refunzo. Each test is skipped when there is no mongod to start.
require('../helpers/platformSetup.js');
jest.mock('../../Services/Email/SendOtp.js', () => ({ sendEmail: jest.fn(async () => true) }));
jest.mock('../../Services/Email/SendEmailOnRegistered.js', () => ({ sendRegisteredEmail: jest.fn(async () => true) }));
jest.mock('../../Services/BackgroundJobs/UserSchedulingService.js', () => ({ UserSchedulingService: { initializeUserSchedule: jest.fn(async () => true) } }));
jest.mock('../../Services/Email/SendResetLink.js', () => ({ sendEmailResetLink: jest.fn(async () => true) }));

const assert = require('assert/strict');
const argon2 = require('@node-rs/argon2');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const UserModel = require('../../models/user-auth/userModel.js');
const AppAccount = require('../../models/platform/AppAccountModel.js');
const MovedConnection = require('../../models/platform/MovedConnectionModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const { loginUser } = require('../../controllers/user-auth/UserController.js');
const { moveRefunzoAccounts, refunzoMoveClient } = require('../../scripts/migrations/linkRefunzoAccounts.js');
const { placeholderPhones } = require('../../scripts/migrations/lib/appMove.js');

let replset;
let ready = false;
let hash;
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

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A fake Refunzo: its customers (paged by id), and the links it was told. */
function fakeRefunzo(accounts) {
    const links = new Map(accounts.filter((a) => a.sfUserId).map((a) => [a.id, a.sfUserId]));
    return {
        links,
        asked: [],
        async exportPage(afterId) {
            const page = accounts.filter((a) => a.id > afterId).slice(0, 2).map((a) => ({ ...a, sfUserId: links.get(a.id) ?? null }));
            return { accounts: page, nextAfterId: page.length === 2 ? page[1].id : null };
        },
        async link({ appUserRef, email, sfUserId }) {
            const a = accounts.find((x) => x.id === appUserRef);
            if (!a) return { ok: false, status: 404, message: 'No such person' };
            if (a.email !== email) return { ok: false, status: 409, message: 'The e-mail does not match' };
            const held = links.get(appUserRef);
            if (held && held !== sfUserId) return { ok: false, status: 409, message: 'linked to another person' };
            links.set(appUserRef, sfUserId);
            return { ok: true };
        },
        async connections({ appUserRef, sfUserId }) {
            this.asked.push(appUserRef);
            const a = accounts.find((x) => x.id === appUserRef);
            if (!a || links.get(appUserRef) !== sfUserId) throw new Error('Refunzo connections refused: HTTP 404');
            return a.connections ?? { spApi: [], ads: [] };
        },
    };
}

const usConnection = () => ({
    spApi: [{ marketplaceId: 'ATVPDKIKX0DER', sellingPartnerId: 'A1SELLER', sellerName: 'Rae Co', refreshToken: 'Atzr|rf-us', credentials: 'new', isPrimary: true, needsReconnect: false }],
    ads: [],
});

const rf = (n, email, over = {}) => ({ id: ID(n), email, name: 'Rae Moss', countryCode: 'US', mobile: '5551234', sfUserId: null, passwordHash: hash, ...over });

describe('Refunzo move to the eStore Factory sign-in', () => {
    beforeAll(async () => {
        hash = await argon2.hash('Refunzo1!');
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('rf_move_test'));
            ready = true;
        } catch (error) {
            console.warn(`SKIPPING Refunzo move tests: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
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
    });

    it('preview writes nothing and says what would happen', async () => {
        const client = fakeRefunzo([rf(1, 'new@example.com'), rf(2, 'old@example.com', { passwordHash: null })]);
        const report = await moveRefunzoAccounts({ client });
        assert.deepEqual(report.created, ['new@example.com']);
        assert.equal(report.noPassword.length, 1);
        assert.match(report.noPassword[0], /^old@example\.com \(.*Forgot password/);
        assert.equal(await UserModel.countDocuments({}), 0);
        assert.equal(client.links.size, 0);
    });

    it('creates the account with the Refunzo password, links it, Refunzo opens at once, and the password is re-saved as bcrypt', async () => {
        const client = fakeRefunzo([rf(7, 'rae@example.com', { connections: usConnection() })]);
        const report = await moveRefunzoAccounts({ client, apply: true });
        assert.deepEqual(report.created, ['rae@example.com']);
        assert.deepEqual(report.connectionsCopied, ['rae@example.com']);
        const user = await UserModel.findOne({ email: 'rae@example.com' }).lean();
        assert.equal(user.firstName, 'Rae');
        assert.equal(user.movedFrom, 'refunzo');
        assert.equal(user.needsPhoneUpdate, true);
        assert.deepEqual({ phone: user.phone, whatsapp: user.whatsapp }, placeholderPhones(ID(7), 'refunzo'));
        assert.equal(client.links.get(ID(7)), user.sfUserId);
        const app = await AppAccount.findOne({ userId: user._id, app: 'refunzo' }).lean();
        assert.equal(app.status, 'ready');
        assert.equal(app.appUserRef, ID(7));
        assert.ok(app.dataReadyAt);
        const offer = await MovedConnection.findOne({ userId: user._id }).select('+marketplaces').lean();
        assert.equal(offer.status, 'offered');
        assert.equal(offer.marketplaces[0].spApiCredentials, 'new');

        const res = await call(loginUser, { body: { email: 'rae@example.com', password: 'Refunzo1!' } });
        assert.equal(res.statusCode, 200);
        assert.match((await UserModel.collection.findOne({ _id: user._id })).password, /^\$2[aby]\$/);
        const again = await call(loginUser, { body: { email: 'rae@example.com', password: 'Refunzo1!' } });
        assert.equal(again.statusCode, 200);
    });

    it('a second run changes nothing', async () => {
        const client = fakeRefunzo([rf(7, 'rae@example.com'), rf(8, 'kim@example.com')]);
        await moveRefunzoAccounts({ client, apply: true });
        const again = await moveRefunzoAccounts({ client, apply: true });
        assert.deepEqual(again.created, []);
        assert.deepEqual(again.already.sort(), ['kim@example.com', 'rae@example.com']);
        assert.equal(await UserModel.countDocuments({}), 2);
        assert.equal(await AppAccount.countDocuments({ app: 'refunzo' }), 2);
    });

    it('links an existing SellerQI account (moved from BidBison too) and keeps its BidBison dashboard offer; skips staff', async () => {
        const had = await UserModel.create({ firstName: 'Had', lastName: 'Account', phone: '+15550000001', whatsapp: '+15550000001', email: 'had@example.com', isVerified: true, allTermsAndConditionsAgreed: true, movedFrom: 'bidbison' });
        await MovedConnection.create({ userId: had._id, appUserRef: '9', status: 'offered', marketplaces: [], summary: [] });
        await UserModel.create({ firstName: 'Ad', lastName: 'Min', phone: '+15550000002', whatsapp: '+15550000002', email: 'boss@example.com', isVerified: true, allTermsAndConditionsAgreed: true, accessType: 'superAdmin' });
        const client = fakeRefunzo([rf(1, 'had@example.com', { connections: usConnection() }), rf(2, 'boss@example.com')]);
        const report = await moveRefunzoAccounts({ client, apply: true });
        assert.deepEqual(report.linkedExisting, ['had@example.com']);
        assert.deepEqual(report.connectionsKept, ['had@example.com']);
        assert.deepEqual(client.asked, []);
        assert.deepEqual(report.skippedStaff, ['boss@example.com (superAdmin)']);
        const user = await UserModel.findById(had._id).lean();
        assert.equal(user.movedFrom, 'bidbison');
        assert.ok(user.sfUserId);
        assert.equal(client.links.get(ID(1)), user.sfUserId);
        assert.equal((await MovedConnection.findOne({ userId: had._id }).lean()).appUserRef, '9');
    });

    it('a refused link removes the new account and is listed as a clash', async () => {
        const client = fakeRefunzo([rf(3, 'x@example.com')]);
        client.link = async () => ({ ok: false, status: 409, message: 'linked to another person' });
        const report = await moveRefunzoAccounts({ client, apply: true });
        assert.deepEqual(report.clashes, ['x@example.com (linked to another person)']);
        assert.equal(await UserModel.countDocuments({}), 0);
    });

    it('linked in Refunzo to an id SellerQI does not have: a clash', async () => {
        const client = fakeRefunzo([rf(4, 'y@example.com', { sfUserId: 'ghost' })]);
        const report = await moveRefunzoAccounts({ client, apply: true });
        assert.equal(report.clashes.length, 1);
    });
});

describe('Refunzo move client', () => {
    global.it('calls Refunzo with a token for Refunzo and reads its error answers', async () => {
        const calls = [];
        const client = refunzoMoveClient({
            internalUrl: 'https://rf.test/internal/v1',
            mintToken: (app, scopes) => `${app}:${scopes.join(' ')}`,
            fetchImpl: async (url, init) => {
                calls.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
                if (url.endsWith('/link')) return new Response(JSON.stringify({ error: { code: 'CONFLICT', message: 'The e-mail does not match' } }), { status: 409 });
                return new Response(JSON.stringify({ data: { accounts: [], nextAfterId: null } }), { status: 200 });
            },
        });
        assert.deepEqual(JSON.parse(JSON.stringify(await client.exportPage(''))), { accounts: [], nextAfterId: null });
        assert.deepEqual(await client.link({ appUserRef: 'a', email: 'e', sfUserId: 's' }), { ok: false, status: 409, message: 'The e-mail does not match' });
        assert.deepEqual(calls.map((c) => [c.url, c.auth]), [
            ['https://rf.test/internal/v1/accounts/export', 'Bearer refunzo:accounts:export'],
            ['https://rf.test/internal/v1/accounts/link', 'Bearer refunzo:accounts:write'],
        ]);
        assert.deepEqual(calls[0].body, { afterId: '', limit: 100 });
    });
});
