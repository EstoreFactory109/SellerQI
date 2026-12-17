/**
 * Connecting Amazon (Seller Central and Ads), done by the backend from start to finish.
 *
 * 1. A screen asks for a consent link (POST /app/onboarding/oauth-state, /app/token/connect-link or
 *    /app/token/connect-link-for-client). The server remembers the trip under a single-use `state` and builds the
 *    Amazon link with the return address registered with Amazon.
 * 2. Amazon sends the seller back to GET /auth/callback, the same address as always (members.sellerqi.com/auth/callback;
 *    once the dashboard moves, legacyDashboardRedirect forwards it to the dashboard address, where the sign-in cookies are).
 * 3. This file checks the person signed in is the one who left, spends the state, swaps Amazon's code for the refresh
 *    token, saves it, and redirects to the screen that comes next. The browser never handles Amazon's code.
 *
 * Four kinds of trip share the callback:
 *   onboarding (multi-marketplace checklist): React /connect-marketplaces, or the eStore Factory pages
 *   connect: the single-marketplace "connect accounts" screen (the seller's own, an agency client's, a staff-managed client's)
 *   agency-ads: an agency owner connecting a client's Amazon Ads (checked with the AdminToken)
 */
const asyncHandler = require('../../utils/AsyncHandler.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');
const auth = require('../../middlewares/Auth/auth.js');
const agencyAuth = require('../../middlewares/Auth/agencyAuth.js');
const { createState, peekState, consumeState, KINDS } = require('../../Services/Onboarding/oauthState.js');
const { consentUrl } = require('../../Services/Onboarding/amazonConsent.js');
const { isRegion, regionOf } = require('../../Services/Onboarding/marketplaces.js');
const grants = require('../../Services/Onboarding/amazonGrants.js');
const onboarding = require('../../Services/Onboarding/multiMarketplaceOnboarding.js');
const { invalidateMarketplaceAccess } = require('../../utils/marketplaceAccess.js');
const { estorefactory } = require('../../config/estorefactory.js');
const { resendAmazonConnection } = require('../../Services/Platform/AmazonResync.js');

const fail = (res, error, fallback) => {
    if (error instanceof ApiError) {
        return res.status(error.statusCode).json(new ApiResponse(error.statusCode, null, error.message));
    }
    logger.error(`[AmazonConnect] ${fallback}: ${error?.message}`);
    return res.status(502).json(new ApiResponse(502, null, `${fallback}. Please try again.`));
};

/**
 * POST /app/token/connect-link { kind, basePath? } (auth + the marketplace cookie) → { consentUrl }
 * The single-marketplace "connect accounts" screen; the grant is saved on the marketplace in the cookie.
 */
const createConnectLink = asyncHandler(async (req, res) => {
    const { kind, basePath } = req.body || {};
    if (!KINDS.includes(kind)) return res.status(400).json(new ApiResponse(400, null, 'kind is required'));
    const { country, region } = req;
    if (!country || !isRegion(region)) return res.status(400).json(new ApiResponse(400, null, 'Region and country are missing'));
    try {
        const state = await createState({ userId: req.userId, kind, region, flow: 'connect', country, basePath });
        return res.status(200).json(new ApiResponse(200, { consentUrl: consentUrl({ kind, region, country, state, marketplace: true }) }, 'OK'));
    } catch (error) {
        return fail(res, error, 'Could not start the Amazon connection');
    }
});

/**
 * POST /app/token/connect-link-for-client { clientId, country, region, basePath? } (agencyAuth) → { consentUrl }
 * An agency owner connecting a client's Amazon Ads.
 */
const createClientConnectLink = asyncHandler(async (req, res) => {
    const { clientId, basePath } = req.body || {};
    const country = String(req.body?.country || '').toUpperCase();
    const region = req.body?.region;
    if (!clientId || !country || !isRegion(region) || regionOf(country) !== region) {
        return res.status(400).json(new ApiResponse(400, null, 'clientId, country, and region are required'));
    }
    try {
        await grants.agencyClient({ adminId: req.adminId, clientId });
        const state = await createState({
            userId: clientId, kind: 'ads', region, flow: 'agency-ads', country, basePath, adminId: req.adminId,
        });
        return res.status(200).json(new ApiResponse(200, { consentUrl: consentUrl({ kind: 'ads', region, country, state, marketplace: true }) }, 'OK'));
    } catch (error) {
        return fail(res, error, 'Could not start the Amazon connection');
    }
});

/* ---- GET /auth/callback ------------------------------------------------------------------------------------------ */

const query = (params) => new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])
).toString();
const withQuery = (path, params) => { const q = query(params); return q ? `${path}?${q}` : path; };

/** True when the trip started on the eStore Factory pages and they are switched on. */
const toPages = (trip) => trip?.flow === 'onboarding' && trip.returnTo === 'pages' && estorefactory().enabled;
const pagesUrl = (path, params) => withQuery(`${estorefactory().pagesOrigin}${path}`, params);

/**
 * Where a finished trip goes next. `profileChoice: false` (an Ads trip where every marketplace's profile was picked
 * by itself, see applySingleProfiles) skips the profile page: there is nothing to choose.
 */
const nextScreen = (trip, { profileChoice = true } = {}) => {
    const { kind, region, country } = trip;
    if (trip.flow === 'onboarding') {
        if (toPages(trip)) {
            return kind === 'spapi'
                ? pagesUrl('/connect-accounts/', { connected: 'spapi', region })
                : (profileChoice ? pagesUrl('/profile-selection/', { region }) : pagesUrl('/connect-accounts/', { connected: 'ads', region }));
        }
        return withQuery('/connect-marketplaces', { connected: kind, region });
    }
    const base = trip.basePath || '';
    return kind === 'spapi'
        ? withQuery(`${base}/connect-accounts`, { country, region, spApiConnected: 'true' })
        : withQuery(`${base}/profile-selection`, { region });
};

/** After Ads on the pages: is a marketplace still waiting for the seller to pick between profiles? Unsure → yes. */
const profileChoiceLeft = async (trip) => {
    if (!(toPages(trip) && trip.kind === 'ads')) return true;
    try {
        return onboarding.needsProfileChoice(await onboarding.getChecklist(trip.userId), trip.region);
    } catch (error) {
        logger.warn(`[AmazonConnect] profile check failed for ${trip.userId}: ${error?.message}`);
        return true;
    }
};

/** Where a failed trip goes; `trip` is null when the state is unknown. */
const errorScreen = (trip, message, status) => {
    if (trip?.flow === 'onboarding') {
        return toPages(trip) ? pagesUrl('/connect-accounts/', { error: message }) : withQuery('/connect-marketplaces', { error: message });
    }
    // An account that is already connected elsewhere will not connect by trying again.
    return withQuery('/auth-error', { error: message, code: status, retry: status === 409 ? 'false' : undefined });
};

/** Runs a sign-in check (auth / agencyAuth) and reports whether it let the request through. */
const passes = (middleware, req) => new Promise((resolve) => {
    const res = {};
    res.status = () => res;
    res.json = () => { resolve(false); return res; };
    res.send = res.json;
    res.cookie = () => res;
    res.clearCookie = () => res;
    try {
        middleware(req, res, (err) => resolve(!err));
    } catch (_) {
        resolve(false);
    }
});

/** Is the person returning from Amazon the one who started the trip? */
const sameTraveller = async (req, trip) => {
    if (trip.flow === 'agency-ads') return (await passes(agencyAuth, req)) && String(req.adminId) === trip.adminId;
    return (await passes(auth, req)) && String(req.userId) === trip.userId;
};

/** Swaps Amazon's code for the refresh token and saves it where the trip says. */
const saveGrant = async (trip, { spCode, adsCode, sellingPartnerId }) => {
    const { kind, region, country, userId } = trip;
    if (trip.flow === 'onboarding') {
        if (kind === 'spapi') {
            await onboarding.connectSellerCentral({
                userId, region, authCode: spCode, sellingPartnerId,
                primaryCountry: trip.primaryCountry, plannedCountries: trip.plannedCountries,
            });
        } else {
            await onboarding.connectAds({ userId, region, authCode: adsCode });
        }
    } else if (trip.flow === 'agency-ads') {
        // The client must still belong to the agency when the seller comes back.
        await grants.agencyClient({ adminId: trip.adminId, clientId: userId });
        await grants.saveAdsGrant({ userId, country, region, authCode: adsCode });
        logger.info(`Agency ${trip.adminId} connected Ads for client ${userId} (${country}/${region})`);
    } else if (kind === 'spapi') {
        await grants.saveSpApiGrant({ userId, country, region, authCode: spCode, sellingPartnerId });
    } else {
        await grants.saveAdsGrant({ userId, country, region, authCode: adsCode });
    }
    // The marketplaces this seller may open have changed.
    invalidateMarketplaceAccess(userId);
};

/** GET /auth/callback — Amazon's return address. Always answers with a redirect. */
const amazonCallback = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const go = (url) => res.redirect(302, url);
    const p = req.query || {};
    const one = (v) => (Array.isArray(v) ? v[0] : v);
    const state = one(p.state);

    let trip = null;
    try {
        trip = await peekState(state);
        if (!trip) return go(errorScreen(null, 'This Amazon connection link has expired or was already used. Please connect again.', 400));

        if (!(await sameTraveller(req, trip))) {
            return go(errorScreen(trip, 'Please sign in with the account that started the Amazon connection, then connect again.', 401));
        }
        // Spend the state now that the right person is here; a second return with the same link stops here.
        const expect = { userId: trip.userId, kind: trip.kind, ...(trip.flow === 'agency-ads' ? { adminId: trip.adminId } : {}) };
        if (!(await consumeState(state, expect))) {
            return go(errorScreen(trip, 'This Amazon connection link has expired or was already used. Please connect again.', 400));
        }

        if (p.error) {
            const reason = String(one(p.error_description) || 'Amazon did not complete the connection').slice(0, 200);
            return go(errorScreen(trip, `${reason}. Please try again.`, 400));
        }
        const codes = {
            spCode: one(p.spapi_oauth_code),
            adsCode: one(p.code),
            sellingPartnerId: one(p.selling_partner_id),
        };
        if (!(trip.kind === 'spapi' ? codes.spCode : codes.adsCode)) {
            return go(errorScreen(trip, 'Amazon did not complete the connection. Please try again.', 400));
        }

        await saveGrant(trip, codes);
        // BidBison / Refunzo keep their own copy of the tokens: send them the new ones (never throws)
        await resendAmazonConnection(trip.userId);
        return go(nextScreen(trip, { profileChoice: await profileChoiceLeft(trip) }));
    } catch (error) {
        const status = error instanceof ApiError ? error.statusCode : 502;
        if (!(error instanceof ApiError)) logger.error(`[AmazonConnect] callback failed: ${error?.message}`);
        const what = trip?.kind === 'ads' ? 'Amazon Ads' : 'Amazon Seller Central';
        const message = error instanceof ApiError ? error.message : `Could not finish connecting to ${what}. Please try again.`;
        return go(errorScreen(trip, message, status));
    }
};

module.exports = { createConnectLink, createClientConnectLink, amazonCallback, nextScreen, errorScreen };
