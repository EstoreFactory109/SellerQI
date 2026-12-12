/**
 * Guards eStore Factory's internal API (/app/platform/internal/v1): "Authorization: Bearer <service token>" from
 * BidBison's or Refunzo's backend (Services/Platform/ServiceTokens.js), for the given app and scope. Sets req.serviceCaller.
 */
const { serviceTokens } = require('../../Services/Platform/ServiceTokens.js');

const requireServiceCaller = (app, scope, tokens = serviceTokens) => (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    try {
        if (!token) throw Object.assign(new Error('Service token required.'), { statusCode: 401, code: 'invalid_token' });
        const caller = tokens().verifyCaller(token, scope);
        if (caller.app !== app) throw Object.assign(new Error('This token does not allow that.'), { statusCode: 403, code: 'insufficient_scope' });
        req.serviceCaller = caller;
        return next();
    } catch (error) {
        const status = error.statusCode === 403 ? 403 : 401;
        const code = status === 403 ? 'insufficient_scope' : 'invalid_token';
        res.set('WWW-Authenticate', `Bearer error="${code}"${scope ? `, scope="${scope}"` : ''}`);
        return res.status(status).json({ error: code, error_description: error.message });
    }
};

module.exports = { requireServiceCaller };
