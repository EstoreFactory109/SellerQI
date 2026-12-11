const { randomUUID } = require('crypto');
const User = require('../../models/user-auth/userModel.js');
const AccountMember = require('../../models/user-auth/AccountMemberModel.js');
const { collection, specs } = require('../db/schema.js');
const { HttpError } = require('../utils/httpError.js');
// People are SellerQI's own users. The eStore Factory code knows a person by `sfUserId` (a UUID): it is the `sub` of the common
// login, the userId of every billing row, and the id BidBison and Refunzo store. SellerQI's Mongo _id stays SellerQI's.
// Passwords are SellerQI's (User.password, bcrypt), so an existing SellerQI customer signs in with the password they have.
// The sign-up code (hashed, with an attempt cap) is kept apart, in esf_otp_codes, keyed by sfUserId.
const FIELDS = 'sfUserId email firstName lastName phone accessType isVerified authProvider googleSub profilePic createdAt +password';
// eStore Factory's "admin" is SellerQI's super admin.
const roleOf = (doc) => (doc.accessType === 'superAdmin' ? 'admin' : 'user');
const otps = () => collection(specs.otpCodes);
const toRow = (doc, otp) => doc ? {
    id: doc.sfUserId,
    sellerqiUserId: String(doc._id),
    email: doc.email,
    firstName: doc.firstName,
    lastName: doc.lastName,
    phone: doc.phone,
    role: roleOf(doc),
    accessType: doc.accessType,
    isVerified: Boolean(doc.isVerified),
    authProvider: doc.authProvider === 'google' ? 'google' : 'email',
    googleSub: doc.googleSub || null,
    passwordHash: doc.password || null,
    profilePicture: doc.profilePic || null,
    otpHash: otp?.otpHash ?? null,
    otpExpiresAt: otp?.otpExpiresAt ?? null,
    otpSentAt: otp?.otpSentAt ?? null,
    otpAttempts: otp?.otpAttempts ?? 0,
    createdAt: doc.createdAt
} : undefined;
const isDuplicate = (error, field) => error?.code === 11000 && new RegExp(field).test(String(error.message));
// A phone number belongs to one SellerQI account.
const phoneTaken = () => new HttpError(409, 'This phone number is already used by another account. Use another number, or sign in to that account.', 'PHONE_TAKEN');
class UserRepository {
    constructor(model = User) {
        this.model = model;
    }
    async withOtp(doc) {
        if (!doc)
            return undefined;
        const row = await this.ensureId(doc);
        return toRow({ ...doc, sfUserId: row.id }, await otps().findOne({ _id: row.id }));
    }
    async findById(sfUserId) {
        if (!sfUserId)
            return undefined;
        return this.withOtp(await this.model.findOne({ sfUserId }).select(FIELDS).lean());
    }
    async findByEmail(email) {
        if (!email)
            return undefined;
        return this.withOtp(await this.model.findOne({ email: String(email).trim().toLowerCase() }).select(FIELDS).lean());
    }
    async findBySellerqiId(userId) {
        return this.withOtp(await this.model.findById(userId).select(FIELDS).lean());
    }
    async findByGoogleSub(googleSub) {
        if (!googleSub)
            return undefined;
        return this.withOtp(await this.model.findOne({ googleSub }).select(FIELDS).lean());
    }
    // A SellerQI user from before the merge has no sfUserId yet: give them one the first time eStore Factory needs it. Set only when
    // still empty, so two requests at once agree on one id.
    async ensureId(doc) {
        if (doc.sfUserId)
            return toRow(doc);
        const updated = await this.model.findOneAndUpdate({ _id: doc._id, $or: [{ sfUserId: null }, { sfUserId: { $exists: false } }] }, { $set: { sfUserId: randomUUID() } }, { new: true }).select(FIELDS).lean();
        return toRow(updated || await this.model.findById(doc._id).select(FIELDS).lean());
    }
    // An address that is a member of someone else's SellerQI account signs in that way and can't have an account of its own.
    async isMemberEmail(email) {
        return Boolean(await AccountMember.exists({ email: String(email).trim().toLowerCase() }));
    }
    // A new SellerQI user, made the SellerQI way (validation, PRO package, WhatsApp = phone), plus its sign-up code if any.
    async create(data) {
        try {
            await this.model.create({
                sfUserId: data.id,
                firstName: data.firstName,
                lastName: data.lastName,
                phone: data.phone,
                whatsapp: data.phone,
                email: data.email,
                ...(data.passwordHash ? { password: data.passwordHash } : {}),
                authProvider: data.authProvider === 'google' ? 'google' : 'password',
                googleSub: data.googleSub || null,
                profilePic: data.profilePicture || '',
                allTermsAndConditionsAgreed: true,
                isVerified: Boolean(data.isVerified),
                packageType: 'PRO'
            });
        }
        catch (error) {
            if (isDuplicate(error, 'phone'))
                throw phoneTaken();
            throw error;
        }
        if (data.otpHash)
            await otps().updateOne({ _id: data.id }, { $set: { otpHash: data.otpHash, otpExpiresAt: data.otpExpiresAt, otpSentAt: data.otpSentAt || new Date(), otpAttempts: 0 } }, { upsert: true });
        const user = await this.findById(data.id);
        if (!user)
            throw new Error('Failed to create user');
        return user;
    }
    // Linking Google to an existing account. If the account was never verified, whoever registered it has not proven they own the
    // email, so any password they set is discarded (prevents pre-registration account takeover).
    async attachGoogle(user, googleSub, profilePicture) {
        await this.model.updateOne({ sfUserId: user.id }, { $set: {
                googleSub,
                ...(profilePicture ? { profilePic: profilePicture } : {}),
                isVerified: true
            }, ...(user.isVerified ? {} : { $unset: { password: '' } }) });
        if (!user.isVerified)
            await otps().deleteOne({ _id: user.id });
    }
    async setOtp(userId, otpHash, expiresAt) {
        await otps().updateOne({ _id: userId }, { $set: { otpHash, otpExpiresAt: expiresAt, otpSentAt: new Date(), otpAttempts: 0 } }, { upsert: true });
    }
    async clearOtpSentAt(userId) {
        await otps().updateOne({ _id: userId }, { $set: { otpSentAt: null } });
    }
    // Counts one guess atomically; false once the cap is reached (parallel guesses cannot exceed it).
    async reserveOtpAttempt(userId, max) {
        const result = await otps().updateOne({ _id: userId, otpAttempts: { $lt: max } }, { $inc: { otpAttempts: 1 } });
        return result.matchedCount > 0;
    }
    async invalidateOtp(userId) {
        await otps().updateOne({ _id: userId }, { $set: { otpHash: null, otpExpiresAt: null } });
    }
    async markVerified(userId) {
        await this.model.updateOne({ sfUserId: userId }, { $set: { isVerified: true } });
        await otps().deleteOne({ _id: userId });
    }
    // An earlier, never-verified sign-up with this email is replaced by the newest one.
    // If it was verified in the meantime, nothing changes and no new code is issued.
    async resetUnverified(userId, data) {
        let result;
        try {
            result = await this.model.updateOne({ sfUserId: userId, isVerified: { $ne: true } }, { $set: {
                    firstName: data.firstName, lastName: data.lastName, phone: data.phone, whatsapp: data.phone, password: data.passwordHash
                } }, { runValidators: true });
        }
        catch (error) {
            if (isDuplicate(error, 'phone'))
                throw phoneTaken();
            throw error;
        }
        if (result.matchedCount > 0)
            await this.setOtp(userId, data.otpHash, data.otpExpiresAt);
        return this.findById(userId);
    }
    async updateProfile(userId, data) {
        try {
            await this.model.updateOne({ sfUserId: userId }, { $set: { firstName: data.firstName, lastName: data.lastName, phone: data.phone, needsPhoneUpdate: false, phoneUpdateReason: null } }, { runValidators: true });
        }
        catch (error) {
            if (isDuplicate(error, 'phone'))
                throw phoneTaken();
            throw error;
        }
        return this.findById(userId);
    }
    // A new password also ends the person's SellerQI sessions on every device (its refresh tokens).
    async setPasswordHash(userId, passwordHash) {
        await this.model.updateOne({ sfUserId: userId }, { $set: { password: passwordHash, refreshTokens: [] } });
    }
}

module.exports = { UserRepository, roleOf };
