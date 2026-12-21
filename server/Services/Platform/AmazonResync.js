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
        // central fetch: the apps that do not hold the person yet get a data-only account (off unless ESF_DATA_ONLY_ACCOUNTS)
        await require('./DataOnlyAccounts.js').wantFor(userId);
    } catch (error) {
        logger.error(`[Platform] could not queue the Amazon connection of ${userId} for the apps: ${error.message}`);
    }
    return queued;
};

/**
 * SellerQI's first fetch for this person finished: tell Refunzo to start the first fetch it held back for it
 * (account.provision says waitForSellerQi while SellerQI's first fetch runs). Refunzo stops waiting on its own after a few
 * hours, so a lost message only delays it. Never throws.
 */
const releaseRefunzoFirstFetch = async (userId) => {
    if (!userId) return false;
    try {
        if (!estorefactory().apps.refunzo?.internalUrl) return false;
        if ((await AppAccounts.status(userId, 'refunzo')) !== 'ready') return false;
        if (await Outbox.hasOpen(userId, 'refunzo', 'first-fetch.release')) return false;
        await Outbox.add({ app: 'refunzo', type: 'first-fetch.release', userId });
        logger.info(`[Platform] first fetch of ${userId} done: Refunzo may start its own`);
        return true;
    } catch (error) {
        logger.error(`[Platform] could not tell Refunzo that the first fetch of ${userId} is done: ${error.message}`);
        return false;
    }
};

module.exports = { resendAmazonConnection, releaseRefunzoFirstFetch };
