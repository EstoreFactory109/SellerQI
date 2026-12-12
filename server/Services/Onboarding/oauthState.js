/**
 * Single-use OAuth `state` for every trip to Amazon (Seller Central and Ads approvals).
 *
 * The server mints a random value, remembers who asked for it and for which Amazon region and
 * kind of connection (Seller Central or Ads), and accepts it back exactly once. The callback takes
 * the region from here, never from a cookie or the browser's storage: that is what kept the old
 * flow approving one region while saving the token against another. It also gives the callback a
 * real check that the person returning from Amazon is the one who left (the old client-side check
 * read a key nothing wrote, so it never ran).
 *
 * Same pattern as the Gmail connect flow (controllers/integration/GmailController.js).
 */
const crypto = require('crypto');
const { ApiError } = require('../../utils/ApiError.js');

const STATE_PREFIX = 'sqi:onboarding:oauth_state:';
const STATE_TTL_SECONDS = 15 * 60;
const KINDS = ['spapi', 'ads'];

const redis = () => {
    try {
        const { getRedisClient } = require('../../config/redisConn.js');
        return getRedisClient();
    } catch (_) {
        return null;
    }
};

const requireRedis = () => {
    const client = redis();
    // An unverifiable callback is exactly what state exists to prevent, so a missing store
    // fails the connect rather than proceeding without one.
    if (!client) throw new ApiError(503, 'Cannot connect Amazon right now: the state store is unavailable');
    return client;
};

const FLOWS = ['onboarding', 'connect', 'agency-ads'];
// The screen a trip returns to inside the dashboard: an agency's or the staff portal's view of a client, else the seller's own.
const BASE_PATH = /^\/(agency\/[A-Za-z0-9%._~-]{1,100}\/client\/[a-f0-9]{24}|esf\/client\/[a-f0-9]{24})$/;
const cleanBasePath = (value) => (typeof value === 'string' && BASE_PATH.test(value) ? value : '');

/**
 * Remembers one trip to Amazon. Amazon brings the seller back to SellerQI's backend (GET /auth/callback), which reads
 * this to know whose grant it is, where to save it and which screen comes next.
 *
 * @param {object} trip
 * @param {string} trip.userId   the signed-in seller (for flow 'agency-ads': the agency's client)
 * @param {'spapi'|'ads'} trip.kind
 * @param {'NA'|'EU'|'FE'} trip.region
 * @param {'onboarding'|'connect'|'agency-ads'} [trip.flow]
 *   onboarding: the multi-marketplace checklist (React /connect-marketplaces or the eStore Factory pages)
 *   connect: the single-marketplace "connect accounts" screen, for the seller, an agency client or a staff-managed client
 *   agency-ads: an agency owner connecting a client's Amazon Ads (checked with the AdminToken, not the seller's session)
 * @param {string} [trip.country] the marketplace the grant is saved against (connect and agency-ads)
 * @param {string} [trip.basePath] where the dashboard screens of this client live ('' for the seller's own)
 * @param {string} [trip.adminId] the agency owner (agency-ads)
 * @param {string} [trip.primaryCountry] onboarding: the main marketplace, sent with the first region's approval
 * @param {string[]} [trip.plannedCountries] onboarding: every marketplace the seller said they sell in
 * @param {'pages'|null} [trip.returnTo] onboarding: 'pages' when the trip started on the eStore Factory pages
 * @returns {Promise<string>} the state value to send to Amazon
 */
const createState = async ({
    userId, kind, region, flow = 'onboarding', country = null, basePath = '', adminId = null,
    primaryCountry = null, plannedCountries = [], returnTo = null,
}) => {
    const client = requireRedis();
    const state = crypto.randomBytes(32).toString('hex');
    await client.setEx(`${STATE_PREFIX}${state}`, STATE_TTL_SECONDS, JSON.stringify({
        userId: String(userId),
        kind,
        region,
        flow: FLOWS.includes(flow) ? flow : 'onboarding',
        country: country ? String(country).toUpperCase() : null,
        basePath: cleanBasePath(basePath),
        adminId: adminId ? String(adminId) : null,
        primaryCountry,
        plannedCountries,
        returnTo: returnTo === 'pages' ? 'pages' : null,
    }));
    return state;
};

const isStateValue = (state) => typeof state === 'string' && /^[0-9a-f]{64}$/.test(state);
const parse = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; } };

/** Reads a trip without using it up (the callback checks who is signed in before it spends the state). */
const peekState = async (state) => {
    if (!isStateValue(state)) return null;
    return parse(await requireRedis().get(`${STATE_PREFIX}${state}`));
};

/**
 * Accepts a state once. Returns its payload, or null when it is unknown, expired, already used, or does not match
 * `expect` (userId and kind, and adminId when given).
 */
const consumeState = async (state, expect = {}) => {
    if (!isStateValue(state)) return null;
    const client = requireRedis();
    const key = `${STATE_PREFIX}${state}`;

    // GETDEL where available, so two simultaneous callbacks cannot both accept it.
    const raw = typeof client.getDel === 'function'
        ? await client.getDel(key)
        : await client.get(key).then(async (value) => { if (value) await client.del(key); return value; });
    const payload = parse(raw);
    if (!payload) return null;
    for (const field of ['userId', 'kind', 'adminId']) {
        if (field in expect && payload[field] !== (expect[field] == null ? null : String(expect[field]))) return null;
    }
    return payload;
};

module.exports = { createState, peekState, consumeState, cleanBasePath, KINDS, FLOWS, STATE_TTL_SECONDS };
