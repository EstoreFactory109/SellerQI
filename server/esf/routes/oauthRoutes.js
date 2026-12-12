const { Router } = require('express');
const { signingKeys } = require('../../Services/Platform/signingKeys.js');
const { rateLimit } = require('../middleware/rateLimit.js');
const { ServiceClientRepository } = require('../repositories/serviceClientRepository.js');
const { ServiceTokenService } = require('../services/serviceTokenService.js');
const { isHttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
let service;
const serviceTokens = () => (service ??= new ServiceTokenService(new ServiceClientRepository(), signingKeys()));
// Client credentials may come in the body (client_id / client_secret) or as HTTP Basic auth, as OAuth 2 allows.
const clientAuth = (req) => {
    const header = req.get('authorization') || '';
    if (header.startsWith('Basic ')) {
        const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
        const at = decoded.indexOf(':');
        if (at > 0)
            return { clientId: decodeURIComponent(decoded.slice(0, at)), clientSecret: decodeURIComponent(decoded.slice(at + 1)) };
    }
    return { clientId: String(req.body?.client_id || ''), clientSecret: String(req.body?.client_secret || '') };
};
const field = (req, name) => (typeof req.body?.[name] === 'string' ? req.body[name] : undefined);
const tokenHandler = (tokens) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    try {
        const grantType = field(req, 'grant_type');
        const { clientId, clientSecret } = clientAuth(req);
        if (grantType === 'client_credentials') {
            res.json(await tokens().clientCredentials(clientId, clientSecret, field(req, 'scope')));
            return;
        }
        if (grantType === 'refresh_token') {
            res.json(await tokens().refresh(clientId, field(req, 'refresh_token') || '', field(req, 'scope')));
            return;
        }
        res.status(400).json({ error: 'unsupported_grant_type' });
    }
    catch (error) {
        if (isHttpError(error) && error.code) {
            res.locals.logReason = error.message;
            if (error.statusCode === 401)
                res.set('WWW-Authenticate', 'Basic realm="estorefactory"');
            res.status(error.statusCode).json({ error: error.code, error_description: error.message });
            return;
        }
        logger.error('Token endpoint failed', error);
        res.status(500).json({ error: 'server_error' });
    }
};
const jwksHandler = (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(signingKeys().jwks());
};
// Guards eStore Factory's internal API (used by later phases): "Authorization: Bearer <service access token>" with the scope.
const requireServiceToken = (scope, tokens = serviceTokens) => (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    try {
        if (!token)
            throw Object.assign(new Error('missing'), { statusCode: 401, code: 'invalid_token' });
        req.serviceCaller = tokens().verifyCaller(token, scope);
        next();
    }
    catch (error) {
        const status = error.statusCode === 403 ? 403 : 401;
        const code = status === 403 ? 'insufficient_scope' : 'invalid_token';
        res.set('WWW-Authenticate', `Bearer error="${code}"${scope ? `, scope="${scope}"` : ''}`);
        res.status(status).json({ error: code });
    }
};
const router = Router();
// Generous for a few app backends, tight enough to make guessing secrets pointless.
router.post('/token', rateLimit({ windowMs: 60 * 1000, max: 60 }), tokenHandler(serviceTokens));

module.exports = router;
Object.assign(module.exports, { serviceTokens, tokenHandler, jwksHandler, requireServiceToken });
