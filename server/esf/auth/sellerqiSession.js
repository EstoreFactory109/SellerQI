// A sign-in on the eStore Factory pages also signs the person in to SellerQI's dashboard: SellerQI's own session cookies
// (IBEXAccessToken, IBEXRefreshToken, IBEXLocationToken), made the way SellerQI's login makes them. With COOKIE_DOMAIN set to the
// shared parent domain the dashboard host receives them, so "Open my dashboard" needs no second sign-in.
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const User = require('../../models/user-auth/userModel.js');
const { createAccessToken, createRefreshToken, createLocationToken, revokeRefreshToken } = require('../../utils/Tokens.js');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const { logger } = require('../utils/logger.js');
const COOKIES = ['IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken'];
// The marketplace the dashboard opens on: the one they chose, else their first connected one, else the US.
const marketplaceOf = async (userId) => {
    const user = await User.findById(userId).select('preferredMarketplace').lean();
    if (user?.preferredMarketplace?.country && user.preferredMarketplace.region)
        return user.preferredMarketplace;
    const seller = await Seller.findOne({ User: userId }).sort({ createdAt: -1 }).select('sellerAccount.country sellerAccount.region').lean();
    const first = (seller?.sellerAccount || []).find((a) => a?.country && a?.region);
    return first ? { country: first.country, region: first.region } : { country: 'US', region: 'NA' };
};
// Sets SellerQI's cookies for this person. A failure is logged and the eStore Factory sign-in still goes through: the dashboard
// then simply asks them to sign in.
const startSellerqiSession = async (res, user) => {
    try {
        const where = await marketplaceOf(user.sellerqiUserId);
        const [access, refresh, location] = await Promise.all([
            createAccessToken(user.sellerqiUserId),
            createRefreshToken(user.sellerqiUserId),
            createLocationToken(where.country, where.region)
        ]);
        if (!access || !refresh || !location)
            throw new Error('Could not create the SellerQI session tokens');
        const options = getHttpsCookieOptions();
        res.cookie('IBEXAccessToken', access, options).cookie('IBEXRefreshToken', refresh, options).cookie('IBEXLocationToken', location, options);
        // A fresh sign-in: any earlier "signed out" marker no longer applies.
        res.clearCookie('sqi_signed_out', { ...options, maxAge: undefined, httpOnly: false });
        await User.updateOne({ _id: user.sellerqiUserId }, { $set: { lastLoginAt: new Date() } }).catch(() => undefined);
    }
    catch (error) {
        logger.error('Could not start the SellerQI session', error, { userId: user.id });
    }
};
// Signing out ends the SellerQI session too: its refresh token is revoked and its cookies cleared.
// Left by SellerQI's own sign-out (UserController.logoutUser) for its sign-in page: "end the eStore Factory session too".
const SIGNED_OUT_MARKER = 'sqi_signed_out';
const endSellerqiSession = async (req, res) => {
    const refresh = req.cookies?.IBEXRefreshToken;
    if (refresh)
        await revokeRefreshToken(refresh).catch((error) => logger.error('Could not revoke the SellerQI session', error));
    const { maxAge: _drop, ...options } = getHttpsCookieOptions();
    for (const name of COOKIES)
        res.clearCookie(name, options);
    res.clearCookie(SIGNED_OUT_MARKER, { ...options, httpOnly: false });
};

module.exports = { startSellerqiSession, endSellerqiSession, marketplaceOf, SIGNED_OUT_MARKER };
