/**
 * What BidBison's and Refunzo's backends call on eStore Factory (/app/platform):
 *   - POST /oauth/token: their service login (OAuth 2: client_credentials or refresh_token). Answers OAuth JSON.
 *   - /internal/v1/billing/refunzo/{usage,state}: Refunzo reports a month's reimbursements and reads the commission
 *     state. Answers { data } (the shape Refunzo's client reads).
 */
const User = require('../../models/user-auth/userModel.js');
const billing = require('../../Services/Billing/index.js');
const { serviceTokens, ServiceTokenError } = require('../../Services/Platform/ServiceTokens.js');
const logger = require('../../utils/Logger.js');

// Client credentials may come in the body (client_id / client_secret) or as HTTP Basic auth, as OAuth 2 allows.
const clientAuth = (req) => {
    const header = req.get('authorization') || '';
    if (header.startsWith('Basic ')) {
        const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
        const at = decoded.indexOf(':');
        if (at > 0) return { clientId: decodeURIComponent(decoded.slice(0, at)), clientSecret: decodeURIComponent(decoded.slice(at + 1)) };
    }
    return { clientId: String(req.body?.client_id || ''), clientSecret: String(req.body?.client_secret || '') };
};
const field = (req, name) => (typeof req.body?.[name] === 'string' ? req.body[name] : undefined);

const token = (tokens = serviceTokens) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    try {
        const grantType = field(req, 'grant_type');
        const { clientId, clientSecret } = clientAuth(req);
        if (grantType === 'client_credentials') return res.json(await tokens().clientCredentials(clientId, clientSecret, field(req, 'scope')));
        if (grantType === 'refresh_token') return res.json(await tokens().refresh(clientId, field(req, 'refresh_token') || '', field(req, 'scope')));
        return res.status(400).json({ error: 'unsupported_grant_type' });
    } catch (error) {
        if (error instanceof ServiceTokenError) {
            if (error.statusCode === 401) res.set('WWW-Authenticate', 'Basic realm="estorefactory"');
            return res.status(error.statusCode).json({ error: error.code, error_description: error.message });
        }
        logger.error(`[Platform] token endpoint failed: ${error.message}`);
        return res.status(500).json({ error: 'server_error' });
    }
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The person the app asks about, by their eStore Factory id. Unknown = 404 (the app may hold an id of someone deleted here). */
const personOf = async (req) => {
    const sfUserId = req.method === 'GET' ? req.query.sfUserId : req.body?.sfUserId;
    if (typeof sfUserId !== 'string' || !UUID.test(sfUserId)) throw Object.assign(new Error('Unknown person.'), { statusCode: 400, code: 'BAD_REQUEST' });
    const user = await User.findOne({ sfUserId }).select('_id').lean();
    if (!user) throw Object.assign(new Error('Unknown person.'), { statusCode: 404, code: 'UNKNOWN_USER' });
    return String(user._id);
};

const withoutPerson = (body) => {
    if (!body || typeof body !== 'object') return {};
    const { sfUserId: _drop, ...rest } = body;
    return rest;
};

/** Answers { data } or { error, message } with the status the service gave (ApiError or a refusal with a code). */
const internal = (fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        return res.json({ data: await fn(req) });
    } catch (error) {
        const status = Number(error?.statusCode);
        if (status >= 400 && status < 500) return res.status(status).json({ error: error.code || 'BAD_REQUEST', message: error.message });
        logger.error(`[Platform] internal API ${req.method} ${req.path} failed: ${error?.message}`);
        return res.status(status >= 500 ? status : 500).json({ error: error?.code || 'server_error', message: 'Something went wrong.' });
    }
};

const refunzoUsage = internal(async (req) => billing.refunzoCommission().recordUsage(await personOf(req), withoutPerson(req.body)));
const refunzoState = internal(async (req) => billing.refunzoCommission().billingState(await personOf(req)));

module.exports = { token, refunzoUsage, refunzoState };
