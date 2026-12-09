/**
 * "Fix it" package purchases (Tasks page).
 *   POST /app/stripe/fix-it/checkout  { packageId, openTasks?, monthlyRecoverable?, atStakeCurrency? }  → { url }
 *   GET  /app/stripe/fix-it/confirm?session_id=cs_…                                  → { status, purchase? }
 *   GET  /app/stripe/fix-it/availability                → which packages this marketplace can still buy
 *   GET  /app/stripe/fix-it/subscriptions               → the seller's Fix it subscriptions (all marketplaces)
 *   POST /app/stripe/fix-it/subscriptions/:id/cancel    → cancels at the end of the paid month
 *   POST /app/stripe/fix-it/subscriptions/:id/resume    → undoes that, before the month ends
 *   POST /app/stripe/fix-it/subscriptions/:id/portal    → { url } of Stripe's portal (update card)
 *   POST /app/stripe/fix-it/esf-access                  → the buyer has shared Seller Central access with ESF
 * The rules live in Services/Stripe/FixItCheckoutService.js and FixItSubscriptionService.js.
 *
 * Accounts eStore Factory provisioned (User.sfUserId) are billed by eStore Factory instead
 * (Services/Stripe/FixItEsfBilling.js): same endpoints and answers, the card saved there, no
 * Stripe Checkout. The success page then confirms with ?esf=<ref> instead of ?session_id=.
 */
const asyncHandler = require('../../utils/AsyncHandler.js');
const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const logger = require('../../utils/Logger.js');
const FixItCheckoutService = require('../../Services/Stripe/FixItCheckoutService.js');
const FixItSubscriptionService = require('../../Services/Stripe/FixItSubscriptionService.js');
const { availabilityFor } = require('../../Services/Stripe/FixItAvailability.js');
const FixItEsfAccess = require('../../Services/Stripe/FixItEsfAccess.js');
const FixItEsfBilling = require('../../Services/Stripe/FixItEsfBilling.js');

const fail = (res, error, fallback) => {
    if (error instanceof ApiError) {
        if (error.statusCode >= 500) logger.error(error);
        return res.status(error.statusCode).json(new ApiResponse(error.statusCode, null, error.message));
    }
    logger.error(`[FixIt] ${fallback}: ${error?.message}`);
    return res.status(500).json(new ApiResponse(500, null, fallback));
};

const createFixItCheckout = asyncHandler(async (req, res) => {
    try {
        const { packageId, openTasks, monthlyRecoverable, atStakeCurrency } = req.body || {};
        const input = { packageId, openTasks, monthlyRecoverable, atStakeCurrency, country: req.country || null, region: req.region || null };
        const sfUserId = await FixItEsfBilling.esfPersonOf(req.userId);
        const data = sfUserId
            ? await FixItEsfBilling.purchase(req.userId, sfUserId, input)
            : await FixItCheckoutService.createFixItCheckout(req.userId, input);
        return res.status(200).json(new ApiResponse(200, data, 'Checkout session created'));
    } catch (error) {
        return fail(res, error, 'Could not start checkout. Please try again.');
    }
});

const confirmFixItPurchase = asyncHandler(async (req, res) => {
    try {
        const data = req.query.esf
            ? await FixItEsfBilling.confirm(req.userId, await requireEsfPerson(req.userId), req.query.esf)
            : await FixItCheckoutService.confirmFixItPurchase(req.query.session_id, req.userId);
        return res.status(200).json(new ApiResponse(200, data, 'OK'));
    } catch (error) {
        return fail(res, error, 'Could not confirm the payment');
    }
});

const handle = (fn, fallback) => asyncHandler(async (req, res) => {
    try {
        return res.status(200).json(new ApiResponse(200, await fn(req), 'OK'));
    } catch (error) {
        return fail(res, error, fallback);
    }
});

/** The confirm link of an eStore Factory purchase only works for an account billed there. */
const requireEsfPerson = async (userId) => {
    const sfUserId = await FixItEsfBilling.esfPersonOf(userId);
    if (!sfUserId) throw new ApiError(404, 'Payment not found');
    return sfUserId;
};

const getFixItAvailability = handle(async (req) => {
    const country = req.country || null;
    const region = req.region || null;
    const sfUserId = await FixItEsfBilling.esfPersonOf(req.userId);
    if (sfUserId) return FixItEsfBilling.availability(sfUserId, country, region);
    return { country, region, packages: await availabilityFor(req.userId, country, region) };
}, 'Could not load the Fix it packages');
const getFixItSubscriptions = handle(async (req) => {
    const sfUserId = await FixItEsfBilling.esfPersonOf(req.userId);
    return sfUserId ? FixItEsfBilling.listSubscriptions(sfUserId) : FixItSubscriptionService.listForUser(req.userId);
}, 'Could not load your Fix it subscriptions');
const setCancel = (value) => async (req) => {
    const sfUserId = await FixItEsfBilling.esfPersonOf(req.userId);
    if (sfUserId) return FixItEsfBilling.setCancelAtPeriodEnd(sfUserId, req.params.id, value);
    return value ? FixItSubscriptionService.cancel(req.userId, req.params.id) : FixItSubscriptionService.resume(req.userId, req.params.id);
};
const cancelFixItSubscription = handle(setCancel(true), 'Could not cancel your Fix it subscription. Please try again.');
const resumeFixItSubscription = handle(setCancel(false), 'Could not resume your Fix it subscription. Please try again.');
const markEsfAccessShared = handle((req) => FixItEsfAccess.markShared(req.userId), 'Could not save that. Please try again.');
// eStore Factory holds the card of the accounts it bills: "update card" opens its account page.
const fixItBillingPortal = handle(async (req) => (await FixItEsfBilling.esfPersonOf(req.userId)
    ? { url: FixItEsfBilling.accountUrl() }
    : { url: await FixItSubscriptionService.portalUrl(req.userId, req.params.id) }), 'Could not open billing');

module.exports = {
    createFixItCheckout,
    confirmFixItPurchase,
    getFixItAvailability,
    getFixItSubscriptions,
    cancelFixItSubscription,
    resumeFixItSubscription,
    fixItBillingPortal,
    markEsfAccessShared,
};
