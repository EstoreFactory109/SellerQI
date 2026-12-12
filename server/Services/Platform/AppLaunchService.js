/**
 * "Open BidBison / Refunzo / my dashboard" on the services page. Every product reads the shared sign-in (esf_at), so
 * opening one is a plain redirect once the person has an account there:
 *   - SellerQI is this backend: the person is its user, so it always opens (their dashboard, or the admin side).
 *   - Refunzo: the first open needs a saved card (its commission is charged on it); then the account is pushed and
 *     the page waits (202) until Refunzo confirms it.
 *   - BidBison: the account is pushed when the plan starts. Opening it again pushes it again only if that push was lost.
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
// Apps that bill the saved card: starting one needs a card on file (nothing is charged when it is saved).
const NEEDS_CARD_TO_START = new Set(['refunzo']);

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
};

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
            return (await AppAccounts.status(userId, appId)) === 'ready';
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
        // The first start of an app that bills the card needs one saved (once the account exists, opening it never does).
        if (NEEDS_CARD_TO_START.has(appId) && this.deps.cardsRequired() && (await AppAccounts.status(userId, appId)) !== 'ready'
            && !(await this.deps.hasCard(userId))) {
            throw refuse(402, 'Add a card to start this service. Nothing is charged now.', 'CARD_REQUIRED');
        }
        if (!(await this.ensureAccount(userId, appId))) return { status: 'provisioning' };
        logger.info(`[Platform] ${userId} opened ${appId}`);
        return { url: app.url };
    }

    /** 'none' | 'pending' | 'ready' | 'failed' ('ready' for SellerQI, which is this backend). */
    async status(userId, appId) {
        if (!isAppId(appId)) throw new ApiError(404, 'Unknown app.');
        return appId === 'sellerqi' ? 'ready' : AppAccounts.status(userId, appId);
    }
}

module.exports = { APP_IDS, OUTBOX_PROVISION, NEEDS_CARD_TO_START, isAppId, AppLaunchService };
