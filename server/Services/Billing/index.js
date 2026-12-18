/**
 * eStore Factory billing, wired to SellerQI's Stripe account (STRIPE_SECRET_KEY,
 * STRIPE_PUBLISHABLE_KEY) and to the messages sent to BidBison and Refunzo.
 *
 * Built on first use, so settings are read after the server has loaded its environment.
 */
const { StripeGateway } = require('./StripeGateway.js');
const { BidBisonBillingService } = require('./BidBisonBillingService.js');
const { RefunzoCommissionService } = require('./RefunzoCommissionService.js');
const { pricesFromEnv } = require('./bidbisonPlans.js');

let gatewayInstance;
let bidbison;
let refunzo;

/** The Stripe gateway, or null while STRIPE_SECRET_KEY is unset (then nobody can pay, and the pages say so). */
const gateway = () => {
    if (gatewayInstance === undefined) gatewayInstance = process.env.STRIPE_SECRET_KEY ? new StripeGateway(process.env.STRIPE_SECRET_KEY) : null;
    return gatewayInstance;
};

/** Messages to one app, through the outbox the background worker sends from (keyed by SellerQI's user id). */
const appMessages = (app) => {
    const AppAccounts = require('../Platform/AppAccounts.js');
    const Outbox = require('../Platform/Outbox.js');
    return {
        ensureAccount: (userId) => AppAccounts.ensure(userId, app),
        // a data-only account (central fetch) is not ready for billing: the plan's start sets it up as the customer's
        accountReady: async (userId) => (await AppAccounts.customerStatus(userId, app)) === 'ready',
        ...Outbox.forApp(app),
    };
};

/** Asks BidBison whether the person still pays it directly (skipped while APP_BIDBISON_INTERNAL_URL is unset). */
const bidbisonSelfServe = () => {
    const { bidbisonSelfServeChecker } = require('../Platform/BidBisonSelfServe.js');
    const { serviceTokens } = require('../Platform/ServiceTokens.js');
    const { estorefactory } = require('../../config/estorefactory.js');
    const User = require('../../models/user-auth/userModel.js');
    const { sfIdOf } = require('./people.js');
    const check = bidbisonSelfServeChecker({
        internalUrl: () => estorefactory().apps.bidbison.internalUrl,
        mintToken: (app, scopes) => serviceTokens().mintAppToken(app, scopes),
    });
    return async (userId) => {
        const user = await User.findById(userId).select('email').lean();
        return check({ sfUserId: await sfIdOf(userId), email: user?.email });
    };
};

const bidbisonBilling = () => {
    if (!bidbison) {
        bidbison = new BidBisonBillingService({
            gateway: gateway(),
            prices: pricesFromEnv(),
            publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || null,
            apps: appMessages('bidbison'),
            selfServe: bidbisonSelfServe(),
        });
    }
    return bidbison;
};

const refunzoCommission = () => {
    if (!refunzo) {
        refunzo = new RefunzoCommissionService({
            gateway: gateway(),
            rate: Number(process.env.REFUNZO_COMMISSION_RATE || '0.15'),
            noticeDays: Number(process.env.REFUNZO_COMMISSION_NOTICE_DAYS || '5'),
            apps: appMessages('refunzo'),
        });
    }
    return refunzo;
};

module.exports = { gateway, bidbisonBilling, refunzoCommission };
