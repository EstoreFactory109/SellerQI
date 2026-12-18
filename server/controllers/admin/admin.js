const mongoose = require('mongoose');
const { getUserByEmail } = require('../../Services/User/userServices.js');
const { deleteUserById } = require('../../Services/User/deleteUserService.js');
const { enqueueFullUserDataPurge } = require('../../Services/BackgroundJobs/deleteUserQueue.js');
const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const { createAccessToken, createRefreshToken, createLocationToken, revokeRefreshToken } = require('../../utils/Tokens.js');
const { verifyPassword, upgradeHashIfNeeded } = require('../../utils/HashPassword.js');
const logger = require('../../utils/Logger.js');
const UserModel = require('../../models/user-auth/userModel.js');
const AccountMember = require('../../models/user-auth/AccountMemberModel.js');
const PaymentLogs = require('../../models/system/PaymentLogsModel.js');
const Subscription = require('../../models/user-auth/SubscriptionModel.js');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const { endAllSessions } = require('../../Services/User/sessionCookies.js');
const {
    PAID_CAPABLE_PLANS,
    resolveAccountStatus,
    refundedMatchClause,
    subscriptionRefundQuery
} = require('../../utils/accountStatus.js');
const RazorpayService = require('../../Services/Razorpay/RazorpayService.js');
const StripeService = require('../../Services/Stripe/StripeService.js');
const { LISTED_ACCOUNTS_MATCH, pickCountry, mapLimit } = require('../../utils/adminAccountCounts.js');

// Last card-issuer country seen per Stripe customer, for the Users by Country chart (see getCountryStats).
const cardCountryCache = new Map();

/**
 * Export all accounts as CSV
 * Uses the same aggregation as getAllAccounts to avoid loading heavy fields.
 * Protected route - requires superAdmin access.
 */
const exportAllAccountsCsv = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        const accounts = await UserModel.aggregate([
            {
                $project: {
                    firstName: 1,
                    lastName: 1,
                    email: 1,
                    phone: 1,
                    accessType: 1,
                    packageType: 1,
                    isAgencyClient: 1,
                    subscriptionStatus: 1,
                    createdAt: 1
                }
            },
            { $sort: { createdAt: -1 } }
        ]);

        const header = [
            'First Name',
            'Last Name',
            'Email',
            'Phone Number',
            'Access Type',
            'Package Type',
            'Subscription Status',
            'Created At'
        ];

        const escapeCsv = (value) => {
            if (value === null || value === undefined) return '';
            const str = String(value);
            if (str.includes('"') || str.includes(',') || str.includes('\n')) {
                return `"${str.replace(/"/g, '""')}"`;
            }
            return str;
        };

        // Format date as DD/MM/YYYY
        const formatDateDDMMYYYY = (dateVal) => {
            if (!dateVal) return '';
            const d = new Date(dateVal);
            if (isNaN(d.getTime())) return '';
            const day = String(d.getDate()).padStart(2, '0');
            const month = String(d.getMonth() + 1).padStart(2, '0');
            const year = d.getFullYear();
            return `${day}/${month}/${year}`;
        };

        const displayPackageType = (acc) =>
            acc.isAgencyClient ? 'Agency Client' : acc.packageType;

        const rows = accounts.map(acc => [
            escapeCsv(acc.firstName),
            escapeCsv(acc.lastName),
            escapeCsv(acc.email),
            escapeCsv(acc.phone),
            escapeCsv(acc.accessType),
            escapeCsv(displayPackageType(acc)),
            escapeCsv(acc.subscriptionStatus),
            escapeCsv(formatDateDDMMYYYY(acc.createdAt))
        ].join(','));

        const csvContent = [header.join(','), ...rows].join('\n');

        const filename = `accounts-export-${new Date().toISOString().split('T')[0]}.csv`;
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.status(200).send(csvContent);
    } catch (error) {
        logger.error(new ApiError(500, `Error exporting accounts CSV: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to export accounts CSV"));
    }
});

/**
 * SuperAdmin Login Controller
 * Handles authentication for superAdmin users only
 */
const adminLogin = asyncHandler(async (req, res) => {
    const { email, password } = req.body;

    // Validate required fields
    if (!email || !password) {
        logger.error(new ApiError(400, "Email and password are required"));
        return res.status(400).json(new ApiResponse(400, "", "Email and password are required"));
    }

    // Check if user exists
    const user = await getUserByEmail(email);
    if (!user) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    // Verify user has superAdmin access
    if (user.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    // Verify password
    const isPasswordValid = await verifyPassword(password, user.password);
    if (!isPasswordValid) {
        logger.error(new ApiError(401, "Invalid credentials"));
        return res.status(401).json(new ApiResponse(401, "", "Invalid credentials"));
    }
    await upgradeHashIfNeeded(user._id, password, user.password);

    // Create admin access token
    const adminToken = await createAccessToken(user._id);
    if (!adminToken) {
        logger.error(new ApiError(500, "Failed to create admin token"));
        return res.status(500).json(new ApiResponse(500, "", "Failed to create admin token"));
    }

    // Prepare response data
    const responseData = {
        adminId: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        accessType: user.accessType,
        packageType: user.packageType
    };

    // Set secure cookie options
    const cookieOptions = getHttpsCookieOptions();

    logger.info(`Admin ${user.accessType} ${user._id} logged in successfully`);

    // Set admin token cookie and return response
    res.status(200)
        .cookie("SuperAdminToken", adminToken, cookieOptions)
        .json(new ApiResponse(200, responseData, "Admin login successful"));
});

/**
 * SuperAdmin Logout Controller
 * Handles logout for superAdmin users by clearing cookies
 */
const adminLogout = asyncHandler(async (req, res) => {
    // The same sign-out as everyone's: it also ends a client account opened from here (its IBEX refresh token is revoked,
    // or the impersonation would stay valid on their account) and the eStore Factory portal, which shares this session.
    await endAllSessions(req, res);
    logger.info(`Admin ${req.SuperAdminId} logged out`);
    res.status(200).json(new ApiResponse(200, "", "Admin logout successful"));
});

/**
 * Shared sellerCentral + subscription $lookup stages, reused by both the main
 * accounts list and the agency-clients endpoint so both return identical row shapes.
 */
const buildAccountLookupStages = () => ([
    // Lookup sellerCentral with projection to exclude large arrays
    {
        $lookup: {
            from: 'sellers', // MongoDB collection name (lowercase, pluralized)
            let: { sellerCentralId: '$sellerCentral' },
            pipeline: [
                { $match: { $expr: { $eq: ['$_id', '$$sellerCentralId'] } } },
                {
                    $project: {
                        brand: 1,
                        selling_partner_id: 1,
                        // Only project essential fields from sellerAccount, excluding products and TotatProducts
                        sellerAccount: {
                            $map: {
                                input: '$sellerAccount',
                                as: 'acc',
                                in: {
                                    spiRefreshToken: '$$acc.spiRefreshToken',
                                    adsRefreshToken: '$$acc.adsRefreshToken',
                                    country: '$$acc.country',
                                    region: '$$acc.region',
                                    ProfileId: '$$acc.ProfileId',
                                    selling_partner_id: '$$acc.selling_partner_id'
                                    // products and TotatProducts are NOT included
                                }
                            }
                        }
                    }
                }
            ],
            as: 'sellerCentralData'
        }
    },
    { $addFields: { sellerCentral: { $arrayElemAt: ['$sellerCentralData', 0] } } },
    { $project: { sellerCentralData: 0 } },
    // Lookup subscription (paymentGateway/stripeCustomerId/renewal dates)
    {
        $lookup: {
            from: 'subscriptions',
            let: { uid: '$_id' },
            pipeline: [
                { $match: { $expr: { $eq: ['$userId', '$$uid'] } } },
                {
                    $project: {
                        paymentGateway: 1,
                        stripeCustomerId: 1,
                        nextBillingDate: 1,
                        currentPeriodEnd: 1,
                        paymentStatus: 1,
                        // Collapsed to a boolean here rather than projecting the whole paymentHistory
                        // array across the join - resolveAccountStatus only needs "was there a refund".
                        hasRefundedPayment: { $in: ['refunded', { $ifNull: ['$paymentHistory.status', []] }] }
                    }
                }
            ],
            as: 'subscriptionData'
        }
    },
    { $addFields: { subscriptionInfo: { $arrayElemAt: ['$subscriptionData', 0] } } },
    { $project: { subscriptionData: 0 } }
]);

/**
 * Adds the computed display fields (fullName, brand, renewalDate, etc.) shared by
 * the main accounts list and the agency-clients endpoint.
 */
const { isActiveNow } = require('../../Services/Activity/activityService.js');

const mapAccountFields = (account) => ({
    ...account,
    fullName: `${account.firstName} ${account.lastName}`,
    joinedDate: account.createdAt,
    lastUpdated: account.updatedAt,
    isAdmin: account.accessType === 'superAdmin',
    hasValidSubscription: account.subscriptionStatus === 'active',
    // Check if trial is expired
    isTrialExpired: account.isInTrialPeriod && account.trialEndsDate && new Date() > new Date(account.trialEndsDate),
    // Include brand from sellerCentral
    brand: account.sellerCentral?.brand || null,
    // Renewal date sourced from the Subscription doc, already synced from Stripe via webhooks
    renewalDate: account.subscriptionInfo?.nextBillingDate || account.subscriptionInfo?.currentPeriodEnd || null,
    isActiveNow: isActiveNow(account.lastActiveAt),
});

/**
 * Bounded card-connected check, mutating each account in place. Only ever call this on an
 * already-bounded list (a single page, or one agency's clients) to avoid firing a Stripe
 * call per user across the whole table.
 *
 * Stripe subscriptions get a live paymentMethods lookup. Razorpay has no equivalent
 * "list saved payment methods" concept in this codebase's integration, so a Razorpay
 * subscription is treated as card-connected once it has a recorded successful payment
 * (paymentStatus 'paid') - if Razorpay charged them at least once, a valid instrument
 * was used. paymentGateway is compared case-insensitively: RazorpayService writes it
 * inconsistently as both 'razorpay' and 'RAZORPAY' across the codebase.
 */
const attachCardConnectedStatus = async (accounts) => {
    await Promise.all(accounts.map(async (account) => {
        const subInfo = account.subscriptionInfo;
        const gateway = subInfo?.paymentGateway?.toLowerCase();

        if (gateway === 'stripe' && subInfo?.stripeCustomerId) {
            try {
                const cardStatus = await StripeService.getCardConnectionStatus(subInfo.stripeCustomerId);
                account.cardConnected = cardStatus.connected;
                // Keep the card recorded from a Fix it payment when the plan customer has none.
                if (cardStatus.connected) {
                    account.cardBrand = cardStatus.brand;
                    account.cardLast4 = cardStatus.last4;
                }
            } catch (error) {
                logger.error(`Failed to fetch card status for stripeCustomerId ${subInfo.stripeCustomerId}: ${error.message}`);
                account.cardConnected = null; // unknown - Stripe call failed
            }
        } else if (gateway === 'razorpay') {
            account.cardConnected = subInfo.paymentStatus === 'paid';
        } else {
            account.cardConnected = false;
        }
    }));
};

/**
 * Builds the pre/post-lookup $match stages for getAllAccounts, from optional query filters.
 * Kept separate so the pipeline stays readable - each stage below is pushed in
 * the exact order it needs to run in the aggregation.
 */
const buildAccountsPipeline = (filters) => {
    const { packageType, statusFilter, startDate, endDate, brand, search, spApiFilter, adsFilter, hideAgencyClients, hideAgencyOwners, hideEsfStaff } = filters;
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pipeline = [];

    // Stage 1: Project only needed user fields
    pipeline.push({
        $project: {
            firstName: 1,
            lastName: 1,
            email: 1,
            phone: 1,
            whatsapp: 1,
            accessType: 1,
            packageType: 1,
            isAgencyClient: 1,
            agencyName: 1,
            subscriptionStatus: 1,
            isInTrialPeriod: 1,
            trialEndsDate: 1,
            isVerified: 1,
            profilePic: 1,
            createdAt: 1,
            updatedAt: 1,
            adminId: 1,
            sellerCentral: 1,
            // Activity monitoring: shown as the "Last active" column.
            lastActiveAt: 1,
            // ESF clients get a "Link Zoho Billing" action; the customer name labels it.
            isEsfClient: 1,
            'zohoBilling.customerId': 1,
            'zohoBilling.customerName': 1,
            // A card added by paying for a Fix it package: the "Card Added" status and card column.
            cardAddedAt: 1,
            cardBrand: 1,
            cardLast4: 1
        }
    });

    // Stage 2: Pre-lookup filters that only touch fields already on the User doc
    const now = new Date();
    // A trial counts as expired once trialEndsDate has passed (missing/null trialEndsDate means "not expired",
    // matching the isTrialExpired computed field used elsewhere) - kept in one place so filter/stats/row-label agree.
    const trialExpiredClause = { isInTrialPeriod: true, trialEndsDate: { $ne: null, $lt: now } };
    const trialActiveClause = { isInTrialPeriod: true, $or: [{ trialEndsDate: null }, { trialEndsDate: { $gte: now } }] };

    const preMatchClauses = [];
    // Agency clients are shown nested under their agency's expandable row instead of as
    // top-level rows - only applied in the paginated (ManageAccounts) path, see getAllAccounts.
    if (hideAgencyClients) {
        preMatchClauses.push({ isAgencyClient: { $ne: true } });
    }
    // ESF staff are not customers: no brand, no plan, no data of their own. They are
    // not listed on this page at all - not even by search.
    if (hideEsfStaff) {
        preMatchClauses.push({ accessType: { $ne: 'esfUser' } });
    }
    // Agencies are browsed from the Agency filter only, not in the default list.
    if (hideAgencyOwners) {
        preMatchClauses.push({ packageType: { $ne: 'AGENCY' } });
    }
    if (packageType && packageType !== 'all') {
        preMatchClauses.push({ packageType });
    }
    if (statusFilter === 'paid') {
        // Paid: a Pro user who isn't (still) in a trial - matches the "Paid" stat card definition
        preMatchClauses.push({ packageType: 'PRO', isInTrialPeriod: { $ne: true } });
    } else if (statusFilter === 'trial') {
        preMatchClauses.push(trialActiveClause);
    } else if (statusFilter === 'expired') {
        // Expired: paid plan lapsed (past_due) OR a trial ended without converting - not a cancellation either way
        preMatchClauses.push({ $or: [{ subscriptionStatus: 'past_due' }, trialExpiredClause] });
    } else if (statusFilter === 'cancelled' || statusFilter === 'refunded') {
        // Both start from a cancellation - they're split apart by the refund signal in the
        // post-lookup stage below, which needs the joined subscriptionInfo to exist first.
        preMatchClauses.push({ subscriptionStatus: 'cancelled' });
    }

    if (startDate || endDate) {
        const createdAtMatch = {};
        if (startDate) {
            const start = new Date(startDate);
            start.setHours(0, 0, 0, 0);
            createdAtMatch.$gte = start;
        }
        if (endDate) {
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);
            createdAtMatch.$lte = end;
        }
        preMatchClauses.push({ createdAt: createdAtMatch });
    }
    if (preMatchClauses.length > 0) {
        pipeline.push({ $match: preMatchClauses.length === 1 ? preMatchClauses[0] : { $and: preMatchClauses } });
    }

    // Stage 3: Sort by newest first
    pipeline.push({ $sort: { createdAt: -1 } });

    // Stage 4: sellerCentral + subscription lookups (shared with the agency-clients endpoint)
    pipeline.push(...buildAccountLookupStages());

    // Stage 5: Post-lookup filters (need sellerCentral to exist first: brand, search, SP-API/Ads connection)
    const connectionExpr = (tokenField) => ({
        $gt: [
            {
                $size: {
                    $filter: {
                        input: { $ifNull: ['$sellerCentral.sellerAccount', []] },
                        as: 'acc',
                        cond: {
                            $and: [
                                { $ne: [`$$acc.${tokenField}`, null] },
                                { $ne: [`$$acc.${tokenField}`, ''] }
                            ]
                        }
                    }
                }
            },
            0
        ]
    });

    const postMatchAnd = [];
    if (brand) {
        postMatchAnd.push({ 'sellerCentral.brand': { $regex: escapeRegex(brand), $options: 'i' } });
    }
    if (search) {
        const re = new RegExp(escapeRegex(search), 'i');
        postMatchAnd.push({ $or: [{ firstName: re }, { lastName: re }, { email: re }, { 'sellerCentral.brand': re }] });
    }
    // Cancelled vs Refunded: mutually exclusive, so the two cards always sum to every cancellation.
    // Mirrors resolveAccountStatus's precedence (a refund outranks a plain cancellation).
    if (statusFilter === 'cancelled') postMatchAnd.push({ $nor: [refundedMatchClause()] });
    else if (statusFilter === 'refunded') postMatchAnd.push(refundedMatchClause());
    if (spApiFilter === 'connected') postMatchAnd.push({ $expr: connectionExpr('spiRefreshToken') });
    else if (spApiFilter === 'not-connected') postMatchAnd.push({ $expr: { $not: connectionExpr('spiRefreshToken') } });
    if (adsFilter === 'connected') postMatchAnd.push({ $expr: connectionExpr('adsRefreshToken') });
    else if (adsFilter === 'not-connected') postMatchAnd.push({ $expr: { $not: connectionExpr('adsRefreshToken') } });

    if (postMatchAnd.length > 0) {
        pipeline.push({ $match: { $and: postMatchAnd } });
    }

    return pipeline;
};

/**
 * Resolves live card-connected status for every paid-capable (Pro/Agency) user, keyed by userId. "Paid" and
 * "Trial" both require a card on file to truly qualify (see getSubscriptionStatus's 3-condition
 * model on the frontend) - a live Stripe/Razorpay-derived fact Mongo can't query directly.
 * Computed once per request and shared between the stat card counts (getAccountsStats) and the
 * actual Paid/Trial filtered rows (getAllAccounts), so the same customer's card is never checked
 * twice - and so the card's number can never disagree with what clicking it actually returns.
 */
const getProCardConnectedMap = async () => {
    const proUsers = await UserModel.aggregate([
        { $match: { packageType: { $in: PAID_CAPABLE_PLANS } } },
        { $project: { isInTrialPeriod: 1 } },
        {
            $lookup: {
                from: 'subscriptions',
                let: { uid: '$_id' },
                pipeline: [
                    { $match: { $expr: { $eq: ['$userId', '$$uid'] } } },
                    { $project: { paymentGateway: 1, stripeCustomerId: 1, paymentStatus: 1 } }
                ],
                as: 'subscriptionData'
            }
        },
        { $addFields: { subscriptionInfo: { $arrayElemAt: ['$subscriptionData', 0] } } },
        { $project: { subscriptionData: 0 } }
    ]);

    await attachCardConnectedStatus(proUsers);

    const map = new Map();
    proUsers.forEach(user => {
        map.set(String(user._id), { cardConnected: user.cardConnected === true, isInTrialPeriod: user.isInTrialPeriod === true });
    });
    return map;
};

/**
 * Computes global account stats (unaffected by any list filters/pagination) via
 * a single cheap $group aggregation instead of looping over loaded documents.
 * @param {Promise<Map>} proCardMapPromise - shared result of getProCardConnectedMap()
 */
const getAccountsStats = async (proCardMapPromise) => {
    const now = new Date();
    // Kept in sync with buildAccountsPipeline's trialExpiredClause/trialActiveClause above
    const isTrialExpiredExpr = {
        $and: [{ $eq: ['$isInTrialPeriod', true] }, { $ne: ['$trialEndsDate', null] }, { $lt: ['$trialEndsDate', now] }]
    };

    // Refunded users, counted without joining subscriptions onto every user: refunds are rare, so
    // the id set is small. Same signal as resolveAccountStatus, and gated on a cancellation so the
    // Refunded card matches the row label (a refund on a still-active subscription stays "Paid").
    const countRefundedUsers = async () => {
        const refundedUserIds = await Subscription.find(subscriptionRefundQuery()).distinct('userId');
        if (!refundedUserIds.length) return 0;
        return UserModel.countDocuments({ _id: { $in: refundedUserIds }, subscriptionStatus: 'cancelled' });
    };

    const [result, proCardMap, refundedUsers] = await Promise.all([
        UserModel.aggregate([
            // ESF staff are not customers and are not listed, so they are left out of every count.
            { $match: { accessType: { $ne: 'esfUser' } } },
            {
                $group: {
                    _id: null,
                    // Total: the accounts the default list shows ("Showing all N users") and the country chart
                    // counts, so the page has one total. Agencies have their own chip; their clients sit under them.
                    total: {
                        $sum: {
                            $cond: [{ $and: [{ $ne: ['$packageType', 'AGENCY'] }, { $ne: ['$isAgencyClient', true] }] }, 1, 0]
                        }
                    },
                    allAccounts: { $sum: 1 },
                    verified: { $sum: { $cond: ['$isVerified', 1, 0] } },
                    unverified: { $sum: { $cond: ['$isVerified', 0, 1] } },
                    inactiveSubscriptions: { $sum: { $cond: [{ $eq: ['$subscriptionStatus', 'inactive'] }, 1, 0] } },
                    cancelledSubscriptions: { $sum: { $cond: [{ $eq: ['$subscriptionStatus', 'cancelled'] }, 1, 0] } },
                    // Expired: paid plan lapsed (past_due) OR a trial ended without converting - not a cancellation either way
                    expiredUsers: {
                        $sum: { $cond: [{ $or: [{ $eq: ['$subscriptionStatus', 'past_due'] }, isTrialExpiredExpr] }, 1, 0] }
                    },
                    LITE: { $sum: { $cond: [{ $eq: ['$packageType', 'LITE'] }, 1, 0] } },
                    PRO: { $sum: { $cond: [{ $eq: ['$packageType', 'PRO'] }, 1, 0] } },
                    AGENCY: { $sum: { $cond: [{ $eq: ['$packageType', 'AGENCY'] }, 1, 0] } },
                    accessUser: { $sum: { $cond: [{ $eq: ['$accessType', 'user'] }, 1, 0] } },
                    accessSuperAdmin: { $sum: { $cond: [{ $eq: ['$accessType', 'superAdmin'] }, 1, 0] } }
                }
            }
        ]),
        proCardMapPromise,
        countRefundedUsers()
    ]);
    const stats = result[0];

    // Paid/Trial: derived from the live-checked map, not a plain Mongo count - a Pro user only
    // counts once they actually have a card on file (see getProCardConnectedMap above)
    let activeSubscriptions = 0;
    let trialUsers = 0;
    for (const { cardConnected, isInTrialPeriod } of proCardMap.values()) {
        if (!cardConnected) continue;
        if (isInTrialPeriod) trialUsers++;
        else activeSubscriptions++;
    }

    return {
        total: stats?.total || 0,
        allAccounts: stats?.allAccounts || 0,
        verified: stats?.verified || 0,
        unverified: stats?.unverified || 0,
        activeSubscriptions,
        inactiveSubscriptions: stats?.inactiveSubscriptions || 0,
        // Cancelled excludes the refunded ones so the two cards stay mutually exclusive and still
        // sum to every cancellation - matching resolveAccountStatus, where a refund outranks a cancellation.
        cancelledSubscriptions: Math.max(0, (stats?.cancelledSubscriptions || 0) - refundedUsers),
        refundedUsers,
        expiredUsers: stats?.expiredUsers || 0,
        trialUsers,
        packageStats: {
            LITE: stats?.LITE || 0,
            PRO: stats?.PRO || 0,
            AGENCY: stats?.AGENCY || 0
        },
        accessTypeStats: {
            user: stats?.accessUser || 0,
            superAdmin: stats?.accessSuperAdmin || 0
        }
    };
};

/**
 * Get All Accounts Controller
 * Returns user accounts for the manage accounts page.
 * `page`/`limit`/filters are all optional query params - when `page` is omitted
 * (e.g. the AdminUserLogs page calling this same endpoint), the full unpaginated,
 * unfiltered list is returned exactly as before for backward compatibility.
 * Protected route - requires superAdmin access
 */
const getAllAccounts = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId; // Should be set by auth middleware

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        const { page, limit, search, brand, packageType, statusFilter, startDate, endDate, spApiFilter, adsFilter } = req.query;
        const isPaginated = page !== undefined || limit !== undefined;
        // The 'AGENCY' packageType filter is excluded on purpose: it's the main way to browse agency
        // owners, so it must keep nesting enabled (agency clients never have packageType 'AGENCY'
        // themselves, so this filter can't reveal them anyway). Mirrors the frontend's hasActiveFilters.
        const hasActiveFilters = Boolean(
            search || brand || (packageType && packageType !== 'all' && packageType !== 'AGENCY') || (statusFilter && statusFilter !== 'all') ||
            startDate || endDate || (spApiFilter && spApiFilter !== 'all') || (adsFilter && adsFilter !== 'all')
        );

        // Agency clients are shown nested under their agency's expandable row (see getAgencyClients)
        // instead of as their own top-level rows - but only while browsing with no search/filter active.
        // The moment any filter is on, behave like a normal flat table so search/filter can find clients too.
        // This exclusion also never applies to the legacy unpaginated callers (e.g. AdminUserLogs).
        const pipeline = buildAccountsPipeline({
            packageType, statusFilter, startDate, endDate, brand, search, spApiFilter, adsFilter,
            hideAgencyClients: isPaginated && !hasActiveFilters,
            // The default (Total) list shows sellers only; agency rows appear once the
            // Agency filter is chosen. Search and the other filters still find them.
            hideAgencyOwners: isPaginated && !hasActiveFilters && packageType !== 'AGENCY',
            hideEsfStaff: isPaginated,
        });

        const pageNum = isPaginated ? Math.max(1, parseInt(page) || 1) : null;
        const limitNum = isPaginated ? Math.min(100, Math.max(1, parseInt(limit) || 10)) : null;

        // "Paid" and "Trial" both require the row to actually have a card on file to qualify (see the
        // frontend's 3-condition Status model) - that's a live Stripe/Razorpay-derived signal, not
        // something Mongo can filter on directly. So for those two, fetch every already-matched
        // candidate, resolve card status for each, keep only the ones that truly qualify, and
        // paginate in-memory - otherwise the card's count/filtered rows can disagree with what the
        // Status column actually displays (e.g. a Pro/not-trialing row with no card would match the
        // DB-level query but should NOT count as "Paid"). Every other filter keeps the cheap
        // DB-level $facet skip/limit pagination, since it doesn't depend on live card status.
        const needsCardConnectedFilter = isPaginated && (statusFilter === 'paid' || statusFilter === 'trial');

        // Shared, computed once per request: live card-connected status for every Pro user, reused
        // by both the Paid/Trial stat card counts (getAccountsStats) and the filtered rows below,
        // so the same customer's card is never checked twice and the two can never disagree.
        const proCardMapPromise = getProCardConnectedMap();

        const fetchPage = async () => {
            if (needsCardConnectedFilter) {
                const [candidates, proCardMap] = await Promise.all([
                    UserModel.aggregate(pipeline),
                    proCardMapPromise
                ]);
                const candidatesWithFields = candidates.map(mapAccountFields).map(account => {
                    account.cardConnected = proCardMap.get(String(account._id))?.cardConnected ?? false;
                    return account;
                });
                const qualifying = candidatesWithFields.filter(account => account.cardConnected === true);

                const skip = (pageNum - 1) * limitNum;
                return {
                    accounts: qualifying.slice(skip, skip + limitNum),
                    pagination: {
                        currentPage: pageNum,
                        limit: limitNum,
                        totalCount: qualifying.length,
                        totalPages: Math.max(1, Math.ceil(qualifying.length / limitNum))
                    },
                    alreadyProcessed: true
                };
            }

            if (isPaginated) {
                const skip = (pageNum - 1) * limitNum;
                const facetPipeline = [
                    ...pipeline,
                    { $facet: { data: [{ $skip: skip }, { $limit: limitNum }], totalCount: [{ $count: 'count' }] } }
                ];
                const [result] = await UserModel.aggregate(facetPipeline);
                const totalCount = result?.totalCount?.[0]?.count || 0;
                return {
                    accounts: result?.data || [],
                    pagination: {
                        currentPage: pageNum,
                        limit: limitNum,
                        totalCount,
                        totalPages: Math.max(1, Math.ceil(totalCount / limitNum))
                    },
                    alreadyProcessed: false
                };
            }

            return { accounts: await UserModel.aggregate(pipeline), pagination: null, alreadyProcessed: false };
        };

        // PERFORMANCE OPTIMIZATION: fetch the accounts page and the global stats in parallel
        const [{ accounts, pagination, alreadyProcessed }, stats] = await Promise.all([
            fetchPage(),
            getAccountsStats(proCardMapPromise)
        ]);

        // Transform the data to include additional computed fields (already done above for the
        // card-connected-filtered path, to avoid re-running the live card check a second time here)
        const accountsWithStats = alreadyProcessed ? accounts : accounts.map(mapAccountFields);

        if (!alreadyProcessed) {
            // Card-connected: bounded live Stripe/Razorpay lookup, only for the current page's rows
            // (never for the unpaginated legacy path, to avoid firing a check call per user)
            if (isPaginated) {
                await attachCardConnectedStatus(accountsWithStats);
            } else {
                accountsWithStats.forEach(account => { account.cardConnected = false; });
            }
        }

        // Single authoritative Status per row (see utils/accountStatus.js), so the label, the stat
        // card count and the card's filtered rows can't disagree. Only set where cardConnected is a
        // real answer - the unpaginated path forces it to false, and labelling every paying customer
        // "Signed Up" there would be worse than sending nothing (the client falls back on its own).
        if (isPaginated || alreadyProcessed) {
            accountsWithStats.forEach(account => { account.accountStatus = resolveAccountStatus(account); });
            await attachMemberCounts(accountsWithStats);
        }

        const responseData = {
            accounts: accountsWithStats,
            stats,
            totalCount: isPaginated ? pagination.totalCount : accountsWithStats.length,
            ...(isPaginated ? { pagination } : {})
        };

        logger.info(`SuperAdmin ${adminId} retrieved ${accountsWithStats.length} accounts${isPaginated ? ` (page ${pageNum})` : ''}`);

        res.status(200).json(new ApiResponse(200, responseData, "Accounts retrieved successfully"));

    } catch (error) {
        logger.error(new ApiError(500, `Error retrieving accounts: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to retrieve accounts"));
    }
});

/**
 * Get Agency Clients Controller
 * Returns the client users under a given agency owner, for the manage-accounts
 * page's expandable agency rows. Matches on either agencyId or the legacy adminId
 * reference, same as AgencyAdminService.getAdminProfile.
 * Protected route - requires superAdmin access
 */
/** Returns true when the caller is a super admin; otherwise it has already responded. */
const requireSuperAdmin = async (req, res) => {
    if (!req.SuperAdminId) {
        res.status(401).json(new ApiResponse(401, "", "Admin token required"));
        return false;
    }
    const admin = await UserModel.findById(req.SuperAdminId).select('accessType').lean();
    if (!admin || admin.accessType !== 'superAdmin') {
        res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
        return false;
    }
    return true;
};

/**
 * How many members ("Add member") each account has, so the row can offer to
 * expand them. One grouped query for the whole list, mutating in place.
 */
const attachMemberCounts = async (accounts) => {
    if (!accounts.length) return;
    const counts = await AccountMember.aggregate([
        { $match: { owner: { $in: accounts.map((account) => account._id) } } },
        { $group: { _id: '$owner', count: { $sum: 1 } } },
    ]);
    const byOwner = new Map(counts.map((c) => [String(c._id), c.count]));
    accounts.forEach((account) => { account.memberCount = byOwner.get(String(account._id)) || 0; });
};

/**
 * An agency's client rows: same row shape, card status and Status label as the
 * top-level rows, plus how many members each has.
 */
const listClientRows = async (match) => {
    const CLIENTS_CAP = 500; // defensive cap - no group is expected to have more clients than this today
    const clients = await UserModel.aggregate([
        { $match: match },
        {
            $project: {
                firstName: 1,
                lastName: 1,
                email: 1,
                phone: 1,
                whatsapp: 1,
                accessType: 1,
                packageType: 1,
                isAgencyClient: 1,
                agencyName: 1,
                subscriptionStatus: 1,
                isInTrialPeriod: 1,
                trialEndsDate: 1,
                isVerified: 1,
                profilePic: 1,
                createdAt: 1,
                updatedAt: 1,
                adminId: 1,
                sellerCentral: 1
            }
        },
        { $sort: { createdAt: -1 } },
        { $limit: CLIENTS_CAP },
        ...buildAccountLookupStages()
    ]);

    const rows = clients.map(mapAccountFields);
    await attachCardConnectedStatus(rows);
    // Same authoritative Status as the top-level rows - this list is bounded, so cardConnected is real.
    rows.forEach(client => { client.accountStatus = resolveAccountStatus(client); });
    await attachMemberCounts(rows);
    return rows;
};

const getAgencyClients = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    const { agencyId } = req.params;
    if (!agencyId || !mongoose.Types.ObjectId.isValid(agencyId)) {
        return res.status(400).json(new ApiResponse(400, "", "Valid agencyId is required"));
    }

    try {
        const agencyObjectId = new mongoose.Types.ObjectId(agencyId);
        const clients = await listClientRows({ $or: [{ agencyId: agencyObjectId }, { adminId: agencyObjectId }] });

        logger.info(`SuperAdmin ${adminId} retrieved ${clients.length} clients for agency ${agencyId}`);

        res.status(200).json(new ApiResponse(200, { clients }, "Agency clients retrieved successfully"));

    } catch (error) {
        logger.error(new ApiError(500, `Error retrieving agency clients: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to retrieve agency clients"));
    }
});

/**
 * GET /app/auth/admin/accounts/:userId/members
 * People the account owner added with "Add member". Members are not user
 * accounts, so there is nothing to show beyond who they are.
 */
const getAccountMembers = asyncHandler(async (req, res) => {
    if (!(await requireSuperAdmin(req, res))) return;

    const { userId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(userId)) {
        return res.status(400).json(new ApiResponse(400, "", "Valid userId is required"));
    }

    const members = await AccountMember.find({ owner: userId })
        .select('email name status createdAt lastLoginAt')
        .sort({ createdAt: -1 })
        .lean();

    return res.status(200).json(new ApiResponse(200, { members }, "Members retrieved successfully"));
});

/**
 * Get Country Stats Controller
 * Returns user counts grouped by country, for the manage-accounts "users by country" pie chart.
 * Combines three sources, in priority order (confirmed against live data before choosing this):
 *   1. Stripe card-issuer country (live paymentMethods lookup) - the card's BIN/network country,
 *      populated automatically regardless of billing address (billing address itself covers only
 *      ~1% of customers; card-issuer country covers ~67% of Stripe customers with a card on file).
 *   2. Razorpay - the gateway only serves Indian merchants/customers, so any Razorpay subscriber
 *      is safely counted as India with no live lookup needed (paymentGateway is written
 *      inconsistently as both 'razorpay' and 'RAZORPAY' across the codebase, hence the regex).
 *   3. sellerAccount.country (the Amazon marketplace connected via Seller Central) - a plain,
 *      already-stored DB field, used as a fallback for anyone not resolved by 1 or 2.
 * Anyone left with no country from any source is folded into "uncategorized".
 * Protected route - requires superAdmin access
 */
const getCountryStats = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        const [allUsers, paymentSubs] = await Promise.all([
            UserModel.aggregate([
                // The same accounts as the Total chip and the default list, so the page shows one total.
                { $match: LISTED_ACCOUNTS_MATCH },
                {
                    $lookup: {
                        from: 'sellers',
                        let: { sellerCentralId: '$sellerCentral' },
                        pipeline: [
                            { $match: { $expr: { $eq: ['$_id', '$$sellerCentralId'] } } },
                            { $project: { 'sellerAccount.country': 1 } }
                        ],
                        as: 'sellerCentralData'
                    }
                },
                {
                    $project: {
                        sellerCountry: {
                            $arrayElemAt: [
                                { $arrayElemAt: ['$sellerCentralData.sellerAccount.country', 0] },
                                0
                            ]
                        }
                    }
                }
            ]),
            Subscription.find({
                $or: [
                    { paymentGateway: 'stripe', stripeCustomerId: { $ne: null } },
                    { paymentGateway: { $regex: /^razorpay$/i } }
                ]
            }).select('userId paymentGateway stripeCustomerId createdAt').sort({ createdAt: -1, _id: -1 }).lean()
        ]);

        // Card-issuer country per Stripe customer, a few calls at a time. A failed call reuses the last answer,
        // so one Stripe hiccup does not move an account to another country between loads.
        const customerIds = [...new Set(paymentSubs
            .filter((sub) => sub.paymentGateway?.toLowerCase() === 'stripe' && sub.stripeCustomerId)
            .map((sub) => sub.stripeCustomerId))];
        const cardCountryByCustomer = new Map();
        await mapLimit(customerIds, 10, async (customerId) => {
            try {
                const cardStatus = await StripeService.getCardConnectionStatus(customerId);
                cardCountryCache.set(customerId, cardStatus.country || null);
            } catch (error) {
                logger.error(`Failed to fetch card country for stripeCustomerId ${customerId}: ${error.message}`);
            }
            cardCountryByCustomer.set(customerId, cardCountryCache.get(customerId) || null);
        });

        // Each account's payment records, newest first (the query is sorted), so the pick is the same every load.
        const subsByUserId = new Map();
        paymentSubs.forEach((sub) => {
            const key = String(sub.userId);
            if (!subsByUserId.has(key)) subsByUserId.set(key, []);
            subsByUserId.get(key).push(sub);
        });

        const countryCounts = {};
        let uncategorized = 0;
        allUsers.forEach((user) => {
            const country = pickCountry(
                subsByUserId.get(String(user._id)) || [],
                (sub) => cardCountryByCustomer.get(sub.stripeCustomerId),
                user.sellerCountry,
            );
            if (country) {
                countryCounts[country] = (countryCounts[country] || 0) + 1;
            } else {
                uncategorized++;
            }
        });

        const countries = Object.entries(countryCounts)
            .map(([country, count]) => ({ country, count }))
            .sort((a, b) => b.count - a.count);

        logger.info(`SuperAdmin ${adminId} retrieved country stats: ${countries.length} countries, ${uncategorized} uncategorized`);

        res.status(200).json(new ApiResponse(200, { countries, uncategorized }, "Country stats retrieved successfully"));

    } catch (error) {
        logger.error(new ApiError(500, `Error retrieving country stats: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to retrieve country stats"));
    }
});

/**
 * Login Selected User Controller
 * Allows admin to login as a selected user by user ID
 * Creates IBEX tokens and sets them in cookies
 * Protected route - requires superAdmin access
 */
const loginSelectedUser = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId; // Should be set by auth middleware
    const { userId } = req.body;

    // Validate required fields
    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    if (!userId) {
        logger.error(new ApiError(400, "User ID is required"));
        return res.status(400).json(new ApiResponse(400, "", "User ID is required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        // Fetch user details with seller central populated
        const user = await UserModel.findById(userId)
            .populate('sellerCentral')
            .select('-password'); // Exclude password field

        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        // Accounts with no seller data of their own. ESF staff work inside the ESF
        // portal; an agency owner's data lives in their clients, who can be opened
        // individually from the expanded agency row.
        if (user.accessType === 'esfUser') {
            return res.status(403).json(new ApiResponse(403, "", "eStore Factory staff accounts have no seller data to open"));
        }
        if (user.accessType === 'enterpriseAdmin' || user.packageType === 'AGENCY') {
            return res.status(403).json(new ApiResponse(403, "", "An agency has no seller data of its own. Open one of its clients instead."));
        }

        // Create IBEX tokens
        const accessToken = await createAccessToken(user._id);
        const refreshToken = await createRefreshToken(user._id);

        const sellerCentral = user.sellerCentral;
        let locationToken = '';
        if(!sellerCentral){
            locationToken = await createLocationToken('US', 'us-east-1');
        }else{
            const sellerAccount = sellerCentral.sellerAccount[0];
            locationToken = await createLocationToken(sellerAccount.country, sellerAccount.region);
        }
        
        // Create location token (assuming default values, you can modify based on user's location)

        // Validate token creation
        if (!accessToken || !refreshToken || !locationToken) {
            logger.error(new ApiError(500, "Failed to create user tokens"));
            return res.status(500).json(new ApiResponse(500, "", "Failed to create user tokens"));
        }

        // Prepare response data
        const responseData = {
            userId: user._id,
            firstName: user.firstName,
            lastName: user.lastName,
            email: user.email,
            accessType: user.accessType,
            packageType: user.packageType,
            subscriptionStatus: user.subscriptionStatus,
            isInTrialPeriod: user.isInTrialPeriod,
            isVerified: user.isVerified,
            sellerCentral: user.sellerCentral,
            profilePic: user.profilePic,
            phone: user.phone,
            whatsapp: user.whatsapp
        };

        // Set secure cookie options
        const cookieOptions = getHttpsCookieOptions();

        logger.info(`SuperAdmin ${adminId} logged in as user ${user._id} (${user.email})`);

        // Set IBEX tokens in cookies and return response
        res.status(200)
            .cookie("IBEXAccessToken", accessToken, cookieOptions)
            .cookie("IBEXRefreshToken", refreshToken, cookieOptions)
            .cookie("IBEXLocationToken", locationToken, cookieOptions)
            .json(new ApiResponse(200, responseData, "Successfully logged in as selected user"));

    } catch (error) {
        logger.error(new ApiError(500, `Error logging in as user: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to login as selected user"));
    }
});

/**
 * Delete User Controller
 * Deletes a user and all associated seller documents from the database
 * Protected route - requires superAdmin access
 */
const deleteUser = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId; // Should be set by auth middleware
    const { userId } = req.params;

    // Validate required fields
    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    if (!userId) {
        logger.error(new ApiError(400, "User ID is required"));
        return res.status(400).json(new ApiResponse(400, "", "User ID is required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        // Prevent admin from deleting themselves
        if (adminId.toString() === userId.toString()) {
            logger.error(new ApiError(400, "Cannot delete your own account"));
            return res.status(400).json(new ApiResponse(400, "", "Cannot delete your own account"));
        }

        // An admin's manual delete removes everything: operational data, billing
        // history, and the account itself. The automated six-month inactivity cleanup
        // is the softer path — it keeps the User document and the billing history.
        // See deleteUserService.js and fullUserDataPurgeService.js.
        //
        // The purge job is queued BEFORE anything is removed. Once the User document
        // is gone there is nothing left to look the account up by, so if the queue is
        // unreachable we fail the request rather than strand the user's rows across
        // ~80 collections with no way to find them again.
        try {
            await enqueueFullUserDataPurge(userId, { includeBillingHistory: true });
        } catch (enqueueErr) {
            logger.error(`[deleteUser] Failed to enqueue full user data purge for ${userId}:`, enqueueErr);
            return res.status(503).json(new ApiResponse(503, "", "Could not start the data purge, so nothing was deleted. Please try again."));
        }

        const result = await deleteUserById(userId, { hardDelete: true });

        logger.info(`SuperAdmin ${adminId} hard-deleted user ${userId}`);

        return res.status(200).json(new ApiResponse(200, result.data, "User account removed. Remaining data, including billing history, is being removed in the background."));

    } catch (error) {
        // Handle ApiError instances
        if (error instanceof ApiError) {
            logger.error(error);
            return res.status(error.statusCode || 500).json(new ApiResponse(error.statusCode || 500, "", error.message));
        }

        // Handle other errors
        logger.error(new ApiError(500, `Error deleting user: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to delete user"));
    }
});

/**
 * Get Payment Logs for a specific user
 * Returns payment history including successes, failures, webhooks for superAdmin viewing
 * Protected route - requires superAdmin access
 */
const getPaymentLogs = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId; // Should be set by auth middleware
    const { userId } = req.params;
    const { 
        page = 1, 
        limit = 50, 
        eventType, 
        status, 
        startDate, 
        endDate 
    } = req.query;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    if (!userId) {
        logger.error(new ApiError(400, "User ID is required"));
        return res.status(400).json(new ApiResponse(400, "", "User ID is required"));
    }

    try {
        // Verify user exists
        const user = await UserModel.findById(userId).select('firstName lastName email packageType subscriptionStatus');
        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        const skip = (parseInt(page) - 1) * parseInt(limit);
        
        // Get payment logs with filters
        const logs = await PaymentLogs.getLogsByUser(userId, {
            limit: parseInt(limit),
            skip,
            eventType,
            status,
            startDate,
            endDate
        });

        // Get total count for pagination
        const totalCount = await PaymentLogs.countByUser(userId, {
            eventType,
            status,
            startDate,
            endDate
        });

        // Get payment statistics for the user
        const stats = await PaymentLogs.getUserPaymentStats(userId);

        const responseData = {
            user: {
                _id: user._id,
                firstName: user.firstName,
                lastName: user.lastName,
                email: user.email,
                packageType: user.packageType,
                subscriptionStatus: user.subscriptionStatus
            },
            logs,
            pagination: {
                currentPage: parseInt(page),
                totalPages: Math.ceil(totalCount / parseInt(limit)),
                totalCount,
                limit: parseInt(limit)
            },
            stats
        };

        logger.info(`SuperAdmin ${adminId} viewed payment logs for user ${userId}`);

        return res.status(200).json(new ApiResponse(200, responseData, "Payment logs retrieved successfully"));

    } catch (error) {
        logger.error(new ApiError(500, `Error fetching payment logs: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to fetch payment logs"));
    }
});

/**
 * Get All Payment Logs (for all users)
 * Returns payment history for all users with filtering and pagination
 * Protected route - requires superAdmin access
 */
const getAllPaymentLogs = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId; // Should be set by auth middleware
    const { 
        page = 1, 
        limit = 100, 
        userId,
        eventType, 
        status, 
        paymentGateway,
        startDate, 
        endDate 
    } = req.query;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        const skip = (parseInt(page) - 1) * parseInt(limit);
        const limitNum = parseInt(limit);

        // Build same query for count
        const countQuery = {};
        if (userId) countQuery.userId = userId;
        if (eventType) countQuery.eventType = eventType.toUpperCase();
        if (status) countQuery.status = status.toUpperCase();
        if (paymentGateway) countQuery.paymentGateway = paymentGateway.toUpperCase();
        if (startDate || endDate) {
            countQuery.createdAt = {};
            if (startDate) countQuery.createdAt.$gte = new Date(startDate);
            if (endDate) countQuery.createdAt.$lte = new Date(endDate);
        }

        const [logs, totalCount, failedPaymentsSummary] = await Promise.all([
            PaymentLogs.getAllLogs({
                limit: limitNum,
                skip,
                userId,
                eventType,
                status,
                paymentGateway,
                startDate,
                endDate
            }),
            PaymentLogs.countDocuments(countQuery),
            PaymentLogs.getFailedPaymentsSummary(30)
        ]);

        const responseData = {
            logs,
            pagination: {
                currentPage: parseInt(page),
                limit: limitNum,
                totalCount,
                totalPages: Math.ceil(totalCount / limitNum),
                hasMore: logs.length === limitNum
            },
            failedPaymentsSummary
        };

        logger.info(`SuperAdmin ${adminId} viewed all payment logs`);

        return res.status(200).json(new ApiResponse(200, responseData, "Payment logs retrieved successfully"));

    } catch (error) {
        logger.error(new ApiError(500, `Error fetching payment logs: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Failed to fetch payment logs"));
    }
});

/**
 * Cancel User Subscription (Admin action)
 * Allows superAdmin to cancel any user's subscription (Stripe or Razorpay)
 * Works for both active subscriptions and trial subscriptions
 * Protected route - requires superAdmin access
 */
const cancelUserSubscription = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId; // Should be set by auth middleware
    const { userId } = req.params;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    if (!userId) {
        logger.error(new ApiError(400, "User ID is required"));
        return res.status(400).json(new ApiResponse(400, "", "User ID is required"));
    }

    // Verify admin exists and has superAdmin access
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    if (admin.accessType !== 'superAdmin') {
        logger.error(new ApiError(403, "SuperAdmin access required"));
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        // Get user info
        const user = await UserModel.findById(userId).select('firstName lastName email packageType subscriptionStatus isInTrialPeriod');
        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        // Find the user's subscription
        const subscription = await Subscription.findOne({ 
            userId,
            status: { $in: ['active', 'trialing', 'authenticated'] }
        });

        if (!subscription) {
            // Check if user is on LITE plan (no active subscription to cancel)
            if (user.packageType === 'LITE') {
                return res.status(400).json(new ApiResponse(400, "", "User is on LITE plan with no active subscription to cancel"));
            }
            
            // User might have subscription data but no active subscription - update status manually
            await UserModel.findByIdAndUpdate(userId, {
                packageType: 'LITE',
                subscriptionStatus: 'cancelled',
                isInTrialPeriod: false,
                trialEndsDate: null,
                reviewRequestAuthStatus: false,
            });

            logger.info(`SuperAdmin ${adminId} cancelled subscription for user ${userId} (no active subscription found, status updated)`);

            return res.status(200).json(new ApiResponse(200, {
                userId,
                previousPackageType: user.packageType,
                newPackageType: 'LITE',
                message: 'User status updated to cancelled (no active subscription found)'
            }, "User subscription status updated"));
        }

        const paymentGateway = subscription.paymentGateway;
        const previousPackageType = subscription.planType || user.packageType;
        const wasTrialing = subscription.status === 'trialing' || subscription.hasTrial || user.isInTrialPeriod;

        let result;

        // Cancel subscription based on payment gateway
        if (paymentGateway === 'razorpay') {
            // Check if Razorpay is configured
            if (!RazorpayService.isConfigured()) {
                // Manually update subscription in database if Razorpay is not configured
                await Subscription.findOneAndUpdate(
                    { userId },
                    {
                        status: 'cancelled',
                        cancelAtPeriodEnd: false,
                        hasTrial: false,
                        trialEndsAt: null
                    }
                );

                await UserModel.findByIdAndUpdate(userId, {
                    packageType: 'LITE',
                    subscriptionStatus: 'cancelled',
                    isInTrialPeriod: false,
                    trialEndsDate: null
                });

                result = {
                    success: true,
                    message: 'Subscription cancelled in database (Razorpay not configured)',
                    wasTrialing
                };
            } else {
                // Cancel via Razorpay service
                result = await RazorpayService.cancelSubscription(userId);
            }
        } else if (paymentGateway === 'stripe') {
            // Cancel via Stripe service (immediate cancellation for admin action)
            result = await StripeService.cancelSubscription(userId, false);
        } else {
            // Unknown payment gateway - update database manually
            await Subscription.findOneAndUpdate(
                { userId },
                {
                    status: 'cancelled',
                    cancelAtPeriodEnd: false,
                    hasTrial: false,
                    trialEndsAt: null
                }
            );

            await UserModel.findByIdAndUpdate(userId, {
                packageType: 'LITE',
                subscriptionStatus: 'cancelled',
                isInTrialPeriod: false,
                trialEndsDate: null
            });

            result = {
                success: true,
                message: 'Subscription cancelled in database',
                wasTrialing
            };
        }

        // Log the admin action
        await PaymentLogs.logEvent({
            userId,
            eventType: 'ADMIN_SUBSCRIPTION_CANCELLED',
            paymentGateway: paymentGateway?.toUpperCase() || 'UNKNOWN',
            status: 'SUCCESS',
            subscriptionId: subscription.stripeSubscriptionId || subscription.razorpaySubscriptionId,
            planType: 'LITE',
            previousPlanType: previousPackageType,
            previousStatus: subscription.status,
            newStatus: 'cancelled',
            message: `SuperAdmin cancelled subscription${wasTrialing ? ' (was in trial)' : ''}`,
            source: 'ADMIN',
            metadata: {
                adminId: adminId.toString(),
                adminEmail: admin.email,
                wasTrialing
            }
        });

        logger.info(`SuperAdmin ${adminId} cancelled subscription for user ${userId} (gateway: ${paymentGateway}, wasTrialing: ${wasTrialing})`);

        return res.status(200).json(new ApiResponse(200, {
            userId,
            userEmail: user.email,
            userName: `${user.firstName} ${user.lastName}`,
            previousPackageType,
            newPackageType: 'LITE',
            paymentGateway,
            wasTrialing,
            ...result
        }, wasTrialing ? "Trial subscription cancelled successfully" : "Subscription cancelled successfully"));

    } catch (error) {
        // Log the failure
        await PaymentLogs.logEvent({
            userId,
            eventType: 'ADMIN_SUBSCRIPTION_CANCELLED',
            paymentGateway: 'UNKNOWN',
            status: 'FAILED',
            errorMessage: error.message,
            message: 'SuperAdmin failed to cancel subscription',
            source: 'ADMIN',
            metadata: {
                adminId: adminId.toString()
            }
        });

        logger.error(new ApiError(500, `Error cancelling subscription: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", error.message || "Failed to cancel subscription"));
    }
});

/**
 * Refund the last payment for a user's Stripe subscription
 */
const refundUserPayment = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId;
    const { userId } = req.params;

    if (!adminId) {
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }
    if (!userId) {
        return res.status(400).json(new ApiResponse(400, "", "User ID is required"));
    }

    const admin = await UserModel.findById(adminId);
    if (!admin || admin.accessType !== 'superAdmin') {
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        const user = await UserModel.findById(userId).select('firstName lastName email');
        if (!user) {
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        const result = await StripeService.refundLastPayment(userId);

        await PaymentLogs.logEvent({
            userId,
            eventType: 'ADMIN_REFUND_ISSUED',
            paymentGateway: 'STRIPE',
            status: 'SUCCESS',
            paymentId: result.refundId,
            amount: result.amount / 100,
            currency: result.currency?.toUpperCase() || 'USD',
            message: `SuperAdmin refunded payment: ${result.currency?.toUpperCase()} ${result.amount / 100}`,
            source: 'ADMIN',
            metadata: {
                adminId: adminId.toString(),
                adminEmail: admin.email,
                invoiceId: result.invoiceId,
                invoiceNumber: result.invoiceNumber,
            }
        });

        logger.info(`SuperAdmin ${adminId} refunded payment for user ${userId}: refundId=${result.refundId}`);

        return res.status(200).json(new ApiResponse(200, {
            userId,
            userEmail: user.email,
            userName: `${user.firstName} ${user.lastName}`,
            ...result,
        }, "Payment refunded successfully"));

    } catch (error) {
        await PaymentLogs.logEvent({
            userId,
            eventType: 'ADMIN_REFUND_ISSUED',
            paymentGateway: 'STRIPE',
            status: 'FAILED',
            errorMessage: error.message,
            message: 'SuperAdmin failed to refund payment',
            source: 'ADMIN',
            metadata: { adminId: adminId.toString() }
        });

        logger.error(`Error refunding payment for user ${userId}:`, error);
        return res.status(500).json(new ApiResponse(500, "", error.message || "Failed to refund payment"));
    }
});

/**
 * Update/extend the trial period for a user's Stripe subscription
 */
const updateUserTrialPeriod = asyncHandler(async (req, res) => {
    const adminId = req.SuperAdminId;
    const { userId } = req.params;
    const { trialDays } = req.body;

    if (!adminId) {
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }
    if (!userId) {
        return res.status(400).json(new ApiResponse(400, "", "User ID is required"));
    }

    const days = parseInt(trialDays);
    if (!days || isNaN(days) || days < 1 || days > 365) {
        return res.status(400).json(new ApiResponse(400, "", "Trial period must be between 1 and 365 days"));
    }

    const admin = await UserModel.findById(adminId);
    if (!admin || admin.accessType !== 'superAdmin') {
        return res.status(403).json(new ApiResponse(403, "", "SuperAdmin access required"));
    }

    try {
        const user = await UserModel.findById(userId).select('firstName lastName email packageType subscriptionStatus');
        if (!user) {
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        const result = await StripeService.updateTrialPeriod(userId, days);

        await PaymentLogs.logEvent({
            userId,
            eventType: 'ADMIN_TRIAL_UPDATED',
            paymentGateway: 'STRIPE',
            status: 'SUCCESS',
            subscriptionId: result.subscriptionId,
            message: `SuperAdmin set trial to ${days} days (ends ${result.trialEnd.toISOString()})`,
            source: 'ADMIN',
            metadata: {
                adminId: adminId.toString(),
                adminEmail: admin.email,
                trialDays: days,
                trialEnd: result.trialEnd,
            }
        });

        logger.info(`SuperAdmin ${adminId} updated trial for user ${userId}: ${days} days, ends ${result.trialEnd.toISOString()}`);

        return res.status(200).json(new ApiResponse(200, {
            userId,
            userEmail: user.email,
            userName: `${user.firstName} ${user.lastName}`,
            trialDays: days,
            ...result,
        }, `Trial period set to ${days} days successfully`));

    } catch (error) {
        await PaymentLogs.logEvent({
            userId,
            eventType: 'ADMIN_TRIAL_UPDATED',
            paymentGateway: 'STRIPE',
            status: 'FAILED',
            errorMessage: error.message,
            message: 'SuperAdmin failed to update trial period',
            source: 'ADMIN',
            metadata: { adminId: adminId.toString() }
        });

        logger.error(`Error updating trial for user ${userId}:`, error);
        return res.status(500).json(new ApiResponse(500, "", error.message || "Failed to update trial period"));
    }
});

module.exports = {
    requireSuperAdmin,
    adminLogin,
    adminLogout,
    getAllAccounts,
    getAgencyClients,
    getAccountMembers,
    getCountryStats,
    loginSelectedUser,
    deleteUser,
    getPaymentLogs,
    getAllPaymentLogs,
    cancelUserSubscription,
    exportAllAccountsCsv,
    refundUserPayment,
    updateUserTrialPeriod
};
