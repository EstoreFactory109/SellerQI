const { z } = require('zod');
const { PasswordResetRepository } = require('../repositories/passwordResetRepository.js');
const { RefreshTokenRepository } = require('../repositories/refreshTokenRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { createId } = require('../utils/ids.js');
const { HttpError } = require('../utils/httpError.js');
const { logger, maskEmail } = require('../utils/logger.js');
const { AuditService } = require('./auditService.js');
const { EmailService, sesHint } = require('./emailService.js');
const { GoogleOAuthService } = require('./googleOAuthService.js');
const { OtpService } = require('./otpService.js');
const { PasswordService } = require('./passwordService.js');
const { TokenService } = require('./tokenService.js');
const MAX_OTP_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const emailSchema = z.string().trim().max(255).email().transform((value) => value.toLowerCase());
// Letters from any language, plus spaces, hyphens, apostrophes and dots (José, O'Brien, Mary-Jane, St. John).
// Keep in sync with client/assets/js/auth.js.
const nameSchema = z.string().trim().min(2).max(50)
    .regex(/^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u, 'Use letters, spaces, hyphens or apostrophes only.');
// bcrypt only uses the first 72 bytes; refuse longer passwords instead of silently truncating them.
const newPasswordSchema = z.string().min(8)
    .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password must be at most 72 bytes long.');
const registerSchema = z.object({
    firstname: nameSchema,
    lastname: nameSchema,
    phone: z.string().trim().min(7).max(32),
    email: emailSchema,
    password: newPasswordSchema,
    allTermsAndConditionsAgreed: z.union([z.literal(true), z.literal('true'), z.literal('on')]).transform(() => true)
});
const loginSchema = z.object({
    email: emailSchema,
    password: z.string().min(1).max(200)
});
const otpSchema = z.object({
    email: emailSchema,
    otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.')
});
const googleStartSchema = z.object({
    phone: z.string().trim().min(7, 'Phone number is required.').max(32),
    allTermsAndConditionsAgreed: z.union([z.literal(true), z.literal('true'), z.literal('on')]).transform(() => true)
});
const forgotPasswordSchema = z.object({ email: emailSchema });
const resetPasswordSchema = z.object({
    email: emailSchema,
    code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.'),
    newPassword: newPasswordSchema
});
const RESET_MAX_ATTEMPTS = 5;
// Two tabs refreshing at the same moment present the same (just rotated) token; within this window that is not theft.
const REFRESH_REUSE_GRACE_MS = 10 * 1000;
const isDuplicateKeyError = (error) => error?.code === 11000 && /email/.test(String(error.message));
// SellerQI's staff logins (ESF staff, enterprise admins) sign in on their own portals, never on these pages.
const SIGNS_IN_ELSEWHERE = new Set(['esfUser', 'enterpriseAdmin']);
const signsInElsewhere = () => new HttpError(403, 'This account signs in another way. Use the staff sign-in page.', 'SIGNS_IN_ELSEWHERE');
// A name SellerQI accepts (2-50 characters): Google sometimes gives one letter, or nothing.
const sellerqiName = (value, fallback) => {
    const name = String(value || '').trim().slice(0, 50);
    return name.length >= 2 ? name : fallback;
};
// What SellerQI does for every new verified person: set up their data schedule and tell the team. Neither may fail the sign-up.
const sellerqiNewUserHooks = () => ({
    onVerified: async (user) => {
        const { UserSchedulingService } = require('../../Services/BackgroundJobs/UserSchedulingService.js');
        const { sendRegisteredEmail } = require('../../Services/Email/SendEmailOnRegistered.js');
        await UserSchedulingService.initializeUserSchedule(user.sellerqiUserId)
            .catch((error) => logger.error('Could not set up the data schedule for a new person', error, { userId: user.id }));
        await Promise.resolve(sendRegisteredEmail(user.sellerqiUserId, user.firstName, user.lastName, user.phone, user.email, user.sellerqiUserId))
            .catch((error) => logger.error('Could not send the new-registration email', error, { userId: user.id }));
    }
});
class AuthService {
    constructor(users = new UserRepository(), refreshTokens = new RefreshTokenRepository(), passwords = new PasswordService(), tokens = new TokenService(), otps = new OtpService(), email = new EmailService(), google = new GoogleOAuthService(), resets = new PasswordResetRepository(), audit = new AuditService(), hooks = sellerqiNewUserHooks()) {
        this.hooks = hooks;
        this.users = users;
        this.refreshTokens = refreshTokens;
        this.passwords = passwords;
        this.tokens = tokens;
        this.otps = otps;
        this.email = email;
        this.google = google;
        this.resets = resets;
        this.audit = audit;
    }
    publicUser(user) {
        return {
            id: user.id,
            firstName: user.firstName,
            lastName: user.lastName,
            email: user.email,
            phone: user.phone,
            isVerified: user.isVerified,
            role: user.role === 'admin' ? 'admin' : 'user',
            profilePicture: user.profilePicture || null,
            // SellerQI's own id, for starting its session on the server. The controller never sends it to the browser.
            sellerqiUserId: user.sellerqiUserId
        };
    }
    async issueSession(user, meta) {
        const userId = user.id;
        const accessToken = this.tokens.createAccessToken(user);
        const refreshToken = this.tokens.createRefreshToken(userId);
        await this.refreshTokens.create({
            id: createId(),
            userId,
            tokenHash: this.tokens.hashToken(refreshToken),
            userAgent: meta.userAgent || null,
            ipAddress: meta.ipAddress || null,
            expiresAt: this.tokens.refreshExpiresAt()
        });
        return { accessToken, refreshToken };
    }
    // If the verification email can't be sent, don't leave the user locked behind the resend cooldown.
    async sendOtpOrRelease(user, otp) {
        try {
            await this.email.sendOtpEmail(user.email, user.firstName, otp);
        }
        catch (error) {
            logger.error('Could not send the verification email', error, { to: maskEmail(user.email), hint: sesHint(error) });
            await this.users.clearOtpSentAt(user.id);
            throw new HttpError(502, 'We could not send the verification email. Please try again in a moment.');
        }
    }
    getGoogleAuthorizationUrl(state) {
        return this.google.getAuthorizationUrl(state);
    }
    validateGoogleStart(input) {
        return googleStartSchema.parse(input);
    }
    async register(input) {
        const data = registerSchema.parse(input);
        if (await this.users.isMemberEmail(data.email))
            throw new HttpError(409, 'This email is a member of another SellerQI account. Sign in as a member instead.', 'MEMBER_EMAIL');
        const existing = await this.users.findByEmail(data.email);
        if (existing?.isVerified || (existing && (existing.accessType ?? 'user') !== 'user'))
            throw new HttpError(409, 'An account with this email already exists.');
        if (existing?.otpSentAt && Date.now() - existing.otpSentAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
            throw new HttpError(429, 'A verification code was just sent. Please wait a minute before trying again.');
        }
        const otp = this.otps.generate();
        const otpHash = await this.otps.hash(otp);
        const otpExpiresAt = this.otps.expiresAt();
        const passwordHash = await this.passwords.hash(data.password);
        let user;
        if (existing) {
            // An earlier registration for this email never proved ownership of it; the newest one replaces it.
            user = await this.users.resetUnverified(existing.id, {
                firstName: data.firstname,
                lastName: data.lastname,
                phone: data.phone,
                passwordHash,
                otpHash,
                otpExpiresAt
            });
            // It was verified in the moment between the check above and this update: nothing was replaced.
            if (!user || user.isVerified)
                throw new HttpError(409, 'An account with this email already exists.');
        }
        else {
            try {
                user = await this.users.create({
                    id: createId(),
                    firstName: data.firstname,
                    lastName: data.lastname,
                    phone: data.phone,
                    email: data.email,
                    passwordHash,
                    termsAccepted: data.allTermsAndConditionsAgreed,
                    isVerified: false,
                    otpHash,
                    otpExpiresAt,
                    otpSentAt: new Date()
                });
            }
            catch (error) {
                if (isDuplicateKeyError(error))
                    throw new HttpError(409, 'An account with this email already exists.');
                throw error;
            }
        }
        await this.sendOtpOrRelease(user, otp);
        logger.info(existing ? 'Unverified registration replaced, code sent' : 'New registration, code sent', { userId: user.id, email: maskEmail(user.email) });
        return { user: this.publicUser(user), message: 'Verification code sent.' };
    }
    async verifyOtp(input, meta) {
        const data = otpSchema.parse(input);
        const user = await this.users.findByEmail(data.email);
        // Same answer for "no such account" and "wrong code" so this endpoint can't be used to probe for accounts.
        if (!user)
            throw new HttpError(400, 'Invalid or expired verification code.');
        // A verified account never needs an OTP. This must NOT create a session: the caller has proven nothing.
        if (user.isVerified)
            throw new HttpError(400, 'This account is already verified. Please sign in.', 'ALREADY_VERIFIED');
        if (!user.otpHash || !user.otpExpiresAt || user.otpExpiresAt.getTime() < Date.now()) {
            throw new HttpError(400, 'Verification code expired. Please request a new code.');
        }
        // Reserve an attempt atomically before checking the code, so parallel guesses can't exceed the cap.
        const reserved = await this.users.reserveOtpAttempt(user.id, MAX_OTP_ATTEMPTS);
        if (!reserved) {
            logger.warn('Verification code locked after too many wrong attempts', { userId: user.id });
            await this.users.invalidateOtp(user.id);
            throw new HttpError(429, 'Too many incorrect codes. Please request a new code.');
        }
        const isValid = await this.otps.verify(data.otp, user.otpHash);
        if (!isValid) {
            logger.warn('Wrong verification code', { userId: user.id, email: maskEmail(user.email) });
            throw new HttpError(400, 'Invalid verification code.');
        }
        await this.users.markVerified(user.id);
        await this.hooks.onVerified(user);
        logger.info('Email verified, session started', { userId: user.id });
        await this.audit.record('email_verified', { ...meta, userId: user.id });
        const verifiedUser = await this.users.findById(user.id);
        const session = await this.issueSession(user, meta);
        return { user: this.publicUser(verifiedUser || { ...user, isVerified: true }), ...session };
    }
    async resendOtp(input) {
        const { email } = z.object({ email: emailSchema }).parse(input);
        const generic = { message: 'If an unverified account exists for that email, a new code has been sent.' };
        const user = await this.users.findByEmail(email);
        if (!user || user.isVerified)
            return generic;
        if (user.otpSentAt && Date.now() - user.otpSentAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
            throw new HttpError(429, 'Please wait a minute before requesting another code.');
        }
        const otp = this.otps.generate();
        await this.users.setOtp(user.id, await this.otps.hash(otp), this.otps.expiresAt());
        await this.sendOtpOrRelease(user, otp);
        return generic;
    }
    async login(input, meta) {
        const data = loginSchema.parse(input);
        const user = await this.users.findByEmail(data.email);
        const invalid = new HttpError(401, 'Invalid email or password. If you created your account with Google, continue with Google on the sign-up page.');
        // The reason is logged for you but never sent to the browser (it would reveal which emails have accounts).
        if (!user || !user.passwordHash) {
            logger.warn('Login failed', { reason: !user ? 'no such account' : 'Google-only account (no password)', email: maskEmail(data.email) });
            await this.passwords.verifyDummy(data.password);
            await this.audit.record('login_failed', { ...meta, detail: { reason: 'unknown account' } });
            throw invalid;
        }
        const isValid = await this.passwords.verify(data.password, user.passwordHash);
        if (!isValid) {
            logger.warn('Login failed', { reason: 'wrong password', userId: user.id });
            await this.audit.record('login_failed', { ...meta, userId: user.id, detail: { reason: 'wrong password' } });
            throw invalid;
        }
        if (SIGNS_IN_ELSEWHERE.has(user.accessType))
            throw signsInElsewhere();
        if (!user.isVerified) {
            logger.warn('Login blocked: email not verified', { userId: user.id });
            throw new HttpError(403, 'Please verify your email before signing in.', 'EMAIL_NOT_VERIFIED');
        }
        const session = await this.issueSession(user, meta);
        logger.info('Login OK', { userId: user.id });
        await this.audit.record('login_ok', { ...meta, userId: user.id });
        return { user: this.publicUser(user), ...session };
    }
    async googleCallback(code, phone, meta) {
        const profile = await this.google.getProfileFromCode(code);
        const existingByGoogle = await this.users.findByGoogleSub(profile.sub);
        const existing = existingByGoogle || await this.users.findByEmail(profile.email);
        if (existing) {
            if (SIGNS_IN_ELSEWHERE.has(existing.accessType))
                throw signsInElsewhere();
            if (!existing.googleSub) {
                await this.users.attachGoogle(existing, profile.sub, profile.picture);
                logger.info('Google linked to an existing account', { userId: existing.id, wasVerified: existing.isVerified });
            }
            else {
                logger.info('Google login OK', { userId: existing.id });
            }
            const refreshedUser = await this.users.findById(existing.id);
            const session = await this.issueSession(existing, meta);
            return { user: this.publicUser(refreshedUser || existing), ...session };
        }
        const user = await this.users.create({
            id: createId(),
            firstName: sellerqiName(profile.firstName, 'User'),
            lastName: sellerqiName(profile.lastName, '--'),
            phone,
            email: profile.email,
            passwordHash: null,
            authProvider: 'google',
            googleSub: profile.sub,
            profilePicture: profile.picture || null,
            termsAccepted: true,
            isVerified: true,
            otpHash: null,
            otpExpiresAt: null,
            otpSentAt: null
        });
        await this.hooks.onVerified(user);
        const session = await this.issueSession(user, meta);
        logger.info('New account created with Google', { userId: user.id });
        return { user: this.publicUser(user), ...session };
    }
    // Rotates the refresh token on every use. Presenting a token that was already rotated (outside a short grace for parallel
    // tabs) means it was copied, so every session of that user is revoked and they must sign in again.
    async refresh(refreshToken, meta = {}) {
        if (!refreshToken)
            throw new HttpError(401, 'Refresh token is missing.');
        try {
            const payload = this.tokens.verifyRefreshToken(refreshToken);
            const hash = this.tokens.hashToken(refreshToken);
            const stored = await this.refreshTokens.findByHash(hash);
            if (!stored || stored.userId !== payload.sub)
                throw new HttpError(401, 'Refresh token is not active.');
            if (stored.expiresAt.getTime() < Date.now())
                throw new HttpError(401, 'Refresh token expired. Please login again.');
            const user = await this.users.findById(payload.sub);
            if (!user)
                throw new HttpError(401, 'User not found.');
            if (stored.revokedAt) {
                // Grace only applies to a token that was rotated just now (a successor exists). A token revoked by logout, a password
                // change or a theft response never gets it.
                const since = new Date(stored.revokedAt.getTime() - 5000); // a little slack before the revoke time
                if (Date.now() - stored.revokedAt.getTime() <= REFRESH_REUSE_GRACE_MS && await this.refreshTokens.hasActiveSuccessor(user.id, since)) {
                    // A parallel request already rotated it: this one only gets a new access token (the browser has the new refresh cookie).
                    return { accessToken: this.tokens.createAccessToken(user), user: this.publicUser(user) };
                }
                await this.refreshTokens.revokeAllForUser(user.id);
                await this.audit.record('refresh_reuse_detected', { ...meta, userId: user.id });
                logger.warn('Refresh token reuse detected, all sessions revoked', { userId: user.id });
                throw new HttpError(401, 'This session is no longer valid. Please sign in again.');
            }
            if (!(await this.refreshTokens.revokeIfActive(hash))) {
                return { accessToken: this.tokens.createAccessToken(user), user: this.publicUser(user) }; // lost the race to a parallel tab
            }
            const session = await this.issueSession(user, meta);
            return { accessToken: session.accessToken, refreshToken: session.refreshToken, user: this.publicUser(user) };
        }
        catch (error) {
            if (error instanceof Error && error.name === 'TokenExpiredError')
                throw new HttpError(401, 'Refresh token expired. Please login again.');
            if (error instanceof Error && error.name === 'JsonWebTokenError')
                throw new HttpError(401, 'Invalid refresh token.');
            throw error;
        }
    }
    // Always answers the same way, so it cannot be used to find out which emails have accounts.
    async forgotPassword(input, meta = {}) {
        const { email } = forgotPasswordSchema.parse(input);
        const generic = { message: 'If an account exists for that email, a reset code has been sent.' };
        const user = await this.users.findByEmail(email);
        if (!user || !user.isVerified)
            return generic;
        const existing = await this.resets.find(user.id);
        if (existing && Date.now() - existing.sentAt.getTime() < OTP_RESEND_COOLDOWN_MS)
            return generic; // quietly rate-limited
        const code = this.otps.generate();
        await this.resets.upsert(user.id, await this.otps.hash(code), this.otps.expiresAt());
        await this.audit.record('password_reset_requested', { ...meta, userId: user.id });
        try {
            await this.email.sendPasswordResetEmail(user.email, user.firstName, code);
        }
        catch (error) {
            logger.error('Could not send the password reset email', error, { to: maskEmail(user.email), hint: sesHint(error) });
            await this.resets.remove(user.id);
        }
        return generic;
    }
    async resetPassword(input, meta = {}) {
        const data = resetPasswordSchema.parse(input);
        const bad = new HttpError(400, 'That code is wrong or has expired. Request a new one.', 'INVALID_RESET_CODE');
        const user = await this.users.findByEmail(data.email);
        const reset = user ? await this.resets.find(user.id) : undefined;
        if (!user || !reset || reset.expiresAt.getTime() < Date.now())
            throw bad;
        if (!(await this.resets.reserveAttempt(user.id, RESET_MAX_ATTEMPTS))) {
            await this.resets.remove(user.id);
            throw new HttpError(429, 'Too many incorrect codes. Request a new one.');
        }
        if (!(await this.otps.verify(data.code, reset.codeHash))) {
            await this.audit.record('password_reset_failed', { ...meta, userId: user.id });
            throw bad;
        }
        await this.users.setPasswordHash(user.id, await this.passwords.hash(data.newPassword));
        await this.resets.remove(user.id);
        await this.refreshTokens.revokeAllForUser(user.id); // anyone who had the old password is signed out
        await this.audit.record('password_reset_done', { ...meta, userId: user.id });
        return { message: 'Password updated. You can sign in now.' };
    }
    async logout(refreshToken) {
        if (refreshToken)
            await this.refreshTokens.revokeByHash(this.tokens.hashToken(refreshToken));
        return { message: 'Logged out.' };
    }
    async getMe(userId) {
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        return { user: this.publicUser(user) };
    }
}

module.exports = { MAX_OTP_ATTEMPTS, registerSchema, loginSchema, otpSchema, googleStartSchema, forgotPasswordSchema, resetPasswordSchema, AuthService };
