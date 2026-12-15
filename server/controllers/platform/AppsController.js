/**
 * /app/apps: the services page on access.estorefactory.com opening the products. SellerQI's ApiResponse; refusals carry
 * a `code` in `data` (CARD_REQUIRED, APP_LOGIN_NOT_CONFIGURED, APP_ACCOUNT_FAILED) so the page can say the right thing.
 */
const { ApiResponse } = require('../../utils/ApiResponse.js');
const { ApiError } = require('../../utils/ApiError.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const logger = require('../../utils/Logger.js');
const { AppLaunchService } = require('../../Services/Platform/AppLaunchService.js');
const { setPlatformCookie } = require('../../Services/Platform/PlatformToken.js');
const movedDashboard = require('../../Services/Platform/MovedDashboardAccess.js');

const launcher = new AppLaunchService();

const answer = (fn) => asyncHandler(async (req, res) => {
    try {
        const { status = 200, data } = await fn(req, res);
        return res.status(status).json(new ApiResponse(status, data, 'OK'));
    } catch (error) {
        const status = error?.statusCode;
        if (error instanceof ApiError || (Number.isInteger(status) && status >= 400 && status < 600)) {
            return res.status(status).json(new ApiResponse(status, error.code ? { code: error.code } : null, error.message));
        }
        logger.error(`[Platform] apps ${req.method} ${req.originalUrl}: ${error?.message}`);
        return res.status(500).json(new ApiResponse(500, null, 'Something went wrong. Please try again.'));
    }
});

/** 200 { url } to open now; 202 { status: 'provisioning' } while the account inside the app is being set up. */
const launch = answer(async (req, res) => {
    const asAdmin = req.body?.admin === true;
    const result = await launcher.launch(req.userId, String(req.params.app), asAdmin);
    // The app reads the 15-minute sign-in cookie: hand the admin a fresh one with every launch (launch checked the role).
    if (asAdmin && result.url) await setPlatformCookie(res, req.userId);
    return { status: result.url ? 200 : 202, data: result };
});

/** { status: account state, data: { state, done, total } } (data: BidBison's first Amazon fetch; ready for the others). */
const status = answer(async (req) => {
    const app = String(req.params.app);
    const accountStatus = await launcher.status(req.userId, app);
    return { data: { status: accountStatus, data: await launcher.data(req.userId, app) } };
});

/** Customers moved from BidBison: whether to ask "Want your eStore Factory dashboard too?" ({ offer, marketplaces }). */
const dashboardAccess = answer(async (req) => ({ data: await movedDashboard.offerFor(req.userId) }));

/** They said yes: their BidBison Amazon connections are used here and the first fetch starts. */
const acceptDashboardAccess = answer(async (req) => ({ data: await movedDashboard.accept(req.userId) }));

module.exports = { launch, status, launcher, dashboardAccess, acceptDashboardAccess };
