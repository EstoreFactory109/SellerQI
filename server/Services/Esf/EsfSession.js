/**
 * Common login: a person signed in at eStore Factory opens SellerQI without signing in again.
 *
 * eStore Factory's access cookie (esf_at: RS256, 15 minutes, on the shared parent domain) is
 * checked against its published keys, the person is found by User.sfUserId, and SellerQI's own
 * session is issued exactly as a password login issues it (IBEXAccessToken / IBEXRefreshToken /
 * IBEXLocationToken). From then on SellerQI works as it always has, refresh included.
 *
 *   401 ESF_NO_SESSION       no eStore Factory session (or it expired): sign in there
 *   401 ESF_SIGNED_OUT       they signed out of SellerQI: only an explicit "continue" signs them in
 *   404 ESF_NOT_PROVISIONED  signed in there, but the SellerQI account is still being set up
 *   503                      eStore Factory's keys could not be loaded
 */
const User = require('../../models/user-auth/userModel.js');
const SellerCentralModel = require('../../models/user-auth/sellerCentralModel.js');
const { createAccessToken, createRefreshToken, createLocationToken } = require('../../utils/Tokens.js');
const { isConfigured, esfAuth } = require('./EsfPlatform.js');
const logger = require('../../utils/Logger.js');

class EsfSessionError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const ESF_COOKIE = 'esf_at';
// Set by SellerQI's logout when the session came from eStore Factory (whose session outlives it).
const ESF_SIGNED_OUT_COOKIE = 'sqi_signed_out';
// Marks a SellerQI session that came from eStore Factory, so logout knows to set the one above.
const ESF_SOURCE_COOKIE = 'sqi_esf';

/** The marketplace the dashboard opens on: the one they chose, else their first, else US. */
const marketplaceOf = async (user) => {
    if (user.preferredMarketplace?.country && user.preferredMarketplace?.region) return user.preferredMarketplace;
    const seller = await SellerCentralModel.findOne({ User: user._id }).sort({ createdAt: -1 }).select('sellerAccount.country sellerAccount.region').lean();
    const first = (seller?.sellerAccount || []).find((a) => a?.country && a?.region);
    return first ? { country: first.country, region: first.region } : { country: 'US', region: 'NA' };
};

/**
 * @param {Record<string,string>} cookies  the request's cookies
 * @param {{ explicit?: boolean }} options  explicit: the person clicked "Continue with eStore Factory"
 * @returns {Promise<{ user: object, tokens: { access: string, refresh: string, location: string } }>}
 */
const exchange = async (cookies, { explicit = false } = {}) => {
    if (!isConfigured()) throw new EsfSessionError(404, 'ESF_DISABLED', 'Common login is not set up');
    if (cookies?.[ESF_SIGNED_OUT_COOKIE] && !explicit) throw new EsfSessionError(401, 'ESF_SIGNED_OUT', 'You signed out of SellerQI');
    const token = cookies?.[ESF_COOKIE];
    if (!token) throw new EsfSessionError(401, 'ESF_NO_SESSION', 'Sign in at eStore Factory');
    let claims;
    try {
        claims = await esfAuth().verifyUserToken(token);
    } catch (error) {
        if (error.code === 'JWKS') {
            logger.error(`[ESF session] keys unavailable: ${error.message}`);
            throw new EsfSessionError(503, 'ESF_UNAVAILABLE', 'Sign-in is unavailable, try again in a moment');
        }
        throw new EsfSessionError(401, 'ESF_NO_SESSION', 'Sign in at eStore Factory');
    }

    const user = await User.findOne({ sfUserId: String(claims.sub).toLowerCase() })
        .select('_id firstName lastName email phone whatsapp accessType packageType subscriptionStatus isInTrialPeriod trialEndsDate preferredMarketplace')
        .lean();
    if (!user) throw new EsfSessionError(404, 'ESF_NOT_PROVISIONED', 'Your SellerQI account is being set up');
    // Staff logins use their own portal; an eStore Factory person is never one.
    if (user.accessType !== 'user') throw new EsfSessionError(403, 'ESF_NOT_ALLOWED', 'This account signs in another way');

    const where = await marketplaceOf(user);
    const [access, refresh, location] = await Promise.all([
        createAccessToken(user._id),
        createRefreshToken(user._id),
        createLocationToken(where.country, where.region),
    ]);
    if (!access || !refresh || !location) throw new Error('Could not create the session tokens');
    await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } }).catch(() => {});
    logger.info(`[ESF session] ${user._id} signed in through eStore Factory`);
    return { user, tokens: { access, refresh, location } };
};

module.exports = { exchange, EsfSessionError, ESF_COOKIE, ESF_SIGNED_OUT_COOKIE, ESF_SOURCE_COOKIE };
