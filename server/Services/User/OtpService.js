// The sign-up code (OTP) on a SellerQI user: one code at a time, stored hashed, valid 10 minutes, 5 tries, then void.
// Used by register, verify-user, resend-otp and the unverified-login path, for both the React app and the eStore Factory pages.
const crypto = require('crypto');
const UserModel = require('../../models/user-auth/userModel.js');
const { generateOTP, hashOTP } = require('../../utils/OTPGenerator.js');

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

/** The fields that store a fresh code, and the code itself (to email, never to return). */
const newOtp = (now = Date.now()) => {
    const otp = generateOTP();
    return {
        otp,
        fields: { OTP: hashOTP(otp), otpExpiresAt: new Date(now + OTP_TTL_MS), otpAttempts: 0, otpSentAt: new Date(now) },
    };
};

/** Seconds to wait before another code may be sent to this user (0 = now). */
const resendWaitSeconds = (user, now = Date.now()) => {
    const sentAt = user?.otpSentAt ? new Date(user.otpSentAt).getTime() : 0;
    const wait = sentAt + OTP_RESEND_COOLDOWN_MS - now;
    return wait > 0 ? Math.ceil(wait / 1000) : 0;
};

/** Gives the user a new code and saves it. Returns the plain code for the email. */
const issueOtp = async (userId) => {
    const { otp, fields } = newOtp();
    await UserModel.updateOne({ _id: userId }, { $set: fields });
    return otp;
};

const sameHash = (a, b) => {
    const x = Buffer.from(String(a || ''), 'hex');
    const y = Buffer.from(String(b || ''), 'hex');
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

/**
 * Checks a code for this email. One try is counted before comparing (atomically), so parallel guesses can't go past the cap.
 * Returns { ok: true, user } or { ok: false, reason: 'invalid' | 'expired' | 'too_many' }.
 */
const checkOtp = async (email, otp) => {
    const now = new Date();
    const user = await UserModel.findOneAndUpdate(
        // A code sent before this check existed has no otpAttempts field: it still counts (and then reads as expired).
        { email, OTP: { $type: 'string' }, $or: [{ otpAttempts: { $lt: OTP_MAX_ATTEMPTS } }, { otpAttempts: { $exists: false } }] },
        { $inc: { otpAttempts: 1 } },
        { new: true }
    );
    if (!user) {
        const known = await UserModel.findOne({ email }).select('OTP otpAttempts otpExpiresAt').lean();
        if (known?.OTP != null && known.OTP !== '' && !known.otpExpiresAt) return { ok: false, reason: 'expired' };
        return { ok: false, reason: known?.OTP && (known.otpAttempts || 0) >= OTP_MAX_ATTEMPTS ? 'too_many' : 'invalid' };
    }
    if (!user.otpExpiresAt || user.otpExpiresAt < now) return { ok: false, reason: 'expired' };
    if (!sameHash(user.OTP, hashOTP(otp))) {
        return { ok: false, reason: user.otpAttempts >= OTP_MAX_ATTEMPTS ? 'too_many' : 'invalid' };
    }
    user.OTP = null;
    user.otpExpiresAt = null;
    user.otpAttempts = 0;
    user.isVerified = true;
    await user.save();
    return { ok: true, user };
};

const OTP_MESSAGES = {
    invalid: "That code isn't right. Please check the email we sent and try again.",
    expired: 'This code has expired. Please request a new one.',
    too_many: 'Too many wrong codes. Please request a new one.',
};

module.exports = { OTP_TTL_MS, OTP_MAX_ATTEMPTS, OTP_RESEND_COOLDOWN_MS, OTP_MESSAGES, newOtp, issueOtp, checkOtp, resendWaitSeconds };
