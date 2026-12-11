const { randomUUID } = require('crypto');
const User = require('../../models/user-auth/userModel.js');
// People are SellerQI's own users. The eStore Factory code knows a person by `sfUserId` (a UUID): it is the `sub` of the
// common login, the userId of every billing row, and the id BidBison and Refunzo store. SellerQI's Mongo _id stays SellerQI's.
const FIELDS = 'sfUserId email firstName lastName phone accessType isVerified authProvider profilePic createdAt';
// eStore Factory's "admin" is SellerQI's super admin.
const roleOf = (doc) => (doc.accessType === 'superAdmin' ? 'admin' : 'user');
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
    authProvider: doc.authProvider || 'local',
    profilePicture: doc.profilePic || null,
    createdAt: doc.createdAt
} : undefined;
class UserRepository {
    constructor(model = User) {
        this.model = model;
    }
    async findById(sfUserId) {
        if (!sfUserId)
            return undefined;
        return toRow(await this.model.findOne({ sfUserId }).select(FIELDS).lean());
    }
    async findByEmail(email) {
        if (!email)
            return undefined;
        return this.ensureId(await this.model.findOne({ email: String(email).trim().toLowerCase() }).select(FIELDS).lean());
    }
    async findBySellerqiId(userId) {
        return this.ensureId(await this.model.findById(userId).select(FIELDS).lean());
    }
    // A SellerQI user from before the merge has no sfUserId yet: give them one the first time eStore Factory needs it. Set only
    // when still empty, so two requests at once agree on one id.
    async ensureId(doc) {
        if (!doc)
            return undefined;
        if (doc.sfUserId)
            return toRow(doc);
        const updated = await this.model.findOneAndUpdate({ _id: doc._id, $or: [{ sfUserId: null }, { sfUserId: { $exists: false } }] }, { $set: { sfUserId: randomUUID() } }, { new: true }).select(FIELDS).lean();
        return toRow(updated || await this.model.findById(doc._id).select(FIELDS).lean());
    }
}

module.exports = { UserRepository, roleOf };
