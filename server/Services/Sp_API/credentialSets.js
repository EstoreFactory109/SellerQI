/**
 * Which SP-API credential set (old or new, see ./config.js) a stored refresh token belongs to.
 *
 * A refresh token only works with the LWA client that created it, so every refresh must use the token's own set.
 * The set is saved next to the token (spApiCredentials on Seller.sellerAccount[] and on RegionGrant; missing = old).
 * Answers are cached by a hash of the token for an hour, so the data pipeline does not read the database on every
 * refresh. A reconnect saves a new token, which is a new cache key, so the cache never serves a stale set.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const { credentialSet, setOf } = require('./config.js');
const logger = require('../../utils/Logger.js');

const TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 20000;
const cache = new Map(); // tokenHash -> { set, at }

const keyOf = (refreshToken) => crypto.createHash('sha256').update(String(refreshToken)).digest('hex');

const remember = (key, set) => {
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(key, { set, at: Date.now() });
    return set;
};

const findMarker = async (userId, refreshToken) => {
    const sellerQuery = userId
        ? { User: userId, 'sellerAccount.spiRefreshToken': refreshToken }
        : { 'sellerAccount.spiRefreshToken': refreshToken };
    const seller = await Seller.findOne(sellerQuery)
        .select('sellerAccount.spiRefreshToken sellerAccount.spApiCredentials').lean();
    const account = seller?.sellerAccount?.find((a) => a.spiRefreshToken === refreshToken);
    if (account) return account.spApiCredentials;
    // Approved but no marketplace confirmed yet: the token is only on the region's grant.
    const grantQuery = userId ? { User: userId, spiRefreshToken: refreshToken } : { spiRefreshToken: refreshToken };
    const grant = await RegionGrant.findOne(grantQuery).select('spApiCredentials').lean();
    return grant?.spApiCredentials;
};

/** 'old' or 'new'. Unknown tokens and lookup failures are the old set, which every token had before the new one. */
const credentialSetForToken = async (userId, refreshToken) => {
    if (!refreshToken) return 'old';
    const key = keyOf(refreshToken);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.set;
    // No database connection (a unit test, a tool without one): never wait on mongoose's buffer, and don't cache.
    if (mongoose.connection.readyState !== 1) return 'old';
    try {
        return remember(key, setOf(await findMarker(userId, refreshToken)));
    } catch (error) {
        logger.warn(`[SP-API credentials] could not read the credential set of a token, using the old set: ${error.message}`);
        return 'old';
    }
};

/** { set, clientId, clientSecret, applicationId } for the token's own set. */
const credentialsForToken = async (userId, refreshToken) => credentialSet(await credentialSetForToken(userId, refreshToken));

/** For tests. */
const clearCredentialSetCache = () => cache.clear();

module.exports = { credentialSetForToken, credentialsForToken, clearCredentialSetCache };
