/**
 * SellerQI's user id <-> the eStore Factory id (sfUserId) BidBison and Refunzo know a person by.
 * Billing keeps SellerQI's user id; messages to the other apps carry the sfUserId.
 */
const User = require('../../models/user-auth/userModel.js');
const { ensureSfUserId } = require('../Platform/PlatformToken.js');
const { ApiError } = require('../../utils/ApiError.js');

/** The person's sfUserId, given one the first time it is needed (a SellerQI account from before the merge). */
const sfIdOf = async (userId) => {
    const user = await User.findById(userId).select('sfUserId email firstName lastName').lean();
    if (!user) throw new ApiError(404, 'User not found.');
    return user.sfUserId || ensureSfUserId(user);
};

/** SellerQI's user id for an sfUserId, or null. */
const userIdForSf = async (sfUserId) => {
    if (!sfUserId) return null;
    const user = await User.findOne({ sfUserId: String(sfUserId) }).select('_id').lean();
    return user ? String(user._id) : null;
};

module.exports = { sfIdOf, userIdForSf };
