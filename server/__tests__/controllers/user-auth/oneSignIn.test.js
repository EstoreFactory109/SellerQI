// One sign-in page for everyone (access.estorefactory.com/sign-in/ → /app/login): a seller gets a seller session, the super admin
// (also the eStore Factory owner) the admin session, eStore Factory staff the portal session. One sign-out ends any of them.
// Runs against a real MongoDB (in memory); each test is skipped when there is no mongod to start.
require('../../helpers/platformSetup.js');
jest.mock('../../../Services/Email/SendOtp.js', () => ({ sendEmail: jest.fn(async () => true) }));

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const UserModel = require('../../../models/user-auth/userModel.js');
const { loginUser, logoutUser, leaveClient } = require('../../../controllers/user-auth/UserController.js');
const { resolveActiveSession } = require('../../../Services/User/activeSession.js');
const { resolveEsfRole } = require('../../../Services/User/esfRoles.js');
const { createAccessToken, createRefreshToken, refreshAccess } = require('../../../utils/Tokens.js');
const { hashPassword } = require('../../../utils/HashPassword.js');
const esfAuth = require('../../../middlewares/Auth/esfAuth.js');
const superAdminAuth = require('../../../middlewares/Auth/superAdminAuth.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });

const fakeRes = () => {
    const res = { statusCode: 200, body: undefined, cookies: {}, cleared: [] };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    res.cookie = (name, value, options) => { res.cookies[name] = { value, options }; return res; };
    res.clearCookie = (name) => { res.cleared.push(name); return res; };
    return res;
};
// Resolves with the response, or with { next: true, req } when a middleware lets the request through.
const call = (handler, req) => new Promise((resolve, reject) => {
    const res = fakeRes();
    const json = res.json;
    res.json = (body) => { json(body); resolve(res); return res; };
    const fullReq = { headers: {}, cookies: {}, ip: '127.0.0.1', get: () => undefined, ...req };
    handler(fullReq, res, (err) => (err ? reject(err) : resolve({ next: true, req: fullReq, res })));
});
let phones = 0;
const person = async (email, extra = {}) => UserModel.create({
    firstName: 'Test', lastName: 'Person', phone: `+1555010${String(++phones).padStart(4, '0')}`, whatsapp: '+15550102030', email,
    password: await hashPassword('Password1!'), isVerified: true, allTermsAndConditionsAgreed: true, ...extra,
});
const signIn = (email) => call(loginUser, { body: { email, password: 'Password1!' } });
const ALL = ['SuperAdminToken', 'ESFToken', 'AdminToken', 'IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken'];

describe('one sign-in page: seller, admin and eStore Factory staff', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('one_signin_test'));
            ready = true;
        } catch (error) {
            console.warn(`SKIPPING oneSignIn tests: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    }, 120000);
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });

    it('the super admin gets the admin session only, which also opens the eStore Factory portal as its owner', async () => {
        await person('boss@example.com', { accessType: 'superAdmin' });
        const res = await signIn('boss@example.com');
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.kind, 'admin');
        assert.ok(res.cookies.SuperAdminToken);
        for (const name of ['ESFToken', 'AdminToken', 'IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken']) {
            assert.equal(res.cookies[name], undefined, name);
            assert.ok(res.cleared.includes(name), name);
        }
        assert.equal(res.body.data.allSellerAccounts, undefined);

        const cookies = { SuperAdminToken: res.cookies.SuperAdminToken.value };
        const session = await resolveActiveSession(cookies);
        assert.equal(session.kind, 'admin');
        assert.equal(session.user.email, 'boss@example.com');
        assert.equal((await call(superAdminAuth, { cookies })).next, true);
        const portal = await call(esfAuth, { cookies });
        assert.equal(portal.next, true);
        assert.equal(portal.req.esfRole, 'owner');
    });

    it('eStore Factory staff (an account manager) get the portal session; staff without a password are offered the emailed link', async () => {
        await person('manager@example.com', { accessType: 'esfUser', esfRole: 'member' });
        const res = await signIn('manager@example.com');
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.kind, 'esf');
        assert.ok(res.cookies.ESFToken);
        assert.equal(res.cookies.SuperAdminToken, undefined);
        assert.equal(res.cookies.IBEXAccessToken, undefined);
        assert.ok(res.cleared.includes('esf_at'));
        const session = await resolveActiveSession({ ESFToken: res.cookies.ESFToken.value });
        assert.equal(session.kind, 'esf');
        assert.equal(resolveEsfRole(await UserModel.findOne({ email: 'manager@example.com' })), 'member');

        await UserModel.collection.insertOne({ firstName: 'No', lastName: 'Password', email: 'invited@example.com', accessType: 'esfUser', esfRole: 'member', isVerified: true });
        const invited = await signIn('invited@example.com');
        // Same answer as a wrong password: the sign-in page always offers the emailed link, and staff stay unlisted.
        assert.equal(invited.statusCode, 401);
        assert.equal(invited.body.message, 'Incorrect email or password');
        assert.ok(!JSON.stringify(invited.body).includes('useLoginLink'));
    });

    it('a seller gets the seller session, and it replaces an admin or staff session in the same browser', async () => {
        await person('seller@example.com');
        const res = await signIn('seller@example.com');
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.kind, 'user');
        assert.ok(res.cookies.IBEXAccessToken);
        assert.ok(res.cleared.includes('SuperAdminToken'));
        assert.ok(res.cleared.includes('ESFToken'));
    });

    it('a seller\'s token in the admin cookie opens neither the admin area nor the portal', async () => {
        const seller = await person('sneaky@example.com');
        const cookies = { SuperAdminToken: await createAccessToken(seller._id) };
        assert.equal((await call(superAdminAuth, { cookies })).statusCode, 403);
        assert.equal((await call(esfAuth, { cookies })).statusCode, 403);
        assert.equal(await resolveActiveSession(cookies), null);
    });

    it('one sign-out clears every kind of session, even with no valid session left', async () => {
        const out = await call(logoutUser, { cookies: {} });
        assert.equal(out.statusCode, 200);
        for (const name of [...ALL, 'esf_at']) assert.ok(out.cleared.includes(name), name);
    });

    it('going back from a client account an admin opened ends only that client session; the admin stays signed in', async () => {
        const seller = await person('opened-by-admin@seller.test');
        const refresh = await createRefreshToken(seller._id);
        assert.ok(await refreshAccess(refresh), 'the client session works before');
        const out = await call(leaveClient, { cookies: { SuperAdminToken: 'kept', ESFToken: 'kept', esf_at: 'kept', IBEXRefreshToken: refresh } });
        assert.equal(out.statusCode, 200);
        assert.deepEqual(out.cleared.sort(), ['IBEXAccessToken', 'IBEXLocationToken', 'IBEXRefreshToken']);
        assert.ok(!(await refreshAccess(refresh)), 'the client refresh token is revoked');
    });
});
