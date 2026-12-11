const { env } = require('../config/env.js');
const { BillingService } = require('../services/billingService.js');
const { RefunzoBillingService } = require('../services/refunzoBillingService.js');
const { SellerqiBillingService } = require('../services/sellerqiBillingService.js');
const { StripeSdkGateway } = require('./stripeGateway.js');
const { bidbisonSelfServeChecker } = require('./bidbisonSelfServe.js');
const { serviceTokens } = require('../routes/oauthRoutes.js');
// Billing is switched on by setting STRIPE_SECRET_KEY. Without it the plans page still lists the packages but nobody can pay.
const gateway = env.billing.stripeSecretKey ? new StripeSdkGateway(env.billing.stripeSecretKey, env.billing.stripeWebhookSecret) : null;
// SellerQI's Fix it packages: bought from SellerQI's Tasks page over the internal API, charged on the same Stripe customer and card.
const sellerqiBilling = new SellerqiBillingService({ gateway, publishableKey: env.billing.stripePublishableKey || null });
// Refunzo's monthly commission: usage reported over the internal API, invoiced and charged by the worker (pnpm dev:worker).
const refunzoBilling = new RefunzoBillingService({ gateway, rate: env.billing.refunzo.commissionRate, noticeDays: env.billing.refunzo.noticeDays });
const billingService = new BillingService({ prices: env.billing.bidbison.prices, collectCard: env.billing.bidbison.collectCard, clientOrigin: env.portalOrigin, publishableKey: env.billing.stripePublishableKey }, gateway, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [sellerqiBilling, refunzoBilling], 
// Asks BidBison whether the person still pays it directly before starting a plan (skipped while APP_BIDBISON_INTERNAL_URL is unset).
bidbisonSelfServeChecker({ internalUrl: () => env.apps.bidbison.internalUrl, mintToken: (app, scopes) => serviceTokens().mintAppToken(app, scopes) }));

module.exports = { sellerqiBilling, refunzoBilling, billingService };
