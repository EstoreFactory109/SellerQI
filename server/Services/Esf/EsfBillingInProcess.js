/**
 * eStore Factory's Fix it billing, called in-process. eStore Factory now runs inside this backend (server/esf), so the Tasks page's
 * purchases no longer go over HTTP with a service token. Same contract as the old HTTP client's callEsf (method, path, { query,
 * body }) → the answer's data, so FixItEsfBilling is unchanged; refusals come back as ApiError with eStore Factory's message and
 * code, and anything unexpected as "payments are not available" (logged).
 */
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const esf = () => require('../../esf/config/env.js').env;
const billing = () => require('../../esf/billing/billingInstance.js').sellerqiBilling;

/** eStore Factory is mounted on this backend (its host is set). */
const canCallEsf = () => Boolean(esf().portalHost);
// Where the eStore Factory pages are (the card page links here).
const baseUrl = () => esf().pagesOrigin;

const withoutPerson = (body = {}) => {
    const { sfUserId: _drop, ...rest } = body;
    return rest;
};
const SUBSCRIPTION_ACTION = /^\/billing\/sellerqi\/subscriptions\/([^/]+)\/(cancel|resume)$/;

const route = (method, path, query, body) => {
    if (method === 'GET' && path === '/billing/sellerqi/availability')
        return [query.sfUserId, (b) => b.availability(query.sfUserId, { country: query.country, region: query.region })];
    if (method === 'GET' && path === '/billing/sellerqi/subscriptions')
        return [query.sfUserId, (b) => b.subscriptions(query.sfUserId)];
    if (method === 'POST' && path === '/billing/sellerqi/purchases')
        return [body.sfUserId, (b) => b.purchase(body.sfUserId, withoutPerson(body))];
    if (method === 'POST' && path === '/billing/sellerqi/purchases/confirm')
        return [body.sfUserId, (b) => b.confirm(body.sfUserId, withoutPerson(body))];
    const action = method === 'POST' && SUBSCRIPTION_ACTION.exec(path);
    if (action)
        return [body.sfUserId, (b) => b.setCancelAtPeriodEnd(body.sfUserId, decodeURIComponent(action[1]), action[2] === 'cancel')];
    return null;
};

const callEsf = async (method, path, { query = {}, body = {} } = {}) => {
    if (!canCallEsf()) throw new ApiError(503, 'Payments are not available right now. Please contact support.');
    const found = route(method, path, query, body || {});
    if (!found) throw new Error(`No eStore Factory billing call ${method} ${path}`);
    const [sfUserId, run] = found;
    try {
        if (typeof sfUserId !== 'string' || !sfUserId) throw Object.assign(new Error('Unknown person.'), { statusCode: 404, code: 'UNKNOWN_USER' });
        return await run(billing());
    } catch (error) {
        const status = Number(error?.statusCode);
        if (error?.name === 'ZodError') throw new ApiError(400, error.issues?.[0]?.message || 'Invalid request.');
        if (status >= 400 && status < 500) {
            const refused = new ApiError(status, error.message || 'The request was refused.');
            refused.code = error.code || null;
            throw refused;
        }
        logger.error(`[ESF] ${method} ${path} failed in-process: ${error?.message}`);
        throw new ApiError(503, 'Payments are not available right now. Please try again in a moment.');
    }
};

module.exports = { canCallEsf, callEsf, baseUrl };
