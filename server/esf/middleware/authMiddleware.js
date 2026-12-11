const { TokenService } = require('../services/tokenService.js');
const { readAccessToken } = require('../utils/cookies.js');
const tokens = new TokenService();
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
module.exports = { requireAuth };
