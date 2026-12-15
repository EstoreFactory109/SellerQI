// The sign-in endpoints BidBison and Refunzo call (their ESF_BASE_URL is this backend's /app/platform).
// There is one session, SellerQI's own: these renew or end it. No second sign-in system.
const jwt = require('jsonwebtoken');
const asyncHandler = require('../../utils/AsyncHandler.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const logger = require('../../utils/Logger.js');
const { refreshAccess, revokeRefreshToken, verifyAccessToken } = require('../../utils/Tokens.js');
const UserModel = require('../../models/user-auth/userModel.js');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const { signingKeys } = require('../../Services/Platform/signingKeys.js');
const { setPlatformCookie, clearPlatformCookie } = require('../../Services/Platform/PlatformToken.js');

// The public keys that check every eStore Factory token (the shared sign-in and the service tokens).
const jwks = (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(signingKeys().jwks());
};

// The admin's session is SuperAdminToken (15 days), with no refresh cookie: its esf_at is renewed from it,
// only while the account is still a super admin. Returns the user id, or null.
const adminFromCookie = async (req) => {
    const token = req.cookies?.SuperAdminToken;
    if (!token) return null;
    const decoded = await verifyAccessToken(token);
    if (!decoded?.isvalid || !decoded.tokenData) return null;
    const admin = await UserModel.findById(decoded.tokenData).select('accessType').lean();
    return admin?.accessType === 'superAdmin' ? String(admin._id) : null;
};

// The 15-minute sign-in cookie (esf_at) has run out: renew it, and SellerQI's access cookie, from SellerQI's refresh cookie
// (a seller), or from the admin's own session cookie (the super admin).
const refresh = asyncHandler(async (req, res) => {
    const refreshToken = req.cookies?.IBEXRefreshToken;
    const accessToken = refreshToken ? await refreshAccess(refreshToken) : null;
    const userId = accessToken ? jwt.decode(accessToken)?.id : null;
    if (!userId) {
        const adminId = await adminFromCookie(req);
        if (adminId) {
            if (!(await setPlatformCookie(res, adminId))) {
                return res.status(503).json(new ApiResponse(503, '', 'Sign-in is not set up yet.'));
            }
            return res.status(200).json(new ApiResponse(200, '', 'Session renewed'));
        }
        clearPlatformCookie(res);
        return res.status(401).json(new ApiResponse(401, '', 'Please sign in again.'));
    }
    if (!(await setPlatformCookie(res, userId))) {
        return res.status(503).json(new ApiResponse(503, '', 'Sign-in is not set up yet.'));
    }
    res.cookie('IBEXAccessToken', accessToken, getHttpsCookieOptions());
    return res.status(200).json(new ApiResponse(200, '', 'Session renewed'));
});

// Signing out from BidBison or Refunzo ends the one session everywhere.
const logout = asyncHandler(async (req, res) => {
    const refreshToken = req.cookies?.IBEXRefreshToken;
    if (refreshToken) {
        await revokeRefreshToken(refreshToken).catch((error) => logger.error(`Could not revoke the session: ${error.message}`));
    }
    const { maxAge: _drop, ...options } = getHttpsCookieOptions();
    for (const name of ['AdminToken', 'SuperAdminToken', 'ESFToken', 'IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken']) res.clearCookie(name, options);
    clearPlatformCookie(res);
    return res.status(200).json(new ApiResponse(200, '', 'Signed out'));
});

module.exports = { jwks, refresh, logout };
