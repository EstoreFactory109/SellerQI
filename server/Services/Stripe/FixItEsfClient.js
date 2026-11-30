/**
 * Buying any Fix it package (Trial, Standard or Accelerated) makes the buyer an ESF client,
 * for good: the ESF pages open to them and stay open.
 *
 *   enroll — on every paid Fix it period: an account that is not an ESF client becomes one
 *            (esfViaFixIt marks that a purchase did it); every buyer gets fixItHistory.
 *
 * Nothing takes it away automatically when a Trial is finished or a subscription ends —
 * only ESF staff can. (An earlier version released them back to a normal seller.)
 */
const UserModel = require('../../models/user-auth/userModel.js');
const logger = require('../../utils/Logger.js');

const enroll = async (userId) => {
    await UserModel.updateOne({ _id: userId, fixItHistory: { $ne: true } }, { $set: { fixItHistory: true } });
    const made = await UserModel.updateOne(
        { _id: userId, isEsfClient: { $ne: true } },
        { $set: { isEsfClient: true, esfViaFixIt: true, esfAddedBy: null } }
    );
    if (made.modifiedCount) logger.info(`[FixItEsfClient] ${userId} is now an ESF client (Fix it purchase)`);
    return Boolean(made.modifiedCount);
};

module.exports = { enroll };
