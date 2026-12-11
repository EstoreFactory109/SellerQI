require('./setup.js');
const assert = require('assert/strict');
const { AuthService, MAX_OTP_ATTEMPTS } = require('../../esf/services/authService.js');
const { PasswordService } = require('../../esf/services/passwordService.js');
const { OtpService } = require('../../esf/services/otpService.js');
const { HttpError } = require('../../esf/utils/httpError.js');
let store;
let sent;
let failEmail = false;
let googleProfile;
const users = {
    isMemberEmail: async (e) => e === 'member@example.com',
    findByEmail: async (e) => store.find((u) => u.email === e.toLowerCase()),
    findById: async (id) => store.find((u) => u.id === id),
    findByGoogleSub: async (s) => store.find((u) => u.googleSub === s),
    create: async (u) => { const row = { googleSub: null, otpAttempts: 0, ...u }; store.push(row); return row; },
    markVerified: async (id) => Object.assign(store.find((u) => u.id === id), { isVerified: true, otpHash: null, otpExpiresAt: null, otpAttempts: 0 }),
    attachGoogle: async (user, sub) => Object.assign(store.find((u) => u.id === user.id), {
        googleSub: sub, authProvider: 'google', isVerified: true,
        ...(user.isVerified ? {} : { passwordHash: null, otpHash: null, otpExpiresAt: null })
    }),
    setOtp: async (id, otpHash, otpExpiresAt) => Object.assign(store.find((u) => u.id === id), { otpHash, otpExpiresAt, otpSentAt: new Date(), otpAttempts: 0 }),
    clearOtpSentAt: async (id) => { store.find((u) => u.id === id).otpSentAt = null; },
    reserveOtpAttempt: async (id, max) => { const u = store.find((x) => x.id === id); if (u.otpAttempts >= max)
        return false; u.otpAttempts += 1; return true; },
    invalidateOtp: async (id) => Object.assign(store.find((u) => u.id === id), { otpHash: null, otpExpiresAt: null }),
    resetUnverified: async (id, d) => Object.assign(store.find((u) => u.id === id), { ...d, otpSentAt: new Date(), otpAttempts: 0 })
};
const email = { sendOtpEmail: async (to, name, otp) => { if (failEmail)
        throw new Error('SES down'); sent.push({ to, name, otp }); } };
const google = { getProfileFromCode: async () => googleProfile, getAuthorizationUrl: () => '' };
const passwords = new PasswordService();
const verifiedHook = [];
const svc = () => new AuthService(users, { create: async () => { } }, passwords, undefined, new OtpService(), email, google, undefined, undefined, { onVerified: async (u) => { verifiedHook.push(u.id); } });
const registerInput = (over = {}) => ({
    firstname: 'Ada', lastname: 'Lovelace', phone: '+1 5551234567', email: 'ada@example.com',
    password: 'Str0ng!Passw0rd', allTermsAndConditionsAgreed: 'true', ...over
});
const rejects = async (fn, status, code) => {
    await assert.rejects(fn, (e) => e instanceof HttpError && e.statusCode === status && (!code || e.code === code));
};
const verifiedUser = async (over = {}) => {
    store.push({ id: 'v1', firstName: 'Vic', lastName: 'Tim', email: 'victim@example.com', phone: '+1 5551234567', isVerified: true,
        passwordHash: await passwords.hash('Correct!Horse1'), googleSub: null, otpAttempts: 0, ...over });
};
beforeEach(() => { store = []; sent = []; failEmail = false; });
describe('verify-otp', () => {
    it('does NOT issue a session for an already-verified account (auth bypass regression)', async () => {
        await verifiedUser();
        await rejects(() => svc().verifyOtp({ email: 'victim@example.com', otp: '000000' }, {}), 400, 'ALREADY_VERIFIED');
    });
    it('gives the same answer for an unknown email', async () => {
        await rejects(() => svc().verifyOtp({ email: 'nobody@example.com', otp: '123456' }, {}), 400);
    });
    it('verifies with the right code and issues a session', async () => {
        await svc().register(registerInput());
        const result = await svc().verifyOtp({ email: 'ada@example.com', otp: sent[0].otp }, {});
        assert.ok(result.accessToken && result.refreshToken);
        assert.equal(store[0].isVerified, true);
    });
    it('locks the code after too many wrong guesses, even if the right code follows', async () => {
        await svc().register(registerInput());
        const right = sent[0].otp;
        const wrong = right === '000000' ? '111111' : '000000';
        for (let i = 0; i < MAX_OTP_ATTEMPTS; i++)
            await rejects(() => svc().verifyOtp({ email: 'ada@example.com', otp: wrong }, {}), 400);
        await rejects(() => svc().verifyOtp({ email: 'ada@example.com', otp: right }, {}), 429);
        await rejects(() => svc().verifyOtp({ email: 'ada@example.com', otp: right }, {}), 400); // now invalidated
    });
});
describe('Google sign-up (pre-hijack regression)', () => {
    it("discards an unverified registrant's password when the real owner signs in with Google", async () => {
        await svc().register(registerInput({ email: 'owner@example.com', password: 'AttackerPass1!' }));
        googleProfile = { sub: 'g-1', email: 'owner@example.com', firstName: 'Real', lastName: 'Owner' };
        await svc().googleCallback('code', '+1 5550000000', {});
        assert.equal(store[0].passwordHash, null);
        assert.equal(store[0].isVerified, true);
        await rejects(() => svc().login({ email: 'owner@example.com', password: 'AttackerPass1!' }, {}), 401);
    });
    it('keeps the password of an already-verified email account when Google is linked', async () => {
        await verifiedUser({ email: 'owner@example.com' });
        googleProfile = { sub: 'g-2', email: 'owner@example.com', firstName: 'Vic', lastName: 'Tim' };
        await svc().googleCallback('code', '+1 5550000000', {});
        assert.ok(store[0].passwordHash);
    });
});
describe('register', () => {
    it('rejects markup in names', async () => {
        await assert.rejects(() => svc().register(registerInput({ firstname: '<a href="https://evil.example">x</a>' })));
        assert.equal(sent.length, 0);
    });
    it('accepts accented, hyphenated and apostrophe names', async () => {
        for (const [i, name] of ['José', "O'Brien", 'Mary-Jane', 'Zoë Müller'].entries()) {
            await svc().register(registerInput({ firstname: name, email: `u${i}@example.com` }));
        }
        assert.equal(sent.length, 4);
    });
    it('trims whitespace around the email', async () => {
        await svc().register(registerInput({ email: '  ada@example.com ' }));
        assert.equal(store[0].email, 'ada@example.com');
    });
    it('refuses passwords over 72 bytes instead of silently truncating', async () => {
        await assert.rejects(() => svc().register(registerInput({ password: 'a1B!'.repeat(19) })));
    });
    it('409s for a verified email', async () => {
        await verifiedUser({ email: 'ada@example.com' });
        await rejects(() => svc().register(registerInput()), 409);
    });
    it('lets an unverified registration be replaced (no permanently stranded email)', async () => {
        await svc().register(registerInput());
        store[0].otpSentAt = new Date(Date.now() - 2 * 60 * 1000);
        await svc().register(registerInput({ firstname: 'Grace', password: 'N3w!Password99' }));
        assert.equal(store.length, 1);
        assert.equal(store[0].firstName, 'Grace');
        assert.equal(sent.length, 2);
    });
    it('enforces the resend cooldown on re-registration', async () => {
        await svc().register(registerInput());
        await rejects(() => svc().register(registerInput()), 429);
    });
    it('does not lock the user behind the cooldown if the email fails to send', async () => {
        failEmail = true;
        await rejects(() => svc().register(registerInput()), 502);
        failEmail = false;
        await svc().register(registerInput());
        assert.equal(sent.length, 1);
    });
});
describe('login', () => {
    it('uses one generic message for unknown user, Google-only account and wrong password', async () => {
        await verifiedUser();
        await verifiedUser({ id: 'g1', email: 'g@example.com', passwordHash: null });
        const messages = new Set();
        for (const input of [
            { email: 'nobody@example.com', password: 'x' },
            { email: 'g@example.com', password: 'x' },
            { email: 'victim@example.com', password: 'wrong' }
        ]) {
            await assert.rejects(() => svc().login(input, {}), (e) => { messages.add(e.message); return e.statusCode === 401; });
        }
        assert.equal(messages.size, 1);
    });
    it('tells an unverified user to verify, with a machine-readable code', async () => {
        await svc().register(registerInput());
        await rejects(() => svc().login({ email: 'ada@example.com', password: 'Str0ng!Passw0rd' }, {}), 403, 'EMAIL_NOT_VERIFIED');
    });
});
describe('OTP email', () => {
    it('HTML-escapes the first name', async () => {
        const { otpTemplate } = require('../../esf/services/emailService.js');
        const html = otpTemplate('<a href="https://evil.example">Click</a>', '123456');
        assert.ok(!html.includes('<a href="https://evil.example">'));
        assert.ok(html.includes('&lt;a href=&quot;https://evil.example&quot;&gt;'));
    });
});
describe('resend-otp', () => {
    it('does not reveal whether an account exists', async () => {
        await verifiedUser();
        const a = await svc().resendOtp({ email: 'nobody@example.com' });
        const b = await svc().resendOtp({ email: 'victim@example.com' });
        assert.deepEqual(a, b);
        assert.equal(sent.length, 0);
    });
});
