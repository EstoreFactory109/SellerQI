const { env } = require('../config/env.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { AuditService } = require('./auditService.js');
const { APP_IDS } = require('./accountService.js');
const { AppProvisioningService } = require('./appProvisioningService.js');
const { IntegrationOutboxRepository } = require('../repositories/integrationOutboxRepository.js');
// Apps whose account is pushed as soon as the person opens them: the worker sends `account.provision` to the app's internal
// API. BidBison's account is pushed when its plan starts (BillingService). SellerQI is this backend: its account is the person.
const PUSH_ON_LAUNCH = new Set(['refunzo']);
// Apps that bill the saved card (Refunzo's commission on what it recovers): starting one needs a card on file. Nothing is
// charged when the card is saved; it is the only moment, besides a BidBison plan or a Fix it package, a card is asked for.
const NEEDS_CARD_TO_START = new Set(['refunzo']);
// A card can only be saved once Stripe is set up; without it (local development) nobody is held back.
const defaultCards = {
    required: () => Boolean(env.billing.stripeSecretKey && env.billing.stripePublishableKey),
    hasCard: async (userId) => Boolean((await new (require('../repositories/accountRepository.js').AccountRepository)().paymentMethod(userId))?.stripePaymentMethodId)
};
const OUTBOX_PROVISION_TYPE = 'account.provision';
const isAppId = (value) => APP_IDS.includes(value);
// How long one person's analysis answer is reused, so several open tabs do not each ask SellerQI.
const ANALYSIS_CACHE_MS = 30_000;
const ANALYSIS_CACHE_MAX = 10_000;
class AppLaunchService {
    constructor(users = new UserRepository(), audit = new AuditService(), provisioning = new AppProvisioningService(), push = new IntegrationOutboxRepository(), readAnalysis = async () => ({ state: 'unavailable' }), now = Date.now, cards = defaultCards) {
        this.users = users;
        this.audit = audit;
        this.provisioning = provisioning;
        this.push = push;
        this.readAnalysis = readAnalysis;
        this.now = now;
        this.cards = cards;
        this.analysisCache = new Map();
    }
    // Not ready yet: for an app that takes pushed accounts, make sure one `account.provision` message is on its way.
    async ensureAccount(userId, appId) {
        const status = await this.provisioning.ensure(userId, appId);
        if (status === 'ready')
            return true;
        if (PUSH_ON_LAUNCH.has(appId) && env.apps[appId].internalUrl && !(await this.push.hasOpen(userId, appId, OUTBOX_PROVISION_TYPE))) {
            await this.push.add({ app: appId, type: OUTBOX_PROVISION_TYPE, userId });
        }
        return false;
    }
    async launch(userId, appId, asAdmin) {
        if (!isAppId(appId))
            throw new HttpError(404, 'Unknown app.');
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(401, 'Unauthorized');
        if (asAdmin && user.role !== 'admin') {
            await this.audit.record('admin_launch_denied', { userId, detail: { app: appId } });
            throw new HttpError(403, 'Admin access required.');
        }
        // SellerQI is the dashboard, served by this backend and signed in by the same login: always ready.
        if (appId === 'sellerqi') {
            await this.audit.record(asAdmin ? 'admin_app_launch' : 'app_launch', { userId, detail: { app: appId } });
            return { url: asAdmin ? env.dashboardAdminUrl : env.dashboardUrl };
        }
        const app = env.apps[appId];
        if (!app.sharedLogin)
            throw new HttpError(501, `Signing in to ${appId} from eStore Factory is not set up yet.`, 'APP_LOGIN_NOT_CONFIGURED');
        // The first start of an app that bills the card needs one saved (once the account exists, opening it never does).
        if (!asAdmin && NEEDS_CARD_TO_START.has(appId) && this.cards.required() && (await this.provisioning.status(userId, appId)) !== 'ready'
            && !(await this.cards.hasCard(userId))) {
            throw new HttpError(402, 'Add a card to start this service. Nothing is charged now.', 'CARD_REQUIRED');
        }
        // Admins open an app's admin panel with an account the app already manages; everyone else needs an account inside the app first.
        if (!asAdmin && !(await this.ensureAccount(userId, appId)))
            return { status: 'provisioning' };
        await this.audit.record(asAdmin ? 'admin_app_launch' : 'app_launch', { userId, detail: { app: appId } });
        return { url: asAdmin && app.adminUrl ? app.adminUrl : app.url };
    }
    // The services page: is SellerQI's first analysis done, so "Open my dashboard" can unlock? The account is the person's own
    // SellerQI account, so this only reads it.
    async analysis(userId) {
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(401, 'Unauthorized');
        if (user.role === 'admin')
            return { state: 'admin' };
        const cached = this.analysisCache.get(userId);
        if (cached && this.now() - cached.at < ANALYSIS_CACHE_MS)
            return cached.value;
        const value = await this.readAnalysis(userId);
        if (this.analysisCache.size >= ANALYSIS_CACHE_MAX)
            this.analysisCache.clear();
        this.analysisCache.set(userId, { at: this.now(), value });
        return value;
    }
}

module.exports = { OUTBOX_PROVISION_TYPE, NEEDS_CARD_TO_START, isAppId, ANALYSIS_CACHE_MS, AppLaunchService };
