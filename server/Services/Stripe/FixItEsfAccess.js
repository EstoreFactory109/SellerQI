/**
 * Has a Fix it buyer shared their Seller Central access with eStore Factory? The team cannot
 * start until they have. After paying, a buyer who has not is sent to the access guide
 * (/fix-it/share-access); its "Completed" button lands here.
 *
 *   isShared   — whether the buyer has said so (User.esfAccessSharedAt).
 *   markShared — records it once and tells the team (same recipients as the purchase email)
 *                to check the access in Seller Central. Only buyers — someone with a paid
 *                Fix it purchase — can mark it.
 *
 * Tracked once per user, whichever marketplace: the guide's link is the same for all.
 */
const UserModel = require('../../models/user-auth/userModel.js');
const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
const { sendEsfAccessSharedEmail } = require('../Email/SendFixItPurchaseEmail.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const isShared = async (userId) => {
    const user = await UserModel.findById(userId).select('esfAccessSharedAt').lean();
    return Boolean(user?.esfAccessSharedAt);
};

/** @returns {Promise<{ esfAccessSharedAt: Date }>} */
const markShared = async (userId) => {
    const bought = await FixItPurchase.exists({ userId, status: 'paid' });
    if (!bought) throw new ApiError(403, 'Sharing access is only needed after buying a Fix it package.');

    const updated = await UserModel.findOneAndUpdate(
        { _id: userId, esfAccessSharedAt: null },
        { $set: { esfAccessSharedAt: new Date() } },
        { new: true }
    ).select('esfAccessSharedAt').lean();

    if (!updated) {
        // Already marked (a second click, another tab): nothing more to do.
        const user = await UserModel.findById(userId).select('esfAccessSharedAt').lean();
        if (!user) throw new ApiError(404, 'User not found');
        return { esfAccessSharedAt: user.esfAccessSharedAt };
    }

    logger.info(`[FixIt] ${userId} says Seller Central access is shared with ESF`);
    // The seller should not wait on SES; a failed email is logged (EmailLogs) for follow-up.
    sendEsfAccessSharedEmail(userId, updated.esfAccessSharedAt)
        .catch((error) => logger.error(`[FixIt] access-shared email for ${userId} failed: ${error.message}`));
    return { esfAccessSharedAt: updated.esfAccessSharedAt };
};

module.exports = { isShared, markShared };
