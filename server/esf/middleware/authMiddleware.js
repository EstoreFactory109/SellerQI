const { env } = require('../config/env.js');
const { TokenService } = require('../services/tokenService.js');
const { readAccessToken, readRefreshToken, setSessionCookies } = require('../utils/cookies.js');
const tokens = new TokenService();
// Required on first use: the auth service needs the database models, and this middleware is loaded by every router.
let auth;
const authService = () => (auth ??= new (require('../services/authService.js').AuthService)());
const extractAccessToken = (req) => {
    const header = req.header('authorization') || '';
    const [scheme, token] = header.split(' ');
    return scheme === 'Bearer' && token ? token : readAccessToken(req);
};
// For fetch()/JSON routes: answers 401 and lets the client call /auth/refresh.
const requireAuth = (req, res, next) => {
    const authToken = extractAccessToken(req);
    if (!authToken) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
    }
    try {
        const payload = tokens.verifyAccessToken(authToken);
        req.userId = payload.sub;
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
// For browser navigations and form posts (Amazon OAuth start/callback). A user can sit on Amazon's consent screen
// longer than the 15-minute access cookie lives, and a navigation can't "retry after refresh" like fetch() can, so renew the
// access token here from the refresh cookie. If that fails, send the person to sign in instead of showing raw JSON.
const requireAuthPage = async (req, res, next) => {
    try {
        const authToken = extractAccessToken(req);
        if (authToken) {
            try {
                req.userId = tokens.verifyAccessToken(authToken).sub;
                next();
                return;
            }
            catch {
                // expired or invalid: fall through to the refresh cookie
            }
        }
        const refreshed = await authService().refresh(readRefreshToken(req), { userAgent: req.get('user-agent'), ipAddress: req.ip });
        setSessionCookies(res, refreshed, req);
        req.userId = refreshed.user.id;
        next();
    }
    catch {
        res.redirect(env.signInRedirect);
    }
};

module.exports = { requireAuth, requireAuthPage };
