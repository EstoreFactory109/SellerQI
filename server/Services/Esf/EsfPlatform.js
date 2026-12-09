/**
 * eStore Factory, the platform SellerQI belongs to. It owns sign-in, the Amazon connection, the
 * card and the billing of SellerQI's Fix it packages. Two directions:
 *
 *   eStore Factory -> SellerQI  POST /internal/v1/*  (routes/internal.routes.js), with eStore Factory's
 *                               signed, 5-minute service token (checked by requireService).
 *   SellerQI -> eStore Factory  callEsf(): SellerQI's own access token from its client credentials,
 *                               refreshed automatically (utils/esf-auth.cjs).
 *
 * Env: ESF_BASE_URL (the eStore Factory API), ESF_CLIENT_ID / ESF_CLIENT_SECRET (made there with
 * `pnpm service:create-client sellerqi`). Without ESF_BASE_URL every part of this is off.
 */
const { createEsfAuth } = require('../../utils/esf-auth.cjs');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const APP = 'sellerqi';
const baseUrl = () => String(process.env.ESF_BASE_URL || '').trim().replace(/\/+$/, '');

/** eStore Factory can call SellerQI, and its login can be accepted. */
const isConfigured = () => Boolean(baseUrl());
/** SellerQI can call eStore Factory too (bill Fix it packages through it). */
const canCallEsf = () => Boolean(isConfigured() && process.env.ESF_CLIENT_ID && process.env.ESF_CLIENT_SECRET);

let auth = null;
let tokens = null;
let fetchImpl = (...args) => globalThis.fetch(...args);

const esfAuth = () => {
    if (!auth) auth = createEsfAuth({ baseUrl: baseUrl(), audience: APP, fetchImpl: (...args) => fetchImpl(...args) });
    return auth;
};
const tokenClient = () => {
    if (!tokens) tokens = esfAuth().tokenClient({ clientId: process.env.ESF_CLIENT_ID, clientSecret: process.env.ESF_CLIENT_SECRET });
    return tokens;
};

/** Tests: start again with other settings, or a fake fetch. */
const _reset = ({ fetch } = {}) => {
    auth = null;
    tokens = null;
    fetchImpl = fetch || ((...args) => globalThis.fetch(...args));
};

/** Express guard for eStore Factory's calls; 503 while the integration is not set up. */
const requireService = (scope) => (req, res, next) => {
    if (!isConfigured()) return res.status(503).json({ error: 'temporarily_unavailable' });
    return esfAuth().requireService(scope)(req, res, next);
};

/**
 * Call eStore Factory's internal API (path under /internal/v1). Returns its `data`. Its refusals
 * become ApiErrors with its status and message (and `code`), so they reach the seller as written.
 */
const callEsf = async (method, path, { query, body } = {}, retried = false) => {
    if (!canCallEsf()) throw new ApiError(503, 'Payments are not available right now. Please contact support.');
    const url = new URL(`${baseUrl()}/internal/v1${path}`);
    for (const [key, value] of Object.entries(query || {})) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    let res;
    try {
        res = await fetchImpl(url.toString(), {
            method,
            headers: {
                authorization: `Bearer ${await tokenClient().getAccessToken()}`,
                ...(body ? { 'content-type': 'application/json' } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(20000),
        });
    } catch (error) {
        logger.error(`[ESF] ${method} ${path} failed: ${error.message}`);
        throw new ApiError(503, 'Payments are not available right now. Please try again in a moment.');
    }
    // A token eStore Factory no longer accepts (keys rotated, client re-created): get a new one, once.
    if (res.status === 401 && !retried) {
        tokenClient().reset();
        return callEsf(method, path, { query, body }, true);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
        if (res.status >= 500 || res.status === 401 || res.status === 403) {
            logger.error(`[ESF] ${method} ${path} answered ${res.status}: ${json.error || ''} ${json.code || ''}`);
            throw new ApiError(res.status === 401 || res.status === 403 ? 503 : res.status, 'Payments are not available right now. Please try again in a moment.');
        }
        const error = new ApiError(res.status, json.error || 'The request was refused.');
        error.code = json.code || null;
        throw error;
    }
    return json.data;
};

module.exports = { APP, isConfigured, canCallEsf, esfAuth, requireService, callEsf, baseUrl, _reset };
