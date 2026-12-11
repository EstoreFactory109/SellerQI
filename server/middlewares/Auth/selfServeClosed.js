/**
 * ESF_SELF_SERVE_CLOSED=true: everything new goes through eStore Factory.
 *   - a new sign-up here (POST /app/register, /app/google-register)              → 403 SELF_SERVE_CLOSED, url = eStore Factory sign-up
 *   - a new purchase here (plan checkout, Razorpay order, Fix it checkout for
 *     an account eStore Factory does not bill)                                    → 403 SELF_SERVE_CLOSED, url = eStore Factory account page
 * Existing direct subscribers keep renewals, cancel/resume, the card portal, payment confirmation and the Stripe and
 * Razorpay webhooks: those routes are not behind this guard. Accounts eStore Factory provisioned (User.sfUserId) still
 * buy Fix it packages from the Tasks page; eStore Factory charges them.
 */
const { ApiResponse } = require('../../utils/ApiResponse.js');

const isClosed = () => process.env.ESF_SELF_SERVE_CLOSED === 'true';

const esfPage = (path) => {
    // eStore Factory's pages are served by this backend on its own host (ESF_PORTAL_ORIGIN); ESF_APP_URL overrides.
    const mounted = process.env.ESF_PORTAL_HOST ? require('../../esf/config/env.js').env.portalOrigin : '';
    const base = String(process.env.ESF_APP_URL || process.env.ESF_BASE_URL || mounted || '').replace(/\/+$/, '');
    return base ? `${base}${path}` : null;
};

const refuse = (res, what) => res.status(403).json(new ApiResponse(
    403,
    { code: 'SELF_SERVE_CLOSED', url: what === 'signup' ? esfPage('/sign-up/') : esfPage('/account/') },
    what === 'signup' ? 'New SellerQI accounts are created on eStore Factory.' : 'New SellerQI purchases are made on eStore Factory.'
));

/** Blocks the route for everyone while the switch is on. */
const selfServeClosed = (what) => (req, res, next) => (isClosed() ? refuse(res, what) : next());

/** Blocks the route while the switch is on, except for accounts eStore Factory bills (they are charged there). */
const selfServeClosedUnlessEsf = (what) => async (req, res, next) => {
    if (!isClosed()) return next();
    try {
        // Required here, not at the top: it pulls in the Stripe services, which this guard does not need otherwise.
        const { esfPersonOf } = require('../../Services/Stripe/FixItEsfBilling.js');
        if (await esfPersonOf(req.userId)) return next();
    } catch (error) {
        return next(error);
    }
    return refuse(res, what);
};

module.exports = { selfServeClosed, selfServeClosedUnlessEsf, isSelfServeClosed: isClosed };
