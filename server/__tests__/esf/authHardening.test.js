require('./setup.js');
const assert = require('assert/strict');
const { AuthService } = require('../../esf/services/authService.js');
const { PasswordService } = require('../../esf/services/passwordService.js');
const { OtpService } = require('../../esf/services/otpService.js');
const { TokenService } = require('../../esf/services/tokenService.js');
const { HttpError } = require('../../esf/utils/httpError.js');
let user;
let tokenRows;
let resetRow;
let mails;
let events;
const passwords = new PasswordService();
const tokens = new TokenService();
const users = {
    isMemberEmail: async () => false,
    findByEmail: async (e) => (e.toLowerCase() === user.email ? user : undefined),
    findById: async (id) => (id === user.id ? user : undefined),
    setPasswordHash: async (_id, hash) => { user.passwordHash = hash; }
};
const refreshRepo = {
    create: async (r) => { tokenRows.push({ revokedAt: null, ...r }); },
    findByHash: async (h) => tokenRows.find((t) => t.tokenHash === h),
    revokeIfActive: async (h) => { const t = tokenRows.find((x) => x.tokenHash === h && !x.revokedAt); if (!t)
        return false; t.revokedAt = new Date(); return true; },
    revokeAllForUser: async (id) => { tokenRows.filter((t) => t.userId === id).forEach((t) => { t.revokedAt ||= new Date(); }); },
    hasActiveSuccessor: async (id, since) => tokenRows.some((t) => t.userId === id && !t.revokedAt && new Date(t.createdAt ?? Date.now()) >= since),
    revokeByHash: async () => { }
};
const resets = {
    find: async () => resetRow,
    upsert: async (userId, codeHash, expiresAt) => { resetRow = { userId, codeHash, expiresAt, attempts: 0, sentAt: new Date() }; },
    reserveAttempt: async (_id, max) => { if (resetRow.attempts >= max)
        return false; resetRow.attempts += 1; return true; },
    remove: async () => { resetRow = undefined; }
};
const email = { sendPasswordResetEmail: async (to, _n, code) => { mails.push({ to, code }); } };
const audit = { record: async (type) => { events.push(type); } };
const svc = () => new AuthService(users, refreshRepo, passwords, tokens, new OtpService(), email, {}, resets, audit, { onVerified: async () => undefined });
const rejects = async (fn, status) => assert.rejects(fn, (e) => e instanceof HttpError && e.statusCode === status);
beforeEach(async () => {
    user = { id: 'u1', firstName: 'Ada', lastName: 'L', email: 'ada@example.com', phone: '1', isVerified: true, role: 'user', passwordHash: await passwords.hash('Old!Passw0rd') };
    tokenRows = [];
    resetRow = undefined;
    mails = [];
    events = [];
});
const login = async () => {
    const session = await svc().login({ email: 'ada@example.com', password: 'Old!Passw0rd' }, {});
    return session.refreshToken;
};
describe('refresh token rotation', () => {
    it('issues a new refresh token and retires the old one', async () => {
        const first = await login();
        const result = await svc().refresh(first, {});
        assert.ok(result.refreshToken && result.refreshToken !== first);
        assert.ok(tokenRows.find((t) => t.tokenHash === tokens.hashToken(first)).revokedAt);
        await svc().refresh(result.refreshToken, {}); // the new one works
    });
    it('treats a replay after the grace window as theft: revokes every session', async () => {
        const first = await login();
        const second = (await svc().refresh(first, {})).refreshToken;
        tokenRows.find((t) => t.tokenHash === tokens.hashToken(first)).revokedAt = new Date(Date.now() - 60_000);
        await rejects(() => svc().refresh(first, {}), 401);
        assert.ok(events.includes('refresh_reuse_detected'));
        await rejects(() => svc().refresh(second, {}), 401); // the thief's and the owner's tokens are both dead
    });
    it('lets a parallel tab reuse the token inside the grace window without logging anyone out', async () => {
        const first = await login();
        await svc().refresh(first, {});
        const again = await svc().refresh(first, {});
        assert.ok(again.accessToken);
        assert.equal(again.refreshToken, undefined);
        assert.ok(!events.includes('refresh_reuse_detected'));
    });
    it('rejects an unknown token', async () => {
        await rejects(() => svc().refresh(tokens.createRefreshToken('u1'), {}), 401);
    });
});
describe('password reset', () => {
    it('sends a code, accepts it once, sets the new password and signs out other devices', async () => {
        const session = await login();
        await svc().forgotPassword({ email: 'ada@example.com' }, {});
        assert.equal(mails.length, 1);
        assert.ok(resetRow && resetRow.codeHash !== mails[0].code, 'code is stored hashed');
        await svc().resetPassword({ email: 'ada@example.com', code: mails[0].code, newPassword: 'New!Passw0rd1' }, {});
        assert.equal(await passwords.verify('New!Passw0rd1', user.passwordHash), true);
        assert.equal(resetRow, undefined);
        await rejects(() => svc().refresh(session, {}), 401);
        await rejects(() => svc().resetPassword({ email: 'ada@example.com', code: mails[0].code, newPassword: 'Another!Pass1' }, {}), 400); // single use
    });
    it('answers the same for unknown emails and sends nothing', async () => {
        const a = await svc().forgotPassword({ email: 'nobody@example.com' }, {});
        const b = await svc().forgotPassword({ email: 'ada@example.com' }, {});
        assert.deepEqual(a, b);
        assert.equal(mails.length, 1);
    });
    it('locks the code after too many wrong guesses', async () => {
        await svc().forgotPassword({ email: 'ada@example.com' }, {});
        const wrong = mails[0].code === '000000' ? '111111' : '000000';
        for (let i = 0; i < 5; i++)
            await rejects(() => svc().resetPassword({ email: 'ada@example.com', code: wrong, newPassword: 'New!Passw0rd1' }, {}), 400);
        await rejects(() => svc().resetPassword({ email: 'ada@example.com', code: mails[0].code, newPassword: 'New!Passw0rd1' }, {}), 429);
    });
    it('rejects an expired code and a weak password', async () => {
        await svc().forgotPassword({ email: 'ada@example.com' }, {});
        await assert.rejects(() => svc().resetPassword({ email: 'ada@example.com', code: mails[0].code, newPassword: 'short' }, {}));
        resetRow.expiresAt = new Date(Date.now() - 1000);
        await rejects(() => svc().resetPassword({ email: 'ada@example.com', code: mails[0].code, newPassword: 'New!Passw0rd1' }, {}), 400);
    });
});
