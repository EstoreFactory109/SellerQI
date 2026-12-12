/**
 * Which portal, if any, this browser is already signed in to.
 *
 * Every portal keeps its own cookie (SuperAdminToken, ESFToken, AdminToken for
 * agencies, IBEX* for sellers), and cookies are shared by every tab. Without a
 * check, signing in to a second portal in another tab stacks a second session on
 * top of the first — the admin's impersonated IBEX cookies get overwritten by an
 * ESF login, and so on. The login pages ask this before rendering, and the login
 * endpoints ask it again before issuing anything, so one browser holds one session.
 *
 * Only VALID tokens count: an expired or revoked cookie is not a session and must
 * never lock someone out of the login page.
 */
const UserModel = require('../../models/user-auth/userModel.js');
const AccountMember = require('../../models/user-auth/AccountMemberModel.js');
const { verifyAccessToken, getActiveRefreshTokenUser } = require('../../utils/Tokens.js');

const SESSION_KINDS = {
    ADMIN: 'admin',
    ESF: 'esf',
    AGENCY: 'agency',
    USER: 'user',
};

const SESSION_LABELS = {
    [SESSION_KINDS.ADMIN]: 'Admin portal',
    [SESSION_KINDS.ESF]: 'eStore Factory portal',
    [SESSION_KINDS.AGENCY]: 'Agency portal',
    [SESSION_KINDS.USER]: 'SellerQI account',
};

/** Is this access token held by a member (not the owner) of the account? */
const isMemberToken = async (token) => {
    if (!token) return false;
    const decoded = await verifyAccessToken(token);
    return Boolean(decoded && decoded.isvalid && decoded.memberId);
};

/** Resolve a cookie's access token to its user ({ _id, accessType, firstName, lastName, email }), or null. */
const userFor = async (token) => {
    if (!token) return null;
    const decoded = await verifyAccessToken(token);
    if (!decoded || !decoded.isvalid) return null;
    // A removed member's token is not a session, or their browser would be sent to
    // an account that refuses them, then back to the login page, forever.
    if (decoded.memberId && !(await AccountMember.exists({ _id: decoded.memberId, owner: decoded.tokenData, status: 'active' }))) {
        return null;
    }
    return UserModel.findById(decoded.tokenData).select('accessType firstName lastName email').lean();
};

/**
 * @param {object} cookies req.cookies
 * @returns {Promise<{kind: string, label: string, home: string, inAccount: boolean} | null>}
 *
 * Checked most-privileged first: a super admin impersonating a seller also holds
 * IBEX cookies, and that browser belongs to the admin portal, not the seller.
 *
 * inAccount: a seller account is open in this browser (IBEX session) — for an
 * admin or ESF session that means they are inside a client's account, so the
 * page to send them back to may be a /seller-central-checker page.
 */
const resolveActiveSession = async (cookies = {}) => {
    // Independent lookups, so they run together; each is null for a missing cookie.
    const [admin, esf, agency, seller, refreshUser] = await Promise.all([
        userFor(cookies.SuperAdminToken),
        userFor(cookies.ESFToken),
        userFor(cookies.AdminToken),
        userFor(cookies.IBEXAccessToken),
        getActiveRefreshTokenUser(cookies.IBEXRefreshToken),
    ]);
    const [adminType, esfType, agencyType] = [admin, esf, agency].map((u) => (u ? u.accessType : null));
    const inAccount = Boolean(seller) || refreshUser !== null;
    // `user`: who is signed in (the eStore Factory pages show it; /app/profile needs a seller cookie the admin and staff
    // sessions do not have).
    const person = (u) => (u ? { firstName: u.firstName, lastName: u.lastName, email: u.email, accessType: u.accessType } : null);
    const make = (kind, home, who = null) => ({ kind, label: SESSION_LABELS[kind], home, inAccount, user: person(who) });

    if (adminType === 'superAdmin') {
        return make(SESSION_KINDS.ADMIN, '/manage-accounts', admin);
    }

    if (['esfUser', 'superAdmin'].includes(esfType)) {
        return make(SESSION_KINDS.ESF, '/esf/clients', esf);
    }

    // Only an agency owner's AdminToken makes this an agency session (a super admin's sign-in now gives the admin
    // session above, SuperAdminToken).
    if (agencyType === 'enterpriseAdmin') {
        return make(SESSION_KINDS.AGENCY, '/manage-agency-users', agency);
    }

    if (inAccount) {
        // A member joins an account that is already set up, so they go to its
        // dashboard. /analyse-account is the owner's first-scan page and never
        // moves on by itself.
        const home = (await isMemberToken(cookies.IBEXAccessToken)) ? '/seller-central-checker/dashboard' : '/analyse-account';
        return make(SESSION_KINDS.USER, home, seller);
    }

    return null;
};

module.exports = { SESSION_KINDS, SESSION_LABELS, resolveActiveSession };
