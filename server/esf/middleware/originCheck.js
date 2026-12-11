const { env } = require('../config/env.js');
const { currentRequestId } = require('../utils/logger.js');
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const normalize = (origin) => {
    try {
        return new URL(origin).origin;
    }
    catch {
        return origin;
    }
};
// CSRF defence in depth: browsers attach an Origin header to cross-site POSTs. Reject state-changing
// requests whose Origin is neither this API nor a configured client origin. (Requests without Origin, such as curl, pass.)
const originCheck = (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) {
        next();
        return;
    }
    const origin = req.get('origin');
    if (!origin) {
        next();
        return;
    }
    const allowed = new Set([...env.corsOrigins, env.portalOrigin, `${req.protocol}://${req.get('host')}`].map(normalize));
    if (allowed.has(normalize(origin))) {
        next();
        return;
    }
    res.locals.logReason = `origin ${origin} is not allowed (allowed: ${[...allowed].join(', ')}). Add it to ESF_CORS_ORIGINS if it should be.`;
    const requestId = currentRequestId();
    res.status(403).json({ error: 'Cross-site request blocked.', code: 'ORIGIN_NOT_ALLOWED', ...(requestId ? { requestId } : {}) });
};

module.exports = { originCheck };
