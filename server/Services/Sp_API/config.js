/**
 * SP-API (Seller Central) credentials. There are two sets:
 *   old: SPAPI_CLIENT_ID / SPAPI_CLIENT_SECRET / AMAZON_SP_API_APPLICATION_ID: every connection made before the new
 *        set existed. Those refresh tokens only work with these credentials, so they stay until the seller reconnects.
 *   new: SPAPI_NEW_CLIENT_ID / SPAPI_NEW_CLIENT_SECRET / SPAPI_NEW_APPLICATION_ID: every new connection and every
 *        reconnect, once the new id and secret are set. Without them, new connections keep using the old set.
 * Each saved refresh token carries which set made it (spApiCredentials on the marketplace and on its RegionGrant;
 * missing means old). Services/Sp_API/credentialSets.js picks the set for a token.
 */
const SETS = ['old', 'new'];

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

/** A stored marker as a set name: anything but 'new' (including none) is the old set. */
const setOf = (marker) => (marker === 'new' ? 'new' : 'old');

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
});

module.exports = credentials;
