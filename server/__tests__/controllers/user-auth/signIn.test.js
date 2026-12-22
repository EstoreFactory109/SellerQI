// SellerQI's own sign-up / code / sign-in endpoints, used by the React app and the eStore Factory pages alike.
// Runs against a real MongoDB (in memory); each test is skipped when there is no mongod to start.
require('../../helpers/platformSetup.js');
jest.mock('../../../Services/Email/SendOtp.js', () => ({ sendEmail: jest.fn(async () => true) }));
jest.mock('../../../Services/Email/SendEmailOnRegistered.js', () => ({ sendRegisteredEmail: jest.fn(async () => true) }));
jest.mock('../../../Services/BackgroundJobs/UserSchedulingService.js', () => ({ UserSchedulingService: { initializeUserSchedule: jest.fn(async () => true) } }));
jest.mock('../../../Services/Email/SendResetLink.js', () => ({ sendEmailResetLink: jest.fn(async () => true) }));
jest.mock('../../../Services/Email/SendAuthLinkEmail.js', () => ({ sendAuthLinkEmail: jest.fn(async () => true) }));

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { sendEmail } = require('../../../Services/Email/SendOtp.js');
const { sendRegisteredEmail } = require('../../../Services/Email/SendEmailOnRegistered.js');
const { UserSchedulingService } = require('../../../Services/BackgroundJobs/UserSchedulingService.js');
const UserModel = require('../../../models/user-auth/userModel.js');
const { registerUser, verifyUser, resendOtp, loginUser, logoutUser, updateUserPassword, verifyEmailForPasswordReset } = require('../../../controllers/user-auth/UserController.js');
const { sendEmailResetLink } = require('../../../Services/Email/SendResetLink.js');
const { sendAuthLinkEmail } = require('../../../Services/Email/SendAuthLinkEmail.js');
const { checkOtp, OTP_MAX_ATTEMPTS } = require('../../../Services/User/OtpService.js');
const { verifyPlatformToken } = require('../../../Services/Platform/PlatformToken.js');
const { hashPassword } = require('../../../utils/HashPassword.js');
const { createAccessToken } = require('../../../utils/Tokens.js');
const platform = require('../../../controllers/platform/PlatformAuthController.js');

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
// SellerQI's asyncHandler does not return its promise, so wait for the response (or the error) instead.
const call = (handler, req) => new Promise((resolve, reject) => {
    const res = fakeRes();
    const json = res.json;
    res.json = (body) => { json(body); resolve(res); return res; };
    handler({ headers: {}, cookies: {}, ip: '127.0.0.1', get: () => undefined, ...req }, res, (err) => (err ? reject(err) : resolve(res)));
});
const signUp = (email, extra = {}) => ({
    firstname: 'José', lastname: "O'Brien-Smith", phone: '+15550102030', email, password: 'Password1!', allTermsAndConditionsAgreed: true, ...extra,
});
const lastCode = () => sendEmail.mock.calls.at(-1)[2];

describe('SellerQI sign-in (shared by the React app and the eStore Factory pages)', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('signin_test'));
            ready = true;
        } catch (error) {
            console.warn(`SKIPPING signIn tests: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    }, 120000);
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });
    // Phone and email are unique per account, so every test starts with no users.
    afterEach(async () => { if (ready) await UserModel.deleteMany({}); });
    // jest.config resets mocks before every test, so give them their behaviour again here.
    beforeEach(() => {
        sendEmail.mockImplementation(async () => true);
        sendRegisteredEmail.mockImplementation(async () => true);
        UserSchedulingService.initializeUserSchedule.mockImplementation(async () => true);
    });

    it('signs up without plan fields, stores the code hashed, and never returns it', async () => {
        const res = await call(registerUser, { body: signUp('new@example.com') });
        assert.equal(res.statusCode, 201);
        const code = lastCode();
        assert.match(code, /^\d{5}$/);
        assert.ok(!JSON.stringify(res.body).includes(code));
        const user = await UserModel.findOne({ email: 'new@example.com' }).lean();
        assert.equal(user.packageType, 'PRO');
        assert.equal(user.firstName, 'José');
        assert.ok(user.sfUserId);
        assert.notEqual(user.OTP, code);
        assert.match(user.OTP, /^[0-9a-f]{64}$/);
        assert.ok(user.otpExpiresAt > new Date());
    });

    it('a second sign-up for an unverified address replaces it; a verified address is refused', async () => {
        await call(registerUser, { body: signUp('again@example.com') });
        const res = await call(registerUser, { body: signUp('again@example.com', { firstname: 'Ana' }) });
        assert.equal(res.statusCode, 201);
        assert.equal((await UserModel.findOne({ email: 'again@example.com' }).lean()).firstName, 'Ana');
        assert.equal(await UserModel.countDocuments({ email: 'again@example.com' }), 1);
        await UserModel.updateOne({ email: 'again@example.com' }, { isVerified: true });
        assert.equal((await call(registerUser, { body: signUp('again@example.com') })).statusCode, 409);
    });

    it('resend never contains the code, waits 60 seconds, and answers the same for an unknown address', async () => {
        await call(registerUser, { body: signUp('resend@example.com') });
        const early = await call(resendOtp, { body: { email: 'resend@example.com' } });
        assert.equal(early.statusCode, 429);
        assert.ok(early.body.data.retryAfterSeconds > 0);
        await UserModel.updateOne({ email: 'resend@example.com' }, { otpSentAt: new Date(Date.now() - 61_000) });
        const ok = await call(resendOtp, { body: { email: 'resend@example.com' } });
        assert.equal(ok.statusCode, 200);
        assert.ok(!JSON.stringify(ok.body).includes(lastCode()));
        const unknown = await call(resendOtp, { body: { email: 'nobody@example.com' } });
        assert.equal(unknown.statusCode, 200);
        assert.equal(unknown.body.message, ok.body.message);
    });

    it('the right code signs the person in: SellerQI cookies plus the shared esf_at, and the code is used up', async () => {
        await call(registerUser, { body: signUp('verify@example.com') });
        const code = lastCode();
        const res = await call(verifyUser, { body: { email: 'verify@example.com', otp: code } });
        assert.equal(res.statusCode, 200);
        assert.ok(res.cookies.IBEXAccessToken && res.cookies.IBEXRefreshToken);
        const user = await UserModel.findOne({ email: 'verify@example.com' }).lean();
        assert.equal(verifyPlatformToken(res.cookies.esf_at.value).sub, user.sfUserId);
        assert.equal(user.isVerified, true);
        assert.equal(user.OTP, null);
        assert.equal((await call(verifyUser, { body: { email: 'verify@example.com', otp: code } })).statusCode, 400);
    });

    it('the code entered in the sign-up browser keeps the password chosen there', async () => {
        const reg = await call(registerUser, { body: signUp('samebrowser@example.com') });
        const signupCookie = reg.cookies.sqi_signup.value;
        assert.ok(signupCookie && reg.cookies.sqi_signup.options.httpOnly);
        const res = await call(verifyUser, { body: { email: 'samebrowser@example.com', otp: lastCode() }, cookies: { sqi_signup: signupCookie } });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.passwordResetRequired, undefined);
        assert.ok(res.cleared.includes('sqi_signup'));
        assert.equal((await UserModel.findOne({ email: 'samebrowser@example.com' }).select('+signupNonceHash').lean()).signupNonceHash, null);
        assert.equal((await call(loginUser, { body: { email: 'samebrowser@example.com', password: 'Password1!' } })).statusCode, 200);
    });

    it('someone re-registering an unverified address cannot keep their password on it', async () => {
        await call(registerUser, { body: signUp('victim@example.com') });
        // Another person registers the same address again with their own password, in their own browser.
        await call(registerUser, { body: signUp('victim@example.com', { password: 'Attacker1!' }) });
        // The email owner enters the newest code in their browser, which holds the first sign-up's cookie (or none).
        const res = await call(verifyUser, { body: { email: 'victim@example.com', otp: lastCode() }, cookies: { sqi_signup: 'not-the-latest' } });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.passwordResetRequired, true);
        assert.match(res.body.message, /Forgot password/);
        assert.equal((await call(loginUser, { body: { email: 'victim@example.com', password: 'Attacker1!' } })).statusCode, 401);
        assert.equal((await call(loginUser, { body: { email: 'victim@example.com', password: 'Password1!' } })).statusCode, 401);
    });

    it('an account from before the sign-up check keeps its password when verified', async () => {
        await call(registerUser, { body: signUp('legacy@example.com') });
        await UserModel.updateOne({ email: 'legacy@example.com' }, { $unset: { signupNonceHash: 1 } });
        const res = await call(verifyUser, { body: { email: 'legacy@example.com', otp: lastCode() } });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.passwordResetRequired, undefined);
        assert.equal((await call(loginUser, { body: { email: 'legacy@example.com', password: 'Password1!' } })).statusCode, 200);
    });

    it('a code sent before the deploy (no attempt count, no expiry) reads as expired, not invalid', async () => {
        await UserModel.collection.insertOne({ firstName: 'Old', lastName: 'Code', email: 'oldcode@example.com', phone: '+15550102030',
            password: await hashPassword('Password1!'), isVerified: false, OTP: '12345' });
        assert.equal((await checkOtp('oldcode@example.com', '12345')).reason, 'expired');
        await UserModel.collection.insertOne({ firstName: 'Old', lastName: 'Number', email: 'oldnumber@example.com', phone: '+15550102040',
            password: await hashPassword('Password1!'), isVerified: false, OTP: 12345 });
        assert.equal((await checkOtp('oldnumber@example.com', '12345')).reason, 'expired');
    });

    it('an expired code is refused', async () => {
        await call(registerUser, { body: signUp('expired@example.com') });
        await UserModel.updateOne({ email: 'expired@example.com' }, { otpExpiresAt: new Date(Date.now() - 1000) });
        const res = await call(verifyUser, { body: { email: 'expired@example.com', otp: lastCode() } });
        assert.equal(res.statusCode, 400);
        assert.match(res.body.message, /expired/);
    });

    it('after 5 wrong codes even the right one is refused, also when guesses arrive at once', async () => {
        await call(registerUser, { body: signUp('guess@example.com') });
        const code = lastCode();
        const wrong = code === '10000' ? '10001' : '10000';
        await Promise.all(Array.from({ length: OTP_MAX_ATTEMPTS + 3 }, () => checkOtp('guess@example.com', wrong)));
        assert.equal((await UserModel.findOne({ email: 'guess@example.com' }).lean()).otpAttempts, OTP_MAX_ATTEMPTS);
        const res = await call(verifyUser, { body: { email: 'guess@example.com', otp: code } });
        assert.equal(res.statusCode, 400);
        assert.match(res.body.message, /Too many/);
    });

    it('signing in sets esf_at; signing out clears it', async () => {
        await UserModel.create({ firstName: 'Ada', lastName: 'Lovelace', phone: '+15550102030', whatsapp: '+15550102030', email: 'login@example.com',
            password: await hashPassword('Password1!'), isVerified: true, sfUserId: 'sf-login', allTermsAndConditionsAgreed: true });
        const res = await call(loginUser, { body: { email: 'login@example.com', password: 'Password1!' } });
        assert.equal(res.statusCode, 200);
        assert.equal(verifyPlatformToken(res.cookies.esf_at.value).sub, 'sf-login');
        const out = await call(logoutUser, { cookies: { IBEXRefreshToken: res.cookies.IBEXRefreshToken.value }, userId: String((await UserModel.findOne({ email: 'login@example.com' }))._id) });
        assert.ok(out.cleared.includes('esf_at'));
        assert.ok(out.cleared.includes('IBEXAccessToken'));
    });

    it('changing the password needs the current one, then signs out other sessions', async () => {
        const user = await UserModel.create({ firstName: 'Bob', lastName: 'Kahn', phone: '+15550102030', whatsapp: '+15550102030', email: 'pw@example.com',
            password: await hashPassword('Password1!'), isVerified: true, allTermsAndConditionsAgreed: true, refreshTokens: ['old-session'] });
        const wrong = await call(updateUserPassword, { userId: String(user._id), body: { currentPassword: 'nope', newPassword: 'Newpass1!' } });
        assert.ok(wrong.statusCode >= 400);
        const ok = await call(updateUserPassword, { userId: String(user._id), body: { currentPassword: 'Password1!', newPassword: 'Newpass1!' } });
        assert.equal(ok.statusCode, 200);
        const after = await UserModel.findById(user._id).lean();
        assert.ok(!after.refreshTokens.includes('old-session'));
        assert.equal((await call(loginUser, { body: { email: 'pw@example.com', password: 'Newpass1!' } })).statusCode, 200);
    });

    it('BidBison and Refunzo renew esf_at from the SellerQI session, and their sign-out ends it everywhere', async () => {
        await UserModel.create({ firstName: 'Cy', lastName: 'Rowe', phone: '+15550102030', whatsapp: '+15550102030', email: 'apps@example.com',
            password: await hashPassword('Password1!'), isVerified: true, sfUserId: 'sf-apps', allTermsAndConditionsAgreed: true });
        const login = await call(loginUser, { body: { email: 'apps@example.com', password: 'Password1!' } });
        const session = login.cookies.IBEXRefreshToken.value;
        const renewed = await call(platform.refresh, { cookies: { IBEXRefreshToken: session } });
        assert.equal(renewed.statusCode, 200);
        assert.equal(verifyPlatformToken(renewed.cookies.esf_at.value).sub, 'sf-apps');
        assert.ok(renewed.cookies.IBEXAccessToken);
        const none = await call(platform.refresh, { cookies: {} });
        assert.equal(none.statusCode, 401);
        assert.ok(none.cleared.includes('esf_at'));
        const out = await call(platform.logout, { cookies: { IBEXRefreshToken: session } });
        assert.ok(out.cleared.includes('esf_at') && out.cleared.includes('IBEXRefreshToken'));
        assert.equal((await call(platform.refresh, { cookies: { IBEXRefreshToken: session } })).statusCode, 401);
    });

    it('the admin (no refresh cookie) renews esf_at from SuperAdminToken; a seller\'s token in that cookie does not', async () => {
        const admin = await UserModel.create({ firstName: 'Ada', lastName: 'Admin', phone: '+15550102031', whatsapp: '+15550102031', email: 'boss@example.com',
            password: await hashPassword('Password1!'), isVerified: true, accessType: 'superAdmin', sfUserId: 'sf-boss', allTermsAndConditionsAgreed: true });
        const seller = await UserModel.create({ firstName: 'Sel', lastName: 'Ler', phone: '+15550102032', whatsapp: '+15550102032', email: 'seller2@example.com',
            password: await hashPassword('Password1!'), isVerified: true, sfUserId: 'sf-seller2', allTermsAndConditionsAgreed: true });
        const renewed = await call(platform.refresh, { cookies: { SuperAdminToken: await createAccessToken(admin._id) } });
        assert.equal(renewed.statusCode, 200);
        const claims = verifyPlatformToken(renewed.cookies.esf_at.value);
        assert.equal(claims.sub, 'sf-boss');
        assert.equal(claims.role, 'admin');
        const refused = await call(platform.refresh, { cookies: { SuperAdminToken: await createAccessToken(seller._id) } });
        assert.equal(refused.statusCode, 401);
        assert.ok(refused.cleared.includes('esf_at'));
        const out = await call(platform.logout, { cookies: {} });
        assert.ok(out.cleared.includes('SuperAdminToken') && out.cleared.includes('ESFToken'));
    });

    it('forgot password gives the same answer for an unknown address and sends nothing', async () => {
        const res = await call(verifyEmailForPasswordReset, { body: { email: 'nobody@example.com' } });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.message, 'Reset link sent successfully');
        assert.equal(sendEmailResetLink.mock.calls.length, 0);
    });

    it('sends sellers to the eStore Factory reset page once the pages are on, and staff to the dashboard\'s', async () => {
        const saved = { pages: process.env.ESF_PAGES_ORIGIN, base: process.env.RESET_LINK_BASE_URI };
        process.env.ESF_PAGES_ORIGIN = 'https://access.estorefactory.com';
        process.env.RESET_LINK_BASE_URI = 'https://dashboard.estorefactory.com/reset-password';
        sendEmailResetLink.mockImplementation(async () => true);
        try {
            const base = { lastName: 'Rowe', phone: '+15550102030', whatsapp: '+15550102030', password: await hashPassword('Password1!'), isVerified: true, allTermsAndConditionsAgreed: true };
            await UserModel.create({ ...base, firstName: 'Seller', email: 'seller-reset@example.com' });
            await UserModel.create({ ...base, firstName: 'Admin', email: 'admin-reset@example.com', phone: '+15550102041', whatsapp: '+15550102041', accessType: 'superAdmin' });
            await call(verifyEmailForPasswordReset, { body: { email: 'seller-reset@example.com' } });
            await call(verifyEmailForPasswordReset, { body: { email: 'admin-reset@example.com' } });
            const [seller, admin] = sendEmailResetLink.mock.calls.map((c) => c[2]);
            assert.match(seller, /^https:\/\/access\.estorefactory\.com\/reset-password\/[\w.-]+$/);
            assert.match(admin, /^https:\/\/dashboard\.estorefactory\.com\/reset-password\/[\w.-]+$/);
        } finally {
            for (const [k, v] of [['ESF_PAGES_ORIGIN', saved.pages], ['RESET_LINK_BASE_URI', saved.base]]) {
                if (v === undefined) delete process.env[k]; else process.env[k] = v;
            }
        }
    });

    it('forgot password for a team member with no password emails the portal sign-in link instead', async () => {
        const saved = process.env.RESET_LINK_BASE_URI;
        process.env.RESET_LINK_BASE_URI = 'https://dashboard.estorefactory.com/reset-password';
        sendEmailResetLink.mockClear().mockImplementation(async () => true);
        sendAuthLinkEmail.mockClear().mockImplementation(async () => true);
        try {
            await UserModel.create({ email: 'staff-noreset@example.com', accessType: 'esfUser', esfRole: 'member', isVerified: true, allTermsAndConditionsAgreed: true });
            const res = await call(verifyEmailForPasswordReset, { body: { email: 'staff-noreset@example.com' } });
            // Same answer a seller gets, so the page cannot be used to find out who is staff.
            assert.equal(res.statusCode, 200);
            assert.equal(res.body.message, 'Reset link sent successfully');
            assert.equal(res.body.data?.useGoogle, undefined);
            assert.equal(sendEmailResetLink.mock.calls.length, 0);
            assert.equal(sendAuthLinkEmail.mock.calls.length, 1);
            const mail = sendAuthLinkEmail.mock.calls[0][0];
            assert.equal(mail.email, 'staff-noreset@example.com');
            assert.match(mail.link, /^https:\/\/dashboard\.estorefactory\.com\/esf-login\/verify\/[\w.-]+$/);
            assert.match(mail.intro, /reset your password/);
        } finally {
            if (saved === undefined) delete process.env.RESET_LINK_BASE_URI; else process.env.RESET_LINK_BASE_URI = saved;
        }
    });

    it('forgot password for staff who do have a password still sends the reset link', async () => {
        sendEmailResetLink.mockClear().mockImplementation(async () => true);
        sendAuthLinkEmail.mockClear().mockImplementation(async () => true);
        await UserModel.create({ email: 'owner-reset@example.com', accessType: 'esfUser', esfRole: 'owner', password: await hashPassword('Password1!'), isVerified: true, allTermsAndConditionsAgreed: true });
        const res = await call(verifyEmailForPasswordReset, { body: { email: 'owner-reset@example.com' } });
        assert.equal(res.statusCode, 200);
        assert.equal(sendEmailResetLink.mock.calls.length, 1);
        assert.equal(sendAuthLinkEmail.mock.calls.length, 0);
    });
});
