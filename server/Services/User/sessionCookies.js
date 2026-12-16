/**
 * One sign-in page (access.estorefactory.com/sign-in/) for everyone, so the server picks the session by who signed in:
 *   - superAdmin (also the eStore Factory owner) → the admin session, SuperAdminToken. It opens SellerQI's
 *     Manage accounts and the eStore Factory portal (esfAuth accepts it too);
 *   - esfUser (eStore Factory staff, account managers included) → the portal session, ESFToken;
 *   - anyone else → the seller (or agency) session, AdminToken + IBEX* (set by the login handlers themselves).
 *
 * A browser holds one session: every sign-in clears the other kinds' cookies, and one sign-out clears them all.
 * The kind names are those of activeSession.js.
 */
const UserModel = require('../../models/user-auth/userModel.js');
const { createAccessToken, revokeRefreshToken } = require('../../utils/Tokens.js');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const { setPlatformCookie, clearPlatformCookie } = require('../Platform/PlatformToken.js');
const { SESSION_KINDS } = require('./activeSession.js');
const logger = require('../../utils/Logger.js');

/** Every cookie that makes up a session of any kind (esf_at is handled by PlatformToken). */
const SESSION_COOKIES = ['SuperAdminToken', 'ESFToken', 'AdminToken', 'IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken'];

/** Clear every session cookie except those about to be set on the same response. */
const clearSessionCookies = (res, keep = []) => {
    const options = getHttpsCookieOptions();
    for (const name of SESSION_COOKIES) if (!keep.includes(name)) res.clearCookie(name, options);
};

/** The sign-out of every portal: revoke the open account's refresh token, then clear every session cookie. */
const endAllSessions = async (req, res) => {
    const refreshToken = req.cookies?.IBEXRefreshToken;
    if (refreshToken) await revokeRefreshToken(refreshToken);
    clearSessionCookies(res);
    clearPlatformCookie(res);
};

/** The cookies of a client account that an admin or eStore Factory staff member opened (Login as user / open client). */
const CLIENT_COOKIES = ['IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken'];

/**
 * Leave the client account an admin or staff member opened, and only that: its refresh token is revoked and its cookies cleared.
 * The admin's or staff member's own session (SuperAdminToken / ESFToken) and the shared sign-in (esf_at) stay, so they land back
 * on their own pages still signed in. A seller's own sign-out still uses endAllSessions.
 */
const leaveClientSession = async (req, res) => {
    const refreshToken = req.cookies?.IBEXRefreshToken;
    if (refreshToken) await revokeRefreshToken(refreshToken);
    const options = getHttpsCookieOptions();
    for (const name of CLIENT_COOKIES) res.clearCookie(name, options);
};

/** The session kind a seller-style sign-in (AdminToken + IBEX*) gives this person. */
const sellerKindFor = (user) => (user?.accessType === 'enterpriseAdmin' ? SESSION_KINDS.AGENCY : SESSION_KINDS.USER);

/** Is this person signed in to a portal (admin or staff) rather than to a seller account? */
const isPortalAccount = (user) => ['superAdmin', 'esfUser'].includes(user?.accessType);

/**
 * Sign a super admin or a staff member in: the portal cookie only, every other session cookie cleared.
 * @returns {Promise<string|null>} the session kind, or null if the token could not be made.
 */
const issuePortalSession = async (res, user) => {
    const admin = user.accessType === 'superAdmin';
    const cookie = admin ? 'SuperAdminToken' : 'ESFToken';
    const token = await createAccessToken(user._id);
    if (!token) return null;
    clearSessionCookies(res, [cookie]);
    if (admin) {
        // The admin is also a platform user (BidBison and Refunzo admin panels read role 'admin' from it).
        await setPlatformCookie(res, user);
    } else {
        clearPlatformCookie(res);
    }
    res.cookie(cookie, token, getHttpsCookieOptions());
    await UserModel.findByIdAndUpdate(user._id, { lastLoginAt: new Date() });
    logger.info(`${admin ? 'Admin' : 'eStore Factory staff'} ${user._id} signed in`);
    return admin ? SESSION_KINDS.ADMIN : SESSION_KINDS.ESF;
};

module.exports = { SESSION_COOKIES, CLIENT_COOKIES, clearSessionCookies, endAllSessions, leaveClientSession, sellerKindFor, isPortalAccount, issuePortalSession };
