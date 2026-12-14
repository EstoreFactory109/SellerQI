/**
 * ESF_SELF_SERVE_CLOSED=true: everything new goes through eStore Factory.
 *   - a new sign-up here (POST /app/register, /app/google-register)              → 403 SELF_SERVE_CLOSED, url = eStore Factory sign-up
 *   - a new purchase here (plan checkout, Razorpay order, Fix it checkout for
 *     an account eStore Factory does not bill)                                    → 403 SELF_SERVE_CLOSED, url = eStore Factory account page
 * Existing direct subscribers keep renewals, cancel/resume, the card portal, payment confirmation and the Stripe and
 * Razorpay webhooks: those routes are not behind this guard. eStore Factory people (User.sfUserId) still buy Fix it
 * packages from the Tasks page, with SellerQI's Checkout on their one eStore Factory Stripe customer.
 */
const { ApiResponse } = require('../../utils/ApiResponse.js');

const isClosed = () => process.env.ESF_SELF_SERVE_CLOSED === 'true';

const esfPage = (path) => {
    const esf = require('../../config/estorefactory.js').estorefactory();
    return esf.enabled ? esf.page(path) : null;
};

const refuse = (res, what) => res.status(403).json(new ApiResponse(
    403,
    { code: 'SELF_SERVE_CLOSED', url: what === 'signup' ? esfPage('/sign-up/') : esfPage('/account/') },
    what === 'signup' ? 'New SellerQI accounts are created on eStore Factory.' : 'New SellerQI purchases are made on eStore Factory.'
));

/** Blocks the route for everyone while the switch is on. */
const selfServeClosed = (what) => (req, res, next) => (isClosed() ? refuse(res, what) : next());

/** Blocks the route while the switch is on, except for eStore Factory people (they buy here, billed as eStore Factory). */
const selfServeClosedUnlessEsf = (what) => async (req, res, next) => {
    if (!isClosed()) return next();
    try {
        const User = require('../../models/user-auth/userModel.js');
        const user = await User.findById(req.userId).select('sfUserId').lean();
        if (user?.sfUserId) return next();
    } catch (error) {
        return next(error);
    }
    return refuse(res, what);
};

module.exports = { selfServeClosed, selfServeClosedUnlessEsf, isSelfServeClosed: isClosed };
