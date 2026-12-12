const User = require('../../models/user-auth/userModel.js');
const { HttpError } = require('../utils/httpError.js');
const { ensureSfUserId, roleOf: platformRoleOf } = require('../../Services/Platform/PlatformToken.js');
// People are SellerQI's own users; sign-up, sign-in, codes and passwords are SellerQI's (controllers/user-auth). The eStore Factory
// code still under /esf-api knows a person by `sfUserId` (the subject of the shared sign-in): this reads them by it.
const FIELDS = 'sfUserId email firstName lastName phone accessType isVerified authProvider profilePic createdAt';
const roleOf = (doc) => platformRoleOf(doc);
const toRow = (doc) => doc ? {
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
    profilePicture: doc.profilePic || null,
    createdAt: doc.createdAt
} : undefined;
const isDuplicate = (error, field) => error?.code === 11000 && new RegExp(field).test(String(error.message));
// A phone number belongs to one SellerQI account.
const phoneTaken = () => new HttpError(409, 'This phone number is already used by another account. Use another number, or sign in to that account.', 'PHONE_TAKEN');
class UserRepository {
    constructor(model = User) {
        this.model = model;
    }
    async findById(sfUserId) {
        if (!sfUserId)
            return undefined;
        return toRow(await this.model.findOne({ sfUserId }).select(FIELDS).lean());
    }
    // A SellerQI user from before the merge gets an sfUserId the first time eStore Factory needs it.
    async findBySellerqiId(userId) {
        const doc = await this.model.findById(userId).select(FIELDS).lean();
        if (doc && !doc.sfUserId)
            await ensureSfUserId(doc);
        return toRow(doc);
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
}

module.exports = { UserRepository, roleOf };
