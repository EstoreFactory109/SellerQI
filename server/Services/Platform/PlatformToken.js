// The eStore Factory login for the other products (BidBison, Refunzo).
//
// Everyone signs in through SellerQI's own endpoints (/app/login, /app/verify-user, the Google ones). Next to SellerQI's
// IBEX cookies those also set `esf_at`: an RS256 JWT signed with eStore Factory's key (public keys at
// /app/platform/.well-known/jwks.json). With COOKIE_DOMAIN on the shared parent domain (.estorefactory.com) every product's
// subdomain receives it. Its subject is the person's sfUserId, the id BidBison and Refunzo know them by.
//
// It lives 15 minutes. It is renewed from SellerQI's own refresh cookie (IBEXRefreshToken) by /app/refresh-token and by
// /app/platform/auth/refresh, so there is one session to sign out of.
const { randomUUID } = require('crypto');
const User = require('../../models/user-auth/userModel.js');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const logger = require('../../utils/Logger.js');
const { signingKeys } = require('./signingKeys.js');

const PLATFORM_TOKEN_COOKIE = 'esf_at';
const PLATFORM_TOKEN_AUDIENCE = 'estorefactory-apps';
const PLATFORM_TOKEN_TTL_SEC = 15 * 60;

// The one role the other products see. SellerQI's super admins are eStore Factory admins.
const roleOf = (user) => (user?.accessType === 'superAdmin' ? 'admin' : 'user');

// People who signed up before eStore Factory have no sfUserId: they get one the first time it is needed. Set only while it is
// still empty, so two parallel sign-ins agree on the same id.
const ensureSfUserId = async (user) => {
    if (!user) return null;
    if (user.sfUserId) return user.sfUserId;
    const updated = await User.findOneAndUpdate(
        { _id: user._id, $or: [{ sfUserId: null }, { sfUserId: { $exists: false } }] },
        { $set: { sfUserId: randomUUID() } },
        { new: true }
    ).select('sfUserId').lean();
    const id = updated?.sfUserId || (await User.findById(user._id).select('sfUserId').lean())?.sfUserId || null;
    user.sfUserId = id;
    return id;
};

const cookieOptions = () => ({ ...getHttpsCookieOptions(), maxAge: PLATFORM_TOKEN_TTL_SEC * 1000, path: '/' });

const issuePlatformToken = (user) => signingKeys().sign(
    { token_use: 'user', email: user.email, role: roleOf(user) },
    { audience: PLATFORM_TOKEN_AUDIENCE, subject: user.sfUserId, expiresInSec: PLATFORM_TOKEN_TTL_SEC }
).token;

/**
 * Sets `esf_at` for this SellerQI user. Skipped (not an error) when the signing key is not configured, so SellerQI's own sign-in
 * keeps working on its own; a failure is logged and the SellerQI sign-in still goes through.
 */
const setPlatformCookie = async (res, user) => {
    try {
        if (!user || !signingKeys().configured) return false;
        const full = user.email ? user : await User.findById(user._id || user.id || user).select('email accessType sfUserId').lean();
        if (!full) return false;
        await ensureSfUserId(full);
        res.cookie(PLATFORM_TOKEN_COOKIE, issuePlatformToken(full), cookieOptions());
        return true;
    } catch (error) {
        logger.error(`Could not set the eStore Factory sign-in cookie: ${error.message}`);
        return false;
    }
};

const clearPlatformCookie = (res) => {
    const { maxAge: _drop, ...options } = cookieOptions();
    res.clearCookie(PLATFORM_TOKEN_COOKIE, options);
};

/** The verified claims of an `esf_at` token. Throws (jsonwebtoken errors) when it is not valid. */
const verifyPlatformToken = (token) => {
    const payload = signingKeys().verify(token, PLATFORM_TOKEN_AUDIENCE);
    if (payload.token_use !== 'user' || !payload.sub) {
        const jwt = require('jsonwebtoken');
        throw new jwt.JsonWebTokenError('not a user token');
    }
    return payload;
};

module.exports = {
    PLATFORM_TOKEN_COOKIE,
    PLATFORM_TOKEN_AUDIENCE,
    PLATFORM_TOKEN_TTL_SEC,
    roleOf,
    ensureSfUserId,
    issuePlatformToken,
    setPlatformCookie,
    clearPlatformCookie,
    verifyPlatformToken,
};
