/**
 * SP-API (Seller Central) credentials. There are two sets:
 *   old: SPAPI_CLIENT_ID / SPAPI_CLIENT_SECRET / AMAZON_SP_API_APPLICATION_ID: every connection made before the new
 *        set existed. Those refresh tokens only work with these credentials, so they stay until the seller reconnects.
 *   new: SPAPI_NEW_CLIENT_ID / SPAPI_NEW_CLIENT_SECRET / SPAPI_NEW_APPLICATION_ID: every new connection and every
 *        reconnect, once the new id and secret are set. Without them, new connections keep using the old set.
 *   bidbison: BIDBISON_SPAPI_CLIENT_ID / BIDBISON_SPAPI_CLIENT_SECRET / BIDBISON_SPAPI_APPLICATION_ID: BidBison's own
 *        client. Only for the Seller Central connections of BidBison customers moved to eStore Factory, copied from
 *        BidBison when they turn the dashboard on (Services/Platform/MovedDashboardAccess.js). Never used for new ones.
 * Each saved refresh token carries which set made it (spApiCredentials on the marketplace and on its RegionGrant;
 * missing means old). Services/Sp_API/credentialSets.js picks the set for a token.
 */
const SETS = ['old', 'new', 'bidbison'];

const credentialSet = (set = 'old') => {
    if (set === 'new') {
        return {
            set: 'new',
            clientId: process.env.SPAPI_NEW_CLIENT_ID,
            clientSecret: process.env.SPAPI_NEW_CLIENT_SECRET,
            // The same Amazon app with new LWA credentials keeps its application id.
            applicationId: process.env.SPAPI_NEW_APPLICATION_ID || process.env.AMAZON_SP_API_APPLICATION_ID,
            beta: (process.env.SPAPI_NEW_BETA || process.env.AMAZON_SP_API_BETA) === 'true',
        };
    }
    if (set === 'bidbison') {
        return {
            set: 'bidbison',
            clientId: process.env.BIDBISON_SPAPI_CLIENT_ID,
            clientSecret: process.env.BIDBISON_SPAPI_CLIENT_SECRET,
            applicationId: process.env.BIDBISON_SPAPI_APPLICATION_ID,
            beta: false,
        };
    }
    return {
        set: 'old',
        clientId: process.env.SPAPI_CLIENT_ID,
        clientSecret: process.env.SPAPI_CLIENT_SECRET,
        applicationId: process.env.AMAZON_SP_API_APPLICATION_ID,
        beta: process.env.AMAZON_SP_API_BETA === 'true',
    };
};

/** The set every new connection and reconnect uses: new once its id and secret are set, otherwise old. */
const setForNewConnections = () => (process.env.SPAPI_NEW_CLIENT_ID && process.env.SPAPI_NEW_CLIENT_SECRET ? 'new' : 'old');

/** True once BidBison's own client is set (needed to use a moved customer's BidBison connection). */
const bidbisonConfigured = () => Boolean(process.env.BIDBISON_SPAPI_CLIENT_ID && process.env.BIDBISON_SPAPI_CLIENT_SECRET);

/** A stored marker as a set name: 'new' and 'bidbison' are themselves, anything else (including none) is the old set. */
const setOf = (marker) => (marker === 'new' || marker === 'bidbison' ? marker : 'old');

// The old set, read at use time. Kept as the module's default shape (credentials.clientId / clientSecret) so the
// scripts that still import it keep working; code that refreshes a seller's token picks the token's own set instead.
const credentials = {
    get clientId() { return process.env.SPAPI_CLIENT_ID; },
    get clientSecret() { return process.env.SPAPI_CLIENT_SECRET; },
};
Object.defineProperties(credentials, {
    SETS: { value: SETS },
    credentialSet: { value: credentialSet },
    setForNewConnections: { value: setForNewConnections },
    setOf: { value: setOf },
    bidbisonConfigured: { value: bidbisonConfigured },
});

module.exports = credentials;
