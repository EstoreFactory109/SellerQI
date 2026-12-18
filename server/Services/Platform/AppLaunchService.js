/**
 * "Open BidBison / Refunzo / my dashboard" on the services page. Every product reads the shared sign-in (esf_at), so
 * opening one is a plain redirect once the person has an account there:
 *   - SellerQI is this backend: the person is its user, so it always opens (their dashboard, or the admin side).
 *   - Refunzo: every open needs a saved card (its commission is charged on it; customers moved from Refunzo are asked
 *     once); the account is pushed and the page waits (202) until Refunzo confirms it.
 *   - BidBison: the account is pushed when the plan starts. Opening it again pushes it again only if that push was lost.
 * Both stay locked (409 DATA_NOT_READY) until the app has the person's first Amazon fetch, so nobody lands on empty pages.
 */
const User = require('../../models/user-auth/userModel.js');
const { estorefactory } = require('../../config/estorefactory.js');
const { roleOf } = require('./PlatformToken.js');
const AppAccounts = require('./AppAccounts.js');
const Outbox = require('./Outbox.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const APP_IDS = ['sellerqi', 'bidbison', 'refunzo'];
const OUTBOX_PROVISION = 'account.provision';
// Apps that bill the saved card: opening one needs a card on file (nothing is charged when it is saved).
const NEEDS_CARD_TO_START = new Set(['refunzo']);
// Apps whose "Open tool" waits for the person's first Amazon fetch.
const DATA_GATED = new Set(['bidbison', 'refunzo']);

const isAppId = (value) => APP_IDS.includes(value);
const refuse = (status, message, code) => Object.assign(new ApiError(status, message), { code });

const defaults = {
    // A card can only be saved once Stripe is set up; without it (local development) nobody is held back.
    cardsRequired: () => Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PUBLISHABLE_KEY),
    hasCard: async (userId) => Boolean((await require('../Billing/BillingAccounts.js').savedCard(userId))?.stripePaymentMethodId),
    // BidBison's account belongs with a plan: only someone whose plan gives access is (re-)pushed.
    hasBidBisonAccess: async (userId) => {
        const ProductSubscription = require('../../models/billing/ProductSubscriptionModel.js');
        const plans = require('../Billing/bidbisonPlans.js');
        const row = await ProductSubscription.findOne({ userId, product: 'bidbison' }).sort({ createdAt: -1 }).lean();
        return Boolean(row && plans.hasAccess(plans.appPaymentStatus(row)));
    },
    // The app's first Amazon fetch: { state, done, total } or null when the app cannot answer.
    appDataStatus: async (userId, appId) => {
        const { appDataStatusChecker } = require('./AppDataStatus.js');
        const { serviceTokens } = require('./ServiceTokens.js');
        const { sfIdOf } = require('../Billing/people.js');
        const check = appDataStatusChecker(appId)({
            internalUrl: () => estorefactory().apps[appId].internalUrl,
            mintToken: (app, scopes) => serviceTokens().mintAppToken(app, scopes),
        });
        return check(await sfIdOf(userId));
    },
};

const APP_NAMES = { bidbison: 'BidBison', refunzo: 'Refunzo' };
// The services page keeps Open tool locked until the person's Amazon data is in, so nobody lands on empty pages.
const notReadyYet = (appId) => refuse(409, `We are still loading your Amazon data into ${APP_NAMES[appId]}. It opens as soon as it is ready.`, 'DATA_NOT_READY');

class AppLaunchService {
    constructor(deps = {}) {
        this.deps = { ...defaults, ...deps };
    }

    /**
     * Not ready yet: make sure one account.provision message is on its way. Returns true once the account is ready.
     * A message the app refused, or that ran out of retries, marks the account failed (AppSync); asking again here
     * queues a new one, up to AppAccounts.MAX_PROVISIONING_ATTEMPTS.
     */
    async ensureAccount(userId, appId) {
        if (appId === 'bidbison' && !(await this.deps.hasBidBisonAccess(userId))) {
            // a data-only account (central fetch) is no access: the person has no BidBison plan
            return (await AppAccounts.customerStatus(userId, appId)) === 'ready';
        }
        const status = await AppAccounts.ensure(userId, appId);
        if (status === 'ready') return true;
        if (estorefactory().apps[appId].internalUrl && !(await Outbox.hasOpen(userId, appId, OUTBOX_PROVISION))) {
            await Outbox.add({ app: appId, type: OUTBOX_PROVISION, userId });
        }
        return false;
    }

    /** -> { url } to open now, or { status: 'provisioning' } while the account inside the app is being set up. */
    async launch(userId, appId, asAdmin) {
        if (!isAppId(appId)) throw new ApiError(404, 'Unknown app.');
        const user = await User.findById(userId).select('accessType').lean();
        if (!user) throw new ApiError(401, 'Unauthorized');
        if (asAdmin && roleOf(user) !== 'admin') {
            logger.warn(`[Platform] admin launch of ${appId} refused for ${userId}`);
            throw new ApiError(403, 'Admin access required.');
        }
        const esf = estorefactory();
        if (appId === 'sellerqi') return { url: asAdmin ? esf.dashboardAdminUrl : esf.dashboardUrl };
        const app = esf.apps[appId];
        if (!app.sharedLogin) throw refuse(501, `Signing in to ${appId} from eStore Factory is not set up yet.`, 'APP_LOGIN_NOT_CONFIGURED');
        if (asAdmin) return { url: app.adminUrl || app.url };
        // An app that bills the card needs one saved, on every open: customers moved from the app with their card left behind are asked once.
        if (NEEDS_CARD_TO_START.has(appId) && this.deps.cardsRequired() && !(await this.deps.hasCard(userId))) {
            throw refuse(402, 'Add a card to start this service. Nothing is charged now.', 'CARD_REQUIRED');
        }
        if (!(await this.ensureAccount(userId, appId))) return { status: 'provisioning' };
        if (DATA_GATED.has(appId) && (await this.data(userId, appId)).state !== 'ready') throw notReadyYet(appId);
        logger.info(`[Platform] ${userId} opened ${appId}`);
        return { url: app.url };
    }

    /** 'none' | 'pending' | 'ready' | 'failed' ('ready' for SellerQI, which is this backend). */
    async status(userId, appId) {
        if (!isAppId(appId)) throw new ApiError(404, 'Unknown app.');
        return appId === 'sellerqi' ? 'ready' : AppAccounts.customerStatus(userId, appId);
    }

    /**
     * BidBison and Refunzo: whether the person's Amazon data is in. -> { state, done, total } with state
     * 'start' (Refunzo, not started yet: its button starts it) | 'setup' (account on its way) | 'setup_failed' | 'loading'
     * | 'delayed' | 'ready'. Once the app says ready it is remembered and never asked again. The app not answering =
     * 'loading' (locked; the page asks again later). Other apps are always 'ready'.
     * Refunzo also says `amazon: 'reconnect' | 'none'` when none of the person's Amazon connections works there; the services page
     * then asks them to connect Amazon again (it is asked even after the data was ready once, since a connection can stop working).
     */
    async data(userId, appId) {
        if (!DATA_GATED.has(appId)) return { state: 'ready', done: 0, total: 0 };
        const found = await AppAccounts.find(userId, appId);
        // an account that only holds the person's data for eStore Factory is not one they started
        const account = found?.dataOnly ? null : found;
        if (account?.dataReadyAt) {
            if (appId !== 'refunzo') return { state: 'ready', done: 0, total: 0 };
            const health = (await this.deps.appDataStatus(userId, appId))?.amazon;
            return { state: 'ready', done: 0, total: 0, ...(health === 'reconnect' || health === 'none' ? { amazon: health } : {}) };
        }
        // Refunzo has no plan: it is started from its card, which asks for the account.
        if (!account && appId === 'refunzo') return { state: 'start', done: 0, total: 0 };
        if (!account || account.status === 'pending') return { state: 'setup', done: 0, total: 0 };
        if (account.status === 'failed') return { state: 'setup_failed', done: 0, total: 0 };
        const answer = await this.deps.appDataStatus(userId, appId);
        if (!answer) return { state: 'loading', done: 0, total: 0 };
        if (answer.state === 'ready') {
            await AppAccounts.markDataReady(userId, appId);
            logger.info(`[Platform] ${APP_NAMES[appId]} data of ${userId} is in; Open tool unlocked`);
        }
        return answer;
    }
}

module.exports = { APP_IDS, OUTBOX_PROVISION, NEEDS_CARD_TO_START, DATA_GATED, isAppId, AppLaunchService };
