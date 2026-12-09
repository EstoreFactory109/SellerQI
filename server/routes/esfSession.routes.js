/**
 * POST /app/esf-session  — common login (Services/Esf/EsfSession.js). The SellerQI client calls it
 * on the sign-in page (and after its own session ends): with a live eStore Factory session it
 * gets SellerQI's normal cookies back and goes in, without a password.
 */
const express = require('express');
const { exchange, EsfSessionError, ESF_SIGNED_OUT_COOKIE, ESF_SOURCE_COOKIE } = require('../Services/Esf/EsfSession.js');
const { getHttpsCookieOptions } = require('../utils/cookieConfig.js');
const { ApiResponse } = require('../utils/ApiResponse.js');
const logger = require('../utils/Logger.js');

const router = express.Router();

// Only SellerQI's own pages may start a session this way.
const sameOrigin = (req) => {
    const origin = req.get('origin');
    const allowed = String(process.env.CORS_ORIGIN_DOMAIN || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
    return !origin || allowed.includes(origin.replace(/\/+$/, ''));
};

router.post('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!sameOrigin(req)) return res.status(403).json(new ApiResponse(403, { code: 'BAD_ORIGIN' }, 'Not allowed'));
    try {
        const { user, tokens } = await exchange(req.cookies, { explicit: req.body?.explicit === true });
        const option = getHttpsCookieOptions();
        res.clearCookie(ESF_SIGNED_OUT_COOKIE, option);
        return res.status(200)
            .cookie(ESF_SOURCE_COOKIE, '1', option)
            .cookie('IBEXAccessToken', tokens.access, option)
            .cookie('IBEXRefreshToken', tokens.refresh, option)
            .cookie('IBEXLocationToken', tokens.location, option)
            .json(new ApiResponse(200, {
                firstName: user.firstName,
                lastName: user.lastName,
                email: user.email,
                accessType: user.accessType,
                packageType: user.packageType,
                subscriptionStatus: user.subscriptionStatus,
                isInTrialPeriod: user.isInTrialPeriod || false,
                trialEndsDate: user.trialEndsDate || null,
                loginSource: 'esf',
            }, 'Signed in through eStore Factory'));
    } catch (error) {
        if (error instanceof EsfSessionError) {
            return res.status(error.status).json(new ApiResponse(error.status, { code: error.code }, error.message));
        }
        logger.error(`[ESF session] exchange failed: ${error.message}`);
        return res.status(500).json(new ApiResponse(500, null, 'Could not sign you in. Please try again.'));
    }
});

module.exports = router;
