const { env } = require('../config/env.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { AuditService } = require('./auditService.js');
const { APP_IDS } = require('./appProvisioningService.js');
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
    required: () => Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PUBLISHABLE_KEY),
    // Refunzo needs the saved card (its commission is charged on it). The launcher knows the person by sfUserId.
    hasCard: async (sfUserId) => {
        const userId = await require('../../Services/Billing/people.js').userIdForSf(sfUserId);
        return Boolean(userId && (await require('../../Services/Billing/BillingAccounts.js').savedCard(userId))?.stripePaymentMethodId);
    }
};
const OUTBOX_PROVISION_TYPE = 'account.provision';
const isAppId = (value) => APP_IDS.includes(value);
class AppLaunchService {
    constructor(users = new UserRepository(), audit = new AuditService(), provisioning = new AppProvisioningService(), push = new IntegrationOutboxRepository(), now = Date.now, cards = defaultCards) {
        this.users = users;
        this.audit = audit;
        this.provisioning = provisioning;
        this.push = push;
        this.now = now;
        this.cards = cards;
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
}

module.exports = { OUTBOX_PROVISION_TYPE, NEEDS_CARD_TO_START, isAppId, AppLaunchService };
