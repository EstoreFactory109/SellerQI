// Who is calling, for the eStore Factory routes still under /esf-api: the shared sign-in cookie (esf_at), whose subject is the
// person's sfUserId. It is set by SellerQI's own sign-in (Services/Platform/PlatformToken.js) and renewed from SellerQI's
// refresh cookie, so there is one session.
const { PLATFORM_TOKEN_COOKIE, verifyPlatformToken } = require('../../Services/Platform/PlatformToken.js');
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
module.exports = { requireAuth };
