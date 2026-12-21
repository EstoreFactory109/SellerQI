/**
 * Central fetch (Phase 2): every eStore Factory customer with an Amazon connection gets a data-only account in BidBison
 * and Refunzo, so each app fetches its own kind of data (BidBison Ads, Refunzo ledger/reimbursements/shipments) for
 * everyone, subscribed or not. The person is not the app's customer: the account carries dataOnly, so the app sends no
 * e-mails, bills nothing and shows nothing, and SellerQI's services page and billing ignore it (AppAccounts.customerStatus).
 * When the customer starts the app, AppAccounts.ensure makes it theirs; the data is already there.
 *
 * Off unless ESF_DATA_ONLY_ACCOUNTS=true. New connections are handled at once (`wantFor`, from resendAmazonConnection);
 * existing customers are added gradually by `backfill`, ESF_DATA_ONLY_PER_HOUR (default 20) people an hour, and only
 * people eStore Factory serves, only in the apps it serves them in (ServedAccounts.js: a live Pro plan or agency client
 * with a working connection; one-time cleanup of existing accounts, Dec 2026). Lite and lapsed people get none.
 */
const { estorefactory } = require('../../config/estorefactory.js');
const AppAccounts = require('./AppAccounts.js');
const Outbox = require('./Outbox.js');
const { listAccountsWithTokens, amazonOf } = require('./AmazonConnection.js');
const ServedAccounts = require('./ServedAccounts.js');
const logger = require('../../utils/Logger.js');

const OUTBOX_PROVISION = 'account.provision';
const enabled = () => process.env.ESF_DATA_ONLY_ACCOUNTS === 'true';
const perHour = () => Math.max(1, parseInt(process.env.ESF_DATA_ONLY_PER_HOUR || '20', 10) || 20);

/** What each app needs before it can fetch anything: Refunzo a Seller Central connection it can renew, BidBison an Ads one. */
const fetchableIn = (accounts) => ({
    refunzo: amazonOf(accounts, { app: 'refunzo' }).spApi.some((sp) => sp.sellingPartnerId),
    bidbison: amazonOf(accounts, { app: 'bidbison' }).ads.length > 0,
});

const defaults = { accounts: listAccountsWithTokens, appAccounts: AppAccounts, outbox: Outbox, apps: () => estorefactory().apps, served: ServedAccounts.servedForUser };

/**
 * Gives the person a data-only account in each app that can fetch for them and does not hold them yet.
 * Never touches an account they already have. `only` (an app list) limits the apps considered. -> the apps queued. Never throws.
 */
const wantFor = async (userId, deps = {}) => {
    const d = { ...defaults, ...deps };
    const queued = [];
    if (!userId || !enabled()) return queued;
    try {
        const apps = d.apps();
        const can = fetchableIn(await d.accounts(userId));
        for (const app of ['refunzo', 'bidbison']) {
            if (Array.isArray(d.only) && !d.only.includes(app)) continue;
            if (!apps[app]?.internalUrl || !can[app]) continue;
            if ((await d.appAccounts.status(userId, app)) !== 'none') continue;
            await d.appAccounts.requestDataOnly(userId, app);
            if (!(await d.outbox.hasOpen(userId, app, OUTBOX_PROVISION))) await d.outbox.add({ app, type: OUTBOX_PROVISION, userId });
            queued.push(app);
        }
        if (queued.length) logger.info(`[Platform] central fetch: data-only account for ${userId} in ${queued.join(', ')}`);
    } catch (error) {
        logger.error(`[Platform] could not queue data-only accounts for ${userId}: ${error.message}`);
    }
    return queued;
};

/**
 * One gradual round: gives up to `limit` served people (ServedAccounts.js) the accounts they are missing, only in the
 * apps they are served in. -> { checked, queued } (people looked at, people who got at least one account).
 */
const backfill = async ({ limit = perHour(), candidates, ...deps } = {}) => {
    if (!enabled()) return { checked: 0, queued: 0 };
    const d = { ...defaults, ...deps };
    const people = await (candidates || peopleMissingAnAccount)();
    // `limit` people get accounts per round; someone whose connection serves no app is only looked at
    let queued = 0;
    let checked = 0;
    for (const userId of people) {
        if (queued >= limit) break;
        checked++;
        const only = ServedAccounts.appsOf(await d.served(userId));
        if (!only.length) continue;
        if ((await wantFor(userId, { ...deps, only })).length) queued++;
    }
    if (queued) logger.info(`[Platform] central fetch backfill: ${queued} people given data-only accounts (${checked} looked at)`);
    return { checked, queued };
};

/** Served-plan people with a Seller Central connection and no account in BidBison or in Refunzo, oldest connection first. */
const peopleMissingAnAccount = async () => {
    const Seller = require('../../models/user-auth/sellerCentralModel.js');
    const AppAccount = require('../../models/platform/AppAccountModel.js');
    const User = require('../../models/user-auth/userModel.js');
    const servedPlan = new Set((await User.find(ServedAccounts.SERVED_PLAN_QUERY).select('_id').lean()).map((u) => String(u._id)));
    // $elemMatch: a seller with one connected marketplace counts. `'sellerAccount.spiRefreshToken': { $nin: [...] }` left out
    // everyone who also had an unconnected marketplace (6 served people, Dec 2026).
    const connected = (await Seller.find({ sellerAccount: { $elemMatch: { spiRefreshToken: { $nin: [null, ''] } } } }).sort({ createdAt: 1 }).select('User').lean())
        .filter((s) => servedPlan.has(String(s.User)));
    const users = [...new Set(connected.map((s) => String(s.User)).filter(Boolean))];
    const counts = await AppAccount.aggregate([{ $match: { userId: { $in: connected.map((s) => s.User) } } }, { $group: { _id: '$userId', n: { $sum: 1 } } }]);
    const full = new Set(counts.filter((c) => c.n >= 2).map((c) => String(c._id)));
    return users.filter((u) => !full.has(u));
};

/**
 * The person is being deleted: tell every app that holds an account for them to stop fetching. Each app closes only a
 * data-only account and keeps a customer's own. The messages carry no user id, so the purge (which deletes the person's
 * outbox rows) leaves them, and they name the person by sfUserId. Call BEFORE the user is removed. -> the apps told. Never throws.
 */
const closeFor = async (userId, deps = {}) => {
    const d = {
        user: (id) => require('../../models/user-auth/userModel.js').findById(id).select('sfUserId').lean(),
        appAccounts: (id) => require('../../models/platform/AppAccountModel.js').find({ userId: id }).select('app').lean(),
        outbox: Outbox,
        ...deps,
    };
    const told = [];
    try {
        const user = await d.user(userId);
        if (!user || !user.sfUserId) return told;
        const apps = [...new Set((await d.appAccounts(userId)).map((a) => a.app))].filter((app) => AppAccounts.PUSHED_APPS.includes(app));
        for (const app of apps) {
            await d.outbox.add({ app, type: 'account.close', userId: null, data: { sfUserId: user.sfUserId } });
            told.push(app);
        }
        if (told.length) logger.info(`[Platform] ${userId} is being deleted: told ${told.join(', ')} to stop fetching`);
    } catch (error) {
        logger.error(`[Platform] could not tell the apps that ${userId} is deleted: ${error.message}`);
    }
    return told;
};

module.exports = { enabled, perHour, fetchableIn, wantFor, backfill, peopleMissingAnAccount, closeFor };
