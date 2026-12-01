const axios = require('axios');
const crypto = require('crypto');
const logger = require('../../utils/Logger.js');
const { ApiError } = require('../../utils/ApiError.js');

/**
 * Amazon Ads profiles (GET /v2/profiles) for an Ads access token.
 *
 *   fetchAdsProfiles — { ok: true, profiles } or { ok: false, status, retryable }. A rate limit
 *                      (429), an Amazon server error (5xx), a timeout or a network error is
 *                      retried here (Retry-After respected); a rejected token (401/403) is not.
 *                      A successful, non-empty list is cached for a few minutes, so the setup
 *                      page, its prefetch and "Try again" share one Amazon call — large logins
 *                      (hundreds of profiles) are slow and the first to be rate limited.
 *   getProfileById   — the old shape: the profiles, or false on any failure.
 *
 * Telling "Amazon failed" apart from "no profiles" matters: the setup page shows a final
 * "No ads profiles on this account" for the latter.
 */

const REGION_ENDPOINTS = {
    NA: 'https://advertising-api.amazon.com',
    EU: 'https://advertising-api-eu.amazon.com',
    FE: 'https://advertising-api-fe.amazon.com',
};

const ATTEMPTS = 3;
const TIMEOUT_MS = 30000;
const BACKOFF_MS = [1000, 3000];
const MAX_RETRY_AFTER_MS = 10000;
const CACHE_TTL_MS = 5 * 60 * 1000;

// Keyed by a hash (never the token itself) of `cacheFor` — the Ads refresh token, which is stable
// across page loads, unlike the access token — or the access token, and the region.
const cache = new Map();
const cacheKey = (identity, region) => crypto.createHash('sha256').update(`${region}:${identity}`).digest('hex');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long Amazon asked us to wait (Retry-After: seconds or an HTTP date), capped; else null. */
const retryAfterMs = (error) => {
    const raw = error?.response?.headers?.['retry-after'];
    if (raw == null || raw === '') return null;
    const seconds = Number(raw);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : new Date(raw).getTime() - Date.now();
    return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : null;
};

const isRetryable = (status) => status == null || status === 429 || status >= 500;

const logFailure = (status, error) => {
    switch (status) {
        case 401: logger.error(new ApiError(401, 'Unauthorized - Invalid or expired access token')); break;
        case 403: logger.error(new ApiError(403, 'Forbidden - Insufficient permissions')); break;
        case 404: logger.error(new ApiError(404, 'Profile ID not found')); break;
        case 429: logger.error(new ApiError(429, 'Too many requests - Rate limit exceeded')); break;
        default:
            logger.error(status
                ? new ApiError(status, `Amazon Ads API error: ${error?.response?.data?.message || error?.message}`)
                : new ApiError(500, `Error fetching profile id: ${error?.message}`));
    }
};

/**
 * @param {string} accessToken
 * @param {string} region  NA | EU | FE
 * @param {{ useCache?: boolean, cacheFor?: string }} [opts]  cacheFor: the Ads refresh token
 * @returns {Promise<{ ok: true, profiles: object[], cached?: boolean } | { ok: false, status: number|null, retryable: boolean }>}
 */
const fetchAdsProfiles = async (accessToken, region, { useCache = true, cacheFor = null } = {}) => {
    if (!accessToken || !region) {
        logger.error(new ApiError(400, 'Access token and region are required'));
        return { ok: false, status: 400, retryable: false };
    }

    // Normalize region casing before lookup. A stray lower/mixed-case value must not silently
    // fall back to the NA endpoint; an unknown one still defaults to NA, loudly.
    const normalizedRegion = String(region).trim().toUpperCase();
    let baseURL = REGION_ENDPOINTS[normalizedRegion];
    if (!baseURL) {
        logger.error(new ApiError(400, `Unrecognized Ads region "${region}"; defaulting to NA profiles endpoint`));
        baseURL = REGION_ENDPOINTS.NA;
    }

    const key = cacheKey(cacheFor || accessToken, normalizedRegion);
    if (useCache) {
        const hit = cache.get(key);
        if (hit && hit.expiresAt > Date.now()) return { ok: true, profiles: hit.profiles, cached: true };
        if (hit) cache.delete(key);
    }

    let lastStatus = null;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        try {
            const response = await axios.get(`${baseURL}/v2/profiles`, {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Amazon-Advertising-API-ClientId': process.env.AMAZON_ADS_CLIENT_ID,
                    'Content-Type': 'application/json',
                },
                // No default timeout in axios — a hung socket would hang the caller forever.
                // Generous: a login with hundreds of profiles is slow to answer.
                timeout: TIMEOUT_MS,
            });
            const profiles = Array.isArray(response?.data) ? response.data : [];
            if (profiles.length > 0) cache.set(key, { profiles, expiresAt: Date.now() + CACHE_TTL_MS });
            if (attempt > 1) logger.info(`[AdsProfiles] loaded ${profiles.length} profiles on attempt ${attempt}`);
            return { ok: true, profiles };
        } catch (error) {
            lastStatus = error?.response?.status ?? null;
            if (!isRetryable(lastStatus)) {
                logFailure(lastStatus, error);
                return { ok: false, status: lastStatus, retryable: false };
            }
            if (attempt === ATTEMPTS) {
                logFailure(lastStatus, error);
                break;
            }
            const wait = retryAfterMs(error) ?? BACKOFF_MS[attempt - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
            logger.warn(`[AdsProfiles] attempt ${attempt} failed (${lastStatus ?? error?.code ?? 'network'}); retrying in ${wait}ms`);
            await sleep(wait);
        }
    }
    return { ok: false, status: lastStatus, retryable: true };
};

/** The profiles, or false on any failure (the shape older callers expect). */
const getProfileById = async (accessToken, region /* , country, userId */) => {
    const result = await fetchAdsProfiles(accessToken, region);
    return result.ok ? result.profiles : false;
};

/** For tests. */
const _clearProfilesCache = () => cache.clear();

module.exports = {
    getProfileById,
    fetchAdsProfiles,
    _clearProfilesCache,
};
