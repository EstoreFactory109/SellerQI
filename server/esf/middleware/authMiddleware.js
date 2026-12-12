// Who is calling, for the eStore Factory routes still under /esf-api: the shared sign-in cookie (esf_at), whose subject is the
// person's sfUserId. It is set by SellerQI's own sign-in (Services/Platform/PlatformToken.js) and renewed from SellerQI's
// refresh cookie, so there is one session.
const jwt = require('jsonwebtoken');
const { refreshAccess } = require('../../utils/Tokens.js');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const { PLATFORM_TOKEN_COOKIE, verifyPlatformToken, setPlatformCookie, ensureSfUserId } = require('../../Services/Platform/PlatformToken.js');
const User = require('../../models/user-auth/userModel.js');
const { env } = require('../config/env.js');
const extractAccessToken = (req) => {
    const header = req.header('authorization') || '';
    const [scheme, token] = header.split(' ');
    return scheme === 'Bearer' && token ? token : req.cookies?.[PLATFORM_TOKEN_COOKIE];
};
// For fetch()/JSON routes: answers 401 and lets the page renew the session.
const requireAuth = (req, res, next) => {
    const authToken = extractAccessToken(req);
    if (!authToken) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
    }
    try {
        req.userId = verifyPlatformToken(authToken).sub;
        next();
    }
    catch (error) {
        if (error instanceof Error && error.name === 'TokenExpiredError') {
            res.status(401).json({ error: 'Access token expired' });
            return;
        }
        if (error instanceof Error && error.name === 'JsonWebTokenError') {
            res.status(401).json({ error: 'Invalid access token' });
            return;
        }
        next(error);
    }
};
// For browser navigations (Amazon OAuth start/callback): someone can sit on Amazon's consent screen longer than the 15-minute
// cookie lives, so renew it here from SellerQI's refresh cookie; if that fails, send them to sign in.
const requireAuthPage = async (req, res, next) => {
    try {
        const authToken = extractAccessToken(req);
        if (authToken) {
            try {
                req.userId = verifyPlatformToken(authToken).sub;
                next();
                return;
            }
            catch {
                // expired or invalid: fall through to the refresh cookie
            }
        }
        const access = await refreshAccess(req.cookies?.IBEXRefreshToken);
        const id = access ? jwt.decode(access)?.id : null;
        const user = id ? await User.findById(id).select('email accessType sfUserId') : null;
        if (!user || !(await setPlatformCookie(res, user)))
            throw new Error('no session');
        res.cookie('IBEXAccessToken', access, getHttpsCookieOptions());
        req.userId = await ensureSfUserId(user);
        next();
    }
    catch {
        res.redirect(env.signInRedirect);
    }
};

module.exports = { requireAuth, requireAuthPage };
