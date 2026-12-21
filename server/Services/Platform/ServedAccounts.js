/**
 * Central fetch, one-time cleanup of existing accounts (Dec 2026): who eStore Factory still downloads Ads (BidBison) and
 * refund data (Refunzo) for. Only people who really use SellerQI's dashboard are "served":
 *   - their plan: verified, Pro active or on trial, or an agency client (the same people SellerQI's own daily fetch runs
 *     for, UserSchedulingService.getUsersNeedingDailyUpdate, narrowed to plans that are live);
 *   - their connection: BidBison needs a working Ads connection (token, profile, not revoked), Refunzo a working Seller
 *     Central one (token, not revoked, made with a client Refunzo can renew, so not BidBison's own).
 * BidBison and Refunzo keep fetching a served person's account whatever its own plan says (POST /accounts/served).
 * Everyone else's linked account in those apps keeps its own rules (paying / trial / agency client in BidBison; the
 * one-time active list in Refunzo). New customers are unchanged: they get data-only accounts (DataOnlyAccounts.wantFor).
 */
const Outbox = require('./Outbox.js');
const logger = require('../../utils/Logger.js');

const LIVE_PRO = ['active', 'trialing'];
const APPS = ['bidbison', 'refunzo'];
const OUTBOX_SERVED = 'account.served';

/** True when the person's SellerQI plan is one eStore Factory serves. */
const servedPlan = (user) => Boolean(user && user.isVerified && (
    user.isAgencyClient === true
    || (user.packageType === 'PRO' && (LIVE_PRO.includes(user.subscriptionStatus) || user.isInTrialPeriod === true))
));

/** The same rule as a MongoDB filter on users. */
const SERVED_PLAN_QUERY = {
    isVerified: true,
    $or: [
        { isAgencyClient: true },
        { packageType: 'PRO', subscriptionStatus: { $in: LIVE_PRO } },
        { packageType: 'PRO', isInTrialPeriod: true },
    ],
};

/** Which app a seller document's connections can serve: { bidbison, refunzo }. */
const servedConnections = (seller) => {
    const accounts = Array.isArray(seller?.sellerAccount) ? seller.sellerAccount.filter(Boolean) : [];
    return {
        bidbison: accounts.some((a) => a.adsRefreshToken && a.ProfileId && !a.adsAuthRevokedAt),
        refunzo: accounts.some((a) => a.spiRefreshToken && !a.spiAuthRevokedAt && a.spApiCredentials !== 'bidbison'),
    };
};

/** { bidbison, refunzo }: true where eStore Factory serves this person in that app. */
const servedFor = (user, seller) => (servedPlan(user) ? servedConnections(seller) : { bidbison: false, refunzo: false });

const USER_FIELDS = 'isVerified packageType subscriptionStatus isInTrialPeriod isAgencyClient sfUserId';
const SELLER_FIELDS = {
    'sellerAccount.adsRefreshToken': 1, 'sellerAccount.ProfileId': 1, 'sellerAccount.adsAuthRevokedAt': 1,
    'sellerAccount.spiRefreshToken': 1, 'sellerAccount.spiAuthRevokedAt': 1, 'sellerAccount.spApiCredentials': 1,
};

const defaults = {
    user: (userId) => require('../../models/user-auth/userModel.js').findById(userId).select(USER_FIELDS).lean(),
    // The newest seller document, as AmazonConnection reads it.
    seller: (userId) => require('../../models/user-auth/sellerCentralModel.js').findOne({ User: userId }, SELLER_FIELDS).sort({ createdAt: -1 }).lean(),
    outbox: Outbox,
};

/** servedFor for a SellerQI user id; nobody = served nowhere. */
const servedForUser = async (userId, deps = {}) => {
    const d = { ...defaults, ...deps };
    const user = userId && await d.user(userId);
    if (!user) return { bidbison: false, refunzo: false };
    return servedFor(user, servedPlan(user) ? await d.seller(userId) : null);
};

/** The apps (of `apps`) where `served` is true. */
const appsOf = (served, apps = APPS) => apps.filter((app) => served && served[app]);

/**
 * Tells each served app to keep fetching this person's account: queues `account.served` (served: true). An app that
 * holds no account for them answers "unknown" and nothing changes. Never throws. -> the apps told.
 */
const markServed = async (userId, deps = {}) => {
    const d = { ...defaults, ...deps };
    const told = [];
    try {
        const apps = appsOf(await servedForUser(userId, d));
        for (const app of apps) {
            await d.outbox.add({ app, type: OUTBOX_SERVED, userId, data: { served: true } });
            told.push(app);
        }
        if (told.length) logger.info(`[Platform] ${userId} is served: told ${told.join(', ')} to keep fetching`);
    } catch (error) {
        logger.error(`[Platform] could not mark ${userId} as served: ${error.message}`);
    }
    return told;
};

module.exports = { APPS, OUTBOX_SERVED, SERVED_PLAN_QUERY, servedPlan, servedConnections, servedFor, servedForUser, appsOf, markServed };
