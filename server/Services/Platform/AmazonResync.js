/**
 * The person's Amazon connection changed in SellerQI (Seller Central or Ads connected again, a marketplace added, an
 * Ads profile chosen): BidBison and Refunzo got the tokens only when their account was first set up, so the same
 * account.provision message is sent again. Both apps update the stored tokens in place (no second account, no
 * duplicate rows), and the message is built when it is sent, so it always carries the latest tokens and marks.
 *   - only to an app where the person's account is ready; a pending one already has a message on its way;
 *   - one waiting message per person and app is enough (it is built when sent);
 *   - BidBison builds nothing without a plan, so a person without one is skipped there.
 * Never throws: a connection that worked in SellerQI must not fail because of the apps.
 */
const { estorefactory } = require('../../config/estorefactory.js');
const AppAccounts = require('./AppAccounts.js');
const Outbox = require('./Outbox.js');
const logger = require('../../utils/Logger.js');

const OUTBOX_PROVISION = 'account.provision';
const APPS = ['bidbison', 'refunzo'];

/** -> the apps a message was queued for. */
const resendAmazonConnection = async (userId) => {
    const queued = [];
    if (!userId) return queued;
    try {
        const esf = estorefactory();
        for (const app of APPS) {
            if (!esf.apps[app]?.internalUrl) continue;
            if ((await AppAccounts.status(userId, app)) !== 'ready') continue;
            if (await Outbox.hasOpen(userId, app, OUTBOX_PROVISION)) continue;
            await Outbox.add({ app, type: OUTBOX_PROVISION, userId });
            queued.push(app);
        }
        if (queued.length) logger.info(`[Platform] Amazon connection of ${userId} changed: sent again to ${queued.join(', ')}`);
    } catch (error) {
        logger.error(`[Platform] could not queue the Amazon connection of ${userId} for the apps: ${error.message}`);
    }
    return queued;
};

module.exports = { resendAmazonConnection };
