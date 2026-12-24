const { createUser, getUserByEmail, verify, getUserById, updateInfo, updatePassword, getFirstAnalysisStatus } = require('../../Services/User/userServices.js');
const { sendEsfSignInLink } = require('../../Services/User/esfLoginLink.js');
const { ApiError } = require('../../utils/ApiError.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const asyncHandler = require('../../utils/AsyncHandler.js');
const { createAccessToken, createRefreshToken, createLocationToken, refreshAccess, revokeRefreshToken } = require('../../utils/Tokens.js');
const { verifyPassword, hashPassword, upgradeHashIfNeeded } = require('../../utils/HashPassword.js');
const logger = require('../../utils/Logger.js');
const { newOtp, issueOtp, resendWaitSeconds, OTP_MESSAGES } = require('../../Services/User/OtpService.js');
const { newSignupNonce, setSignupCookie, clearSignupCookie, isSignupBrowser } = require('../../Services/User/SignupBrowser.js');
const { setPlatformCookie, clearPlatformCookie } = require('../../Services/Platform/PlatformToken.js');
const { clearSessionCookies, endAllSessions, leaveClientSession, sellerKindFor, isPortalAccount, issuePortalSession } = require('../../Services/User/sessionCookies.js');
const { estorefactory } = require('../../config/estorefactory.js');
const { sendEmail } = require('../../Services/Email/SendOtp.js');
const UserModel = require('../../models/user-auth/userModel.js');
const SellerCentralModel = require('../../models/user-auth/sellerCentralModel.js');
const mongoose = require('mongoose');

const { uploadToCloudinary } = require('../../Services/Cloudinary/Cloudinary.js');
const AgencyAdminService = require('../../Services/User/AgencyAdminService.js');
const {
    createManagedClient,
    listManagedClients,
    issueClientSession,
    agencyClientQuery,
} = require('../../Services/User/ManagedClientService.js');
const { sendEmailResetLink } = require('../../Services/Email/SendResetLink.js');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { UserSchedulingService } = require('../../Services/BackgroundJobs/UserSchedulingService.js');
const IPTrackingModel = require('../../models/system/IPTrackingModel.js');
const { OAuth2Client } = require('google-auth-library');
const { getHttpsCookieOptions } = require('../../utils/cookieConfig.js');
const sendVerificationCode = require('../../Services/SMS/sendSMS.js');
const subscriptionVerificationService = require('../../Services/User/SubscriptionVerificationService.js');
const { sendRegisteredEmail } = require('../../Services/Email/SendEmailOnRegistered.js');
const AccountMember = require('../../models/user-auth/AccountMemberModel.js');
const { SIGNUP_MESSAGES, phoneBelongsToAnother, emailBelongsToAnother, describeSaveError } = require('../../Services/User/signupErrors.js');
const { ownsMarketplace, parseMarketplaceHeader } = require('../../utils/marketplaceAccess.js');

// A member of someone else's account signs in by emailed link with this address;
// it cannot also be the login of an account of its own.
const MEMBER_EMAIL_MESSAGE = "This email is a member of another SellerQI account. Use \"Log in as a member\" on the sign-in page instead.";
const isMemberEmail = async (email) =>
    typeof email === 'string' && email.trim() !== '' && Boolean(await AccountMember.exists({ email: email.trim().toLowerCase() }));

// Admin "New User Registered" email, with one retry for transient SMTP/network
// hiccups. Never throws: the auth flow must succeed even if the email fails.
const notifyAdminOfRegistration = async (user, context) => {
    const userId = user._id || user.id;
    try {
        logger.info(`Attempting ${context} registration email for user ${userId}`);
        const send = () => sendRegisteredEmail(userId, user.firstName, user.lastName, user.phone, user.email, userId);

        let sendEmailResult = await send();
        if (!sendEmailResult) {
            logger.warn(`${context} registration email first attempt failed for user ${userId}, retrying once`);
            sendEmailResult = await send();
        }
        if (!sendEmailResult) {
            logger.warn(`Failed to send ${context} registration email for user ${userId} after retry`);
        }
    } catch (emailError) {
        logger.error(`Error sending ${context} registration email (non-critical) for user ${userId}: ${emailError.message}`);
    }
};

// Sign-up, for the React app and the eStore Factory pages. The plan fields are the React sign-up's; without them (the eStore
// Factory pages send none) the account is the free PRO plan. The code is emailed, stored hashed, valid 10 minutes.
const registerUser = asyncHandler(async (req, res) => {
    const { firstname, lastname, phone, email, password, allTermsAndConditionsAgreed, isInTrialPeriod = false, trialEndsDate, intendedPackage, agencyName } = req.body;
    const packageType = req.body.packageType || 'PRO';
    const subscriptionStatus = req.body.subscriptionStatus || 'active';

    if (!firstname || !lastname || !phone || !email || !password) {
        logger.error(new ApiError(400, "Details and credentials are missing"));
        return res.status(400).json(new ApiResponse(400, "", "Details and credentials are missing"));
    }

    // Agency name is required for AGENCY package type
    if (packageType === 'AGENCY' && !agencyName) {
        logger.error(new ApiError(400, "Agency name is required for AGENCY package"));
        return res.status(400).json(new ApiResponse(400, "", "Agency name is required for agency registration"));
    }

    // If user is in trial period, trialEndsDate is required
    if (isInTrialPeriod === true && !trialEndsDate) {
        logger.error(new ApiError(400, "Trial end date is required for trial users"));
        return res.status(400).json(new ApiResponse(400, "", "Trial end date is required for trial users"));
    }

    if (allTermsAndConditionsAgreed !== true) {
        logger.error(new ApiError(400, "Terms and conditions agreement is required"));
        return res.status(400).json(new ApiResponse(400, "", "You must agree to the Terms of Use and Privacy Policy"));
    }

    if (await isMemberEmail(email)) {
        return res.status(409).json(new ApiResponse(409, "", MEMBER_EMAIL_MESSAGE));
    }

    // An earlier sign-up that never entered its code is replaced (new details, new code) instead of blocking the address for good.
    const existing = await getUserByEmail(email);
    if (existing && existing.isVerified !== false) {
        logger.error(new ApiError(409, "User already exists"));
        return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.emailTaken));
    }
    if (existing && existing.email !== email) {
        // The address is a secondary address of another account.
        return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.emailTaken));
    }

    // A phone number belongs to one account (unique index on users.phone). Checked here so the user is told which field
    // to change, instead of the save failing with a duplicate key and the user seeing a server error.
    if (await phoneBelongsToAnother(phone, existing ? existing._id : null)) {
        logger.warn(`Sign-up refused for ${email}: the phone number is already on another account`);
        return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.phoneTaken));
    }

    const { otp, fields: codeFields } = newOtp();
    // This browser made the sign-up: the password below is kept only if the code is entered here (Services/User/SignupBrowser.js).
    const signup = newSignupNonce();
    const otpFields = { ...codeFields, signupNonceHash: signup.hash };

    let data;
    let saveError = null;
    try {
        if (existing) {
            existing.firstName = firstname;
            existing.lastName = lastname;
            existing.phone = phone;
            existing.whatsapp = phone;
            existing.password = await hashPassword(password);
            existing.allTermsAndConditionsAgreed = true;
            Object.assign(existing, otpFields);
            data = await existing.save().catch((error) => { logger.error(`Error in re-registering user: ${error}`); throw error; });
        } else {
            data = await createUser({
                firstname, lastname, phone, whatsapp: phone, email, password, otpFields,
                allTermsAndConditionsAgreed, packageType, isInTrialPeriod, subscriptionStatus, trialEndsDate, agencyName,
            });
        }
    } catch (error) {
        // Logged where it happened; kept here only to tell the user what to change.
        saveError = error;
        data = false;
    }

    if (!data) {
        logger.error(new ApiError(500, "Internal server error in registering user"));
        // The reason in words the user can act on (phone or email already used, a field too long), else "try again".
        // Two sign-ups racing for one number get past the check above and land here as a duplicate key.
        const known = describeSaveError(saveError);
        if (known) return res.status(known.status).json(new ApiResponse(known.status, "", known.message));
        return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.signupFailed));
    }

    const emailSent = await sendEmail(email, firstname, otp, null, { user: data });
    if (!emailSent) {
        logger.error(new ApiError(500, "Internal server error in sending email"));
        return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.codeNotSent));
    }

    logger.info(`User registered: ${email}, package: ${packageType}, isInTrialPeriod: ${isInTrialPeriod}, intendedPackage: ${intendedPackage || 'not specified'}`);

    setSignupCookie(res, signup.nonce);
    res.status(201)
        .json(new ApiResponse(201, {
            email: email,
            packageType: packageType,
            isInTrialPeriod: isInTrialPeriod,
            subscriptionStatus: subscriptionStatus
        }, "User registered successfully. OTP has been sent to your email address"));

})

const registerAgencyClient = asyncHandler(async (req, res) => {
    const { firstname, lastname, phone, email, allTermsAndConditionsAgreed } = req.body;
    // Use adminId (from AdminToken) for agency owner - this is set by auth middleware
    // Fallback to userId for backward compatibility
    const agencyOwnerId = req.adminId || req.userId;

    // Password is no longer required for agency clients
    if (!firstname || !lastname || !phone || !email) {
        logger.error(new ApiError(400, "Details are missing"));
        return res.status(400).json(new ApiResponse(400, "", "Details are missing (firstname, lastname, phone, email)"));
    }

    if (!agencyOwnerId) {
        logger.error(new ApiError(401, "Unauthorized: Agency owner not found"));
        return res.status(401).json(new ApiResponse(401, "", "Unauthorized: Agency owner not found"));
    }

    // Check if agency owner has AGENCY package
    const agencyOwner = await UserModel.findById(agencyOwnerId);
    if (!agencyOwner || agencyOwner.packageType !== 'AGENCY') {
        logger.error(new ApiError(403, "Only AGENCY package users can register clients"));
        return res.status(403).json(new ApiResponse(403, "", "Only AGENCY package users can register clients"));
    }

    // Check if client email already exists
    const checkUserIfExists = await getUserByEmail(email);
    if (checkUserIfExists) {
        logger.error(new ApiError(409, "User already exists"));
        return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.emailTakenElsewhere));
    }

    // Provisioning (create, tokens, scheduling) is shared with the ESF portal.
    const result = await createManagedClient({
        firstname,
        lastname,
        phone,
        email,
        allTermsAndConditionsAgreed,
        ownership: {
            agencyId: agencyOwnerId,   // current ownership field
            adminId: agencyOwnerId,    // kept for backward compatibility
            isAgencyClient: true,
        },
    });

    if (!result.ok) {
        logger.error(new ApiError(result.status, result.message));
        return res.status(result.status).json(new ApiResponse(result.status, "", result.message));
    }

    const savedClient = result.client;

    // Create admin token for the agency owner (to be stored in localStorage)
    const AdminAccessToken = await createAccessToken(agencyOwnerId);

    const options = getHttpsCookieOptions();

    // Set cookies for the client (the user will operate as the client)
    // Also return admin token in response for localStorage storage
    res.status(201)
        .cookie("IBEXAccessToken", result.accessToken, options)
        .cookie("IBEXRefreshToken", result.refreshToken, options)
        .json(new ApiResponse(201, {
            clientId: savedClient._id,
            firstName: savedClient.firstName,
            lastName: savedClient.lastName,
            email: savedClient.email,
            // Admin token for the agency owner
            adminToken: AdminAccessToken,
            adminId: agencyOwnerId,
            adminAccessType: agencyOwner.accessType || 'enterpriseAdmin',
            agencyName: agencyOwner.agencyName || ''
        }, "Client registered successfully"));
});

const verifyUser = asyncHandler(async (req, res) => {

    const { email, otp } = req.body;

    if (!email || !otp) {
        logger.error(new ApiError(400, "Email or OTP is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Please enter the code we emailed you."));
    }

    const result = await verify(email, otp);

    if (!result.ok) {
        logger.error(new ApiError(400, `OTP check failed (${result.reason}) for ${email}`));
        // ApiResponse, not ApiError: an Error's message is left out of JSON, so the page only ever saw "Something went wrong".
        return res.status(400).json(new ApiResponse(400, "", OTP_MESSAGES[result.reason] || OTP_MESSAGES.invalid));
    }
    const verifyUser = result.user;

    // The code proves the email; the password chosen at sign-up is trusted only in the browser that signed up.
    // Entered anywhere else (e.g. after someone else re-registered this address), the password is replaced by an
    // unusable one and the person sets their own with "Forgot password".
    let passwordResetRequired = false;
    const signupRecord = await UserModel.findById(verifyUser._id).select('+signupNonceHash password');
    if (signupRecord?.signupNonceHash) {
        if (!isSignupBrowser(req, signupRecord.signupNonceHash) && signupRecord.password) {
            signupRecord.password = await hashPassword(require('crypto').randomBytes(32).toString('hex'));
            passwordResetRequired = true;
            logger.warn(`Sign-up code for ${verifyUser.email} entered in another browser: password cleared`);
        }
        signupRecord.signupNonceHash = null;
        await signupRecord.save();
    }
    clearSignupCookie(res);

    const AccessToken = await createAccessToken(verifyUser.id);
    const RefreshToken = await createRefreshToken(verifyUser.id);


    if (!AccessToken || !RefreshToken) {
        logger.error(new ApiError(500, "Internal server error in creating access token or refresh Token"));
        return res.status(500).json(new ApiResponse(500, "", "Your email is confirmed, but we couldn't sign you in just now. Please sign in to continue."));
    }

    // Initialize background job scheduling for the new user
    try {
        await UserSchedulingService.initializeUserSchedule(verifyUser.id);
        logger.info(`Background job scheduling initialized for user ${verifyUser.id}`);
    } catch (error) {
        logger.error(`Failed to initialize scheduling for user ${verifyUser.id}:`, error);
        // Don't fail the verification process if scheduling fails
    }

    // Send admin registration email right after OTP verification - the phone
    // (with country code) was already collected on the signup form.
    let emailUser = verifyUser;
    try {
        emailUser = (await UserModel.findById(verifyUser.id).select('firstName lastName phone email')) || verifyUser;
    } catch (lookupError) {
        logger.error(`Could not reload user ${verifyUser.id} for registration email: ${lookupError.message}`);
    }
    await notifyAdminOfRegistration(emailUser, 'post-verification');

    const options = getHttpsCookieOptions();

    // Return user package info for frontend to determine redirect
    const responseData = {
        userId: verifyUser.id,
        packageType: verifyUser.packageType,
        isInTrialPeriod: verifyUser.isInTrialPeriod,
        subscriptionStatus: verifyUser.subscriptionStatus,
        trialEndsDate: verifyUser.trialEndsDate,
        ...(passwordResetRequired ? { passwordResetRequired: true } : {}),
    };

    await setPlatformCookie(res, verifyUser);

    res.status(200)
        .cookie("IBEXAccessToken", AccessToken, options)
        .cookie("IBEXRefreshToken", RefreshToken, options)
        .json(new ApiResponse(200, responseData, passwordResetRequired
            ? 'Email verified. For your security, please set a password with "Forgot password" before you next sign in.'
            : "User verified successfully"))


})





const profileUser = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const isSuperAdminSession = req.isSuperAdminSession || false;
    

    if (!userId) {
        logger.error(new ApiError(400, "User id is missing"));
        return res.status(400).json(new ApiResponse(400, "", "User id is missing"));
    }

    const userProfile = await getUserById(userId);

    if (!userProfile) {
        logger.error(new ApiError(404, "User not found"));
        return res.status(404).json(new ApiResponse(404, "", "User not found"));
    }

    // Add super admin session flag to the response
    // This tells the frontend that a super admin is viewing this account
    const responseData = {
        ...userProfile,
        isSuperAdminSession: isSuperAdminSession,
        // A member (not the owner) is signed in: the owner's own details are read-only.
        isMemberSession: Boolean(req.memberId)
    };

    return res.status(200).json(new ApiResponse(200, responseData, "User profile fetched successfully"));
})






/**
 * The end of a sign-in by the super admin or by eStore Factory staff: their portal session (SuperAdminToken or ESFToken,
 * Services/User/sessionCookies.js) and `kind`, which tells the sign-in page where they go (admin page or the portal).
 */
const signInToPortal = async (res, user, message) => {
    const kind = await issuePortalSession(res, user);
    if (!kind) {
        logger.error(new ApiError(500, "Internal server error in creating tokens"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in creating tokens"));
    }
    return res.status(200).json(new ApiResponse(200, {
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        accessType: user.accessType,
        kind,
    }, message));
};

const loginUser = asyncHandler(async (req, res) => {
    const { email, password } = req.body;


    if (!email || !password) {
        logger.error(new ApiError(400, "Details and credentials are missing"));
        return res.status(400).json(new ApiResponse(400, "", "Details and credentials are missing"));
    }

    const checkUserIfExists = await getUserByEmail(email);





    // Unknown email and wrong password return an identical response so the endpoint
    // cannot be used to discover which addresses have accounts. The log stays specific.
    if (!checkUserIfExists) {
        logger.error(new ApiError(401, `Login attempt for unknown email: ${email}`));
        return res.status(401).json(new ApiResponse(401, "", "Incorrect email or password"));
    }

    // Block agency clients from direct login - they can only be accessed via agency owner
    if (checkUserIfExists.isAgencyClient === true || checkUserIfExists.agencyId) {
        logger.warn(`Agency client ${checkUserIfExists.email} attempted direct login`);
        return res.status(403).json(new ApiResponse(403, "", "Agency clients cannot login directly. Please contact your agency administrator."));
    }

    // Agency clients have no password, but this check happens above
    // For regular users, verify password
    // A Google account has no password to compare against, and bcrypt.compare
    // throws rather than returning false when the stored hash is absent — so this
    // must be answered before verifyPassword, not after.
    const GOOGLE_ONLY_MESSAGE = "This account uses Google Sign-In. Please continue with Google.";
    if (!checkUserIfExists.password) {
        // eStore Factory staff who joined by invitation sign in with an emailed link instead.
        // Same answer as a wrong password, so the endpoint never tells a stranger which addresses are staff.
        // The sign-in page always offers "Email me a sign-in link" for them.
        if (checkUserIfExists.accessType === 'esfUser') {
            logger.info(`Password login attempted on a password-less staff account: ${checkUserIfExists.email}`);
            return res.status(401).json(new ApiResponse(401, "", "Incorrect email or password"));
        }
        // Passwordless no longer implies Google: agency clients never get a password, and
        // ESF clients created before passwords were added have none either. Sending those
        // users to Google Sign-In would be a dead end, so split on how the account was made.
        if (checkUserIfExists.authProvider === 'google') {
            logger.info(`Password login attempted on a passwordless account: ${checkUserIfExists.email}`);
            return res.status(401).json(new ApiResponse(401, { useGoogle: true }, GOOGLE_ONLY_MESSAGE));
        }
        logger.warn(`Login attempt on managed account with no password set: ${checkUserIfExists.email}`);
        return res.status(403).json(new ApiResponse(403, "", "No password is set for this account. Please ask your account manager to set one."));
    }

    const checkPassword = await verifyPassword(password, checkUserIfExists.password);

    if (!checkPassword) {
        // Accounts created via Google before this change still carry a generated
        // hash that the user was never told, so a mismatch there means the same
        // thing as having no password at all.
        if (checkUserIfExists.authProvider === 'google') {
            logger.info(`Password login attempted on a legacy Google account: ${checkUserIfExists.email}`);
            return res.status(401).json(new ApiResponse(401, { useGoogle: true }, GOOGLE_ONLY_MESSAGE));
        }
        logger.error(new ApiError(401, `Password not matched for ${checkUserIfExists.email}`))
        return res.status(401).json(new ApiResponse(401, "", "Incorrect email or password"));
    }
    await upgradeHashIfNeeded(checkUserIfExists._id, password, checkUserIfExists.password);

    // One sign-in page for everyone: the super admin (also the eStore Factory owner) and eStore Factory staff get their
    // portal session here, after the password check, and never a seller session.
    if (isPortalAccount(checkUserIfExists)) {
        return signInToPortal(res, checkUserIfExists, "User Loggedin successfully");
    }

    // Runs only after the password is confirmed, so a wrong password cannot be used to
    // trigger verification emails to someone else's address.
    if (checkUserIfExists.isVerified === false) {
        // A code sent in the last minute is still on its way: don't send another.
        if (resendWaitSeconds(checkUserIfExists) === 0) {
            const otp = await issueOtp(checkUserIfExists._id);
            const emailSent = await sendEmail(checkUserIfExists.email, checkUserIfExists.firstName, otp, null, { user: checkUserIfExists });
            if (!emailSent) {
                logger.error(new ApiError(500, "Internal server error in sending email"));
                return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.codeNotSent));
            }
            logger.info(`OTP sent to unverified user: ${checkUserIfExists.email}`);
        }
        return res.status(401).json(new ApiResponse(401, { email: checkUserIfExists.email }, "User not verified"));
    }

    // Check trial status on login
    if (checkUserIfExists.isInTrialPeriod && checkUserIfExists.trialEndsDate) {
        const currentDate = new Date();
        const trialEndDate = new Date(checkUserIfExists.trialEndsDate);

        // If trial has expired according to our database, verify with payment gateway before downgrading
        if (currentDate > trialEndDate) {
            // IMPORTANT: Verify with Stripe/Razorpay before downgrading
            // This prevents incorrect downgrades when webhooks fail or are delayed
            const verificationResult = await subscriptionVerificationService.verifySubscriptionBeforeDowngrade(checkUserIfExists._id);
            
            logger.info(`User ${checkUserIfExists._id} trial expired. Verification result:`, {
                hasActiveSubscription: verificationResult.hasActiveSubscription,
                gateway: verificationResult.gateway,
                gatewayStatus: verificationResult.gatewayStatus,
                shouldDowngrade: verificationResult.shouldDowngrade,
                message: verificationResult.message
            });

            if (verificationResult.shouldDowngrade) {
                // Keep user as PRO - application is now free for all PRO users
                // No downgrade to LITE anymore
                await UserModel.findByIdAndUpdate(checkUserIfExists._id, {
                    isInTrialPeriod: false,
                    subscriptionStatus: 'active'
                });

                // Update the local user object for the response
                checkUserIfExists.isInTrialPeriod = false;
                checkUserIfExists.subscriptionStatus = 'active';

                logger.info(`User ${checkUserIfExists._id} trial expired. Keeping as PRO user (free access enabled).`);
            } else if (verificationResult.hasActiveSubscription) {
                // DON'T downgrade - user has an active subscription with the payment gateway
                // Sync the subscription status from the gateway
                const syncResult = await subscriptionVerificationService.syncSubscriptionFromGateway(
                    checkUserIfExists._id, 
                    verificationResult, 
                    UserModel
                );
                
                logger.info(`User ${checkUserIfExists._id} has active ${verificationResult.gateway} subscription (${verificationResult.gatewayStatus}). NOT downgrading. Sync result:`, syncResult);

                // Update the local user object for the response based on sync
                if (syncResult.synced) {
                    checkUserIfExists.isInTrialPeriod = verificationResult.gatewayStatus === 'trialing' || verificationResult.gatewayStatus === 'authenticated';
                    checkUserIfExists.subscriptionStatus = syncResult.newStatus === 'trialing' ? 'trialing' : 'active';
                    // Keep their paid package type (don't change to LITE)
                }
            } else {
                // Verification failed with an error - don't downgrade to be safe
                logger.warn(`User ${checkUserIfExists._id} trial expired but verification failed. NOT downgrading to be safe. Reason: ${verificationResult.message}`);
            }
        }
    }

    let getSellerCentral;
    let AccessToken, RefreshToken, LocationToken, adminToken = "";

    if (checkUserIfExists.accessType === 'enterpriseAdmin') {
        // AdminToken = agency owner's token (for admin operations like adding clients)
        adminToken = await createAccessToken(checkUserIfExists._id);

        // IBEXAccessToken/IBEXRefreshToken = client's token (like superAdmin pattern)
        // Query by agencyId (new) OR adminId (legacy) for backward compatibility
        const latestClient = await UserModel.findOne({
            $or: [
                { agencyId: checkUserIfExists._id },
                { adminId: checkUserIfExists._id }
            ]
        }).sort({ createdAt: -1 });

        if (latestClient) {
            // Client exists - use client's token for IBEXAccessToken
            AccessToken = await createAccessToken(latestClient._id);
            RefreshToken = await createRefreshToken(latestClient._id);
            const clientSellerCentral = await SellerCentralModel.findOne({ User: latestClient._id });
            if (clientSellerCentral && clientSellerCentral.sellerAccount?.length > 0) {
                LocationToken = await createLocationToken(clientSellerCentral.sellerAccount[0].country, clientSellerCentral.sellerAccount[0].region);
            } else {
                LocationToken = await createLocationToken("US", "NA");
            }
        } else {
            // No clients yet - use agency owner's token as fallback
            AccessToken = await createAccessToken(checkUserIfExists._id);
            RefreshToken = await createRefreshToken(checkUserIfExists._id);
            LocationToken = await createLocationToken("US", "NA");
        }

    }
    else {
        getSellerCentral = await SellerCentralModel.findOne({ User: checkUserIfExists._id });
        if (!getSellerCentral) {
            AccessToken = await createAccessToken(checkUserIfExists._id);
            RefreshToken = await createRefreshToken(checkUserIfExists._id);
            LocationToken = await createLocationToken("US", "NA");
            logger.error(new ApiError(404, "Seller central not found"));
        } else {
            AccessToken = await createAccessToken(checkUserIfExists._id);
            RefreshToken = await createRefreshToken(checkUserIfExists._id);
            LocationToken = await createLocationToken(getSellerCentral.sellerAccount[0].country, getSellerCentral.sellerAccount[0].region);
        }
        // For regular users and enterpriseAdmin, get their own seller central

    }



    if (!AccessToken || !RefreshToken || !LocationToken) {
        logger.error(new ApiError(500, "Internal server error in creating tokens"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in creating tokens"));
    }



    const option = getHttpsCookieOptions();




    // Prepare response data
    const responseData = {
        firstName: checkUserIfExists.firstName,
        lastName: checkUserIfExists.lastName,
        email: checkUserIfExists.email,
        phone: checkUserIfExists.phone,
        whatsapp: checkUserIfExists.whatsapp,
        accessType: checkUserIfExists.accessType,
        packageType: checkUserIfExists.packageType,
        subscriptionStatus: checkUserIfExists.subscriptionStatus,
        isInTrialPeriod: checkUserIfExists.isInTrialPeriod || false,
        trialEndsDate: checkUserIfExists.trialEndsDate || null
    };

    // Add sellerCentral data if available (needed for SP-API and Ads connection check on frontend)
    if (getSellerCentral) {
        responseData.sellerCentral = {
            sellerAccount: getSellerCentral.sellerAccount.map(account => ({
                country: account.country,
                region: account.region,
                selling_partner_id: account.selling_partner_id,
                spiRefreshToken: account.spiRefreshToken ? 'connected' : null, // Don't expose actual token, just indicate if connected
                adsRefreshToken: account.adsRefreshToken ? 'connected' : null, // Don't expose actual token, just indicate if connected
                ProfileId: account.ProfileId || null // Needed so the frontend can route users without a selected profile to profile-selection
            }))
        };
    }

    responseData.kind = sellerKindFor(checkUserIfExists);
    // A seller session replaces an admin or staff session held by this browser.
    clearSessionCookies(res, ['AdminToken', 'IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken']);
    await setPlatformCookie(res, checkUserIfExists);
    res.status(200)
        .cookie("AdminToken", adminToken, option)
        .cookie("IBEXAccessToken", AccessToken, option)
        .cookie("IBEXRefreshToken", RefreshToken, option)
        .cookie("IBEXLocationToken", LocationToken, option)
        .json(new ApiResponse(200, responseData, "User Loggedin successfully"))
})

/**
 * POST /app/logout: the one sign-out, for every kind of session (seller, agency, admin, eStore Factory staff). It needs no
 * valid session: an expired one still has cookies to clear, and the browser must always be able to sign out.
 */
const logoutUser = asyncHandler(async (req, res) => {
    // Revokes only the session presented by this request, so the person's other devices stay signed in.
    await endAllSessions(req, res);
    res.status(200).json(new ApiResponse(200, "", "User logged out successfully"));
})

// An admin or eStore Factory staff member going back from a client account they opened: ends only the client's session,
// so they stay signed in to their own pages (Manage accounts / the portal).
const leaveClient = asyncHandler(async (req, res) => {
    await leaveClientSession(req, res);
    res.status(200).json(new ApiResponse(200, "", "Left the client account"));
})

// Refresh access token using refresh token from cookie
const refreshAccessToken = asyncHandler(async (req, res) => {
    const refreshToken = req.cookies.IBEXRefreshToken;

    if (!refreshToken) {
        logger.error(new ApiError(401, "Refresh token is missing"));
        return res.status(401).json(new ApiResponse(401, "", "Refresh token is missing"));
    }

    const newAccessToken = await refreshAccess(refreshToken);

    if (!newAccessToken) {
        logger.error(new ApiError(401, "Invalid or expired refresh token"));
        return res.status(401).json(new ApiResponse(401, "", "Invalid or expired refresh token. Please login again."));
    }

    const option = getHttpsCookieOptions();

    // Renew the eStore Factory sign-in for the same person.
    const decoded = jwt.decode(newAccessToken);
    if (decoded?.id) await setPlatformCookie(res, decoded.id);

    return res.status(200)
        .cookie("IBEXAccessToken", newAccessToken, option)
        .json(new ApiResponse(200, "", "Access token refreshed successfully"));
})

const updateProfilePic = asyncHandler(async (req, res) => {
    const userId = req.userId;
    // console.log(userId)
    const avatar = req.file?.path;
    // console.log(avatar)
    if (!userId || !avatar) {
        logger.error(new ApiError(400, "User id or avater is missing"));
        return res.status(400).json(new ApiResponse(400, "", "User id is missing"));
    }
    const profilePicUrl = await uploadToCloudinary(avatar);

    if (!profilePicUrl) {
        logger.error(new ApiError(500, "Internal server error in uploading profile pic"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in uploading profile pic"));
    }

    const getUser = await UserModel.findById(userId);
    if (!getUser) {
        logger.error(new ApiError(404, "User not found"));
        return res.status(404).json(new ApiResponse(404, "", "User not found"));
    }

    getUser.profilePic = profilePicUrl;
    await getUser.save();

    res.status(200).json(new ApiResponse(200, { profilePicUrl: profilePicUrl }, "Profile pic updated successfully"));
})

const updateDetails = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const { firstName, lastName, phone, whatsapp, email } = req.body;

    if (!userId || !firstName || !lastName || !phone || !whatsapp || !email) {
        logger.error(new ApiError(400, "User id or details are missing"));
        return res.status(400).json(new ApiResponse(400, "", "User id is missing"));
    }

    // Both carry a unique index: say which one is taken instead of failing the save with a server error.
    if (await phoneBelongsToAnother(phone, userId)) {
        return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.phoneTakenElsewhere));
    }
    if (await emailBelongsToAnother(email, userId)) {
        return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.emailTakenElsewhere));
    }

    const UpdateInfo = await updateInfo(userId, firstName, lastName, phone, whatsapp, email);

    if (!UpdateInfo) {
        logger.error(new ApiError(500, "Internal server error in updating details"));
        return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.saveFailed));
    }
    res.status(200).json(new ApiResponse(200, { UpdateInfo }, "Details updated successfully"));
})

/**
 * Save the phone number collected by the phone-collection modal.
 *
 * Used by users whose stored phone is either a Google-signup placeholder or a
 * real number missing its country code (see needsPhoneUpdate on the model).
 * whatsapp is set to the same value, matching what registerUser does.
 */
const updateUserPhone = asyncHandler(async (req, res) => {
    const userId = req.userId;
    const { phone } = req.body; // already sanitised by validateUpdatePhone

    if (!userId) {
        logger.error(new ApiError(400, "User id is missing"));
        return res.status(400).json(new ApiResponse(400, "", "User id is missing"));
    }

    try {
        // Returns the document as it was before the update, so the pending admin
        // email flag is read and cleared in one atomic step - a double submit
        // cannot send it twice.
        const previous = await UserModel.findByIdAndUpdate(
            userId,
            {
                $set: {
                    phone: phone,
                    whatsapp: phone,
                    needsPhoneUpdate: false,
                    phoneUpdateReason: null,
                    adminSignupEmailPending: false
                }
            },
            { new: false, runValidators: true }
        ).select('firstName lastName email adminSignupEmailPending');

        if (!previous) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        logger.info(`Phone number collected for user ${userId}`);
        res.status(200).json(new ApiResponse(200, {
            phone: phone,
            whatsapp: phone,
            needsPhoneUpdate: false,
            phoneUpdateReason: null
        }, "Phone number updated successfully"));

        // A Google signup's admin email was held back for this number. Sent after
        // the response so the user is not kept waiting on SMTP.
        if (previous.adminSignupEmailPending === true) {
            await notifyAdminOfRegistration(
                { _id: previous._id, firstName: previous.firstName, lastName: previous.lastName, email: previous.email, phone },
                'post-google-phone'
            );
        }
        return;
    } catch (error) {
        // phone still carries a unique index in the DB, so the same number cannot
        // be saved on two accounts. Tell the user instead of failing silently.
        if (error?.code === 11000) {
            logger.error(new ApiError(409, `Duplicate phone number for user ${userId}`));
            return res.status(409).json(new ApiResponse(409, "", SIGNUP_MESSAGES.phoneTakenElsewhere));
        }
        logger.error(`Error in updating phone for user ${userId}: ${error.message}`);
        return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.saveFailed));
    }
})

/**
 * The marketplace a user is switching to, if it is genuinely theirs.
 *
 * switchAccount used to sign whatever country/region the body named, so a crafted request could
 * mint a location cookie for a marketplace the user doesn't own. Every switch now has to match a
 * marketplace on the user's own Seller record.
 */
const resolveRequestedMarketplace = async (req) => {
    const parsed = parseMarketplaceHeader(`${req.body?.country || ''}:${req.body?.region || ''}`);
    if (!parsed) return { error: 400 };
    if (!(await ownsMarketplace(req.userId, parsed.country, parsed.region))) return { error: 403 };
    return { marketplace: parsed };
};

/**
 * Remembers the pick as the user's default marketplace — but only when the account owner made it.
 * Admin, agency, super-admin and team-member sessions act on someone else's account, so their
 * browsing must not change that owner's default.
 */
const savePreferredMarketplace = async (req, { country, region }) => {
    if (req.adminId || req.superAdminId || req.memberId) return false;
    await UserModel.updateOne({ _id: req.userId }, { $set: { preferredMarketplace: { country, region } } });
    return true;
};

const switchAccount = asyncHandler(async (req, res) => {
    const userId = req.userId;

    const { marketplace, error } = await resolveRequestedMarketplace(req);
    if (error === 400) {
        logger.error(new ApiError(400, "country, and region are required"));
        return res.status(400).json(new ApiResponse(400, "", "userId, country, and region are required"));
    }
    if (error === 403) {
        logger.warn(`[switchAccount] user ${userId} asked for a marketplace they don't own: ${req.body?.country}:${req.body?.region}`);
        return res.status(403).json(new ApiResponse(403, "", "Marketplace not connected to this account"));
    }
    const { country, region } = marketplace;

    let AccessToken = await createAccessToken(userId);
    let RefreshToken = await createRefreshToken(userId);
    let LocationToken = await createLocationToken(country, region);

    if (!AccessToken || !RefreshToken || !LocationToken) {
        logger.error(new ApiError(500, "Internal server error in creating tokens"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in creating tokens"));
    }

    try {
        await savePreferredMarketplace(req, marketplace);
    } catch (err) {
        // The switch itself still succeeds; only the remembered default is lost.
        logger.warn(`[switchAccount] could not save preferred marketplace for ${userId}: ${err.message}`);
    }

    const option = getHttpsCookieOptions();

    return res.status(200)
        .cookie("IBEXAccessToken", AccessToken, option)
        .cookie("IBEXRefreshToken", RefreshToken, option)
        .cookie("IBEXLocationToken", LocationToken, option)
        .json(new ApiResponse(200, "", "Account switched successfully"));

});

/**
 * PUT /app/preferences/marketplace — a page's marketplace switcher.
 *
 * Unlike switchAccount this does not re-issue the session tokens or expect a page reload: pages
 * send the marketplace on each request themselves. It moves the location cookie too, so pages that
 * still rely on the cookie (and QMate) follow the user's latest choice.
 */
const setPreferredMarketplace = asyncHandler(async (req, res) => {
    const { marketplace, error } = await resolveRequestedMarketplace(req);
    if (error === 400) {
        return res.status(400).json(new ApiResponse(400, "", "country and region are required"));
    }
    if (error === 403) {
        return res.status(403).json(new ApiResponse(403, "", "Marketplace not connected to this account"));
    }

    const LocationToken = await createLocationToken(marketplace.country, marketplace.region);
    if (!LocationToken) {
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in creating tokens"));
    }

    let saved = false;
    try {
        saved = await savePreferredMarketplace(req, marketplace);
    } catch (err) {
        logger.warn(`[setPreferredMarketplace] could not save preference for ${req.userId}: ${err.message}`);
    }

    return res.status(200)
        .cookie("IBEXLocationToken", LocationToken, getHttpsCookieOptions())
        .json(new ApiResponse(200, { ...marketplace, saved }, "Marketplace updated"));
});

const verifyEmailForPasswordReset = asyncHandler(async (req, res) => {
    const { email } = req.body;

    if (!email) {
        logger.error(new ApiError(400, "Email is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Email is missing"));
    }

    const user = await getUserByEmail(email);

    // Same answer whether or not the address has an account, so this cannot be used to find out who has one.
    if (!user) {
        logger.info('Password reset requested for an unknown address');
        return res.status(200).json(new ApiResponse(200, "", "Reset link sent successfully"));
    }

    // Nothing to reset on a genuinely passwordless account, so say so instead of
    // mailing a link. Keyed on the password and not on authProvider: a legacy
    // Google account still carries a hash, and letting it reset is the only way
    // back in if the user loses their Google account.
    // eStore Factory team members who joined by invitation have no password: they sign in with an
    // emailed link. Asking to reset one sends that link, the way back in, instead of a dead end.
    // Same answer as a seller gets, so this does not tell a stranger which addresses are staff.
    if (!user.password && user.accessType === 'esfUser') {
        const sent = await sendEsfSignInLink(user, { forgotPassword: true });
        if (!sent) {
            logger.error(new ApiError(500, `Could not send the portal sign-in link to ${user.email}`));
            return res.status(500).json(new ApiResponse(500, "", "Internal server error in sending email"));
        }
        logger.info(`Password reset asked for a passwordless staff account; sent a sign-in link: ${user.email}`);
        return res.status(200).json(new ApiResponse(200, "", "Reset link sent successfully"));
    }

    if (!user.password) {
        logger.info(`Password reset requested for a passwordless account: ${user.email}`);
        return res.status(400).json(new ApiResponse(400, { useGoogle: true }, "This account uses Google Sign-In. Please continue with Google."));
    }

    const code = jwt.sign({ email: email, code: uuidv4() }, process.env.JWT_SECRET, { expiresIn: '30m' });
    user.resetPasswordCode = code;
    await user.save();

    // Sellers reset on the eStore Factory pages once those are switched on. Staff, agency and managed clients
    // keep the dashboard's own reset page. RESET_LINK_BASE_URI also sets other emailed links (invites), so it
    // keeps pointing at the dashboard.
    const esf = estorefactory();
    const resetOnPages = esf.enabled && user.accessType === 'user' && !user.isAgencyClient && !user.isEsfClient && !user.agencyId;
    const link = resetOnPages ? `${esf.page('/reset-password')}/${code}` : `${process.env.RESET_LINK_BASE_URI}/${code}`;

    const emailSent = await sendEmailResetLink(email, user.firstName, link, null, { user });

    if (!emailSent) {
        logger.error(new ApiError(500, "Internal server error in sending email"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in sending email"));
    }

    return res.status(200).json(new ApiResponse(200, "", "Reset link sent successfully"));
})

const verifyResetPasswordCode = asyncHandler(async (req, res) => {
    const { code } = req.body;

    if (!code) {
        logger.error(new ApiError(400, "Code is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Code is missing"));
    }

    try {
        const decoded = jwt.verify(code, process.env.JWT_SECRET);

        if (!decoded) {
            logger.error(new ApiError(400, "Invalid code"));
            return res.status(400).json(new ApiResponse(400, "", "Invalid code"));
        }

        const user = await getUserByEmail(decoded.email);

        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        if (user.resetPasswordCode !== code) {
            logger.error(new ApiError(400, "Invalid code"));
            return res.status(400).json(new ApiResponse(400, "", "Invalid code"));
        }


        // If we reach here, the token is valid and not expired
        return res.status(200).json(new ApiResponse(200, "", "Code verified successfully"));

    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            logger.error(new ApiError(401, "Reset link has expired"));
            return res.status(401).json(new ApiResponse(401, "", "Reset link has expired. Please request a new one."));
        } else if (error.name === 'JsonWebTokenError') {
            logger.error(new ApiError(400, "Invalid reset code"));
            return res.status(400).json(new ApiResponse(400, "", "Invalid reset code"));
        } else {
            logger.error(new ApiError(500, "Error verifying reset code"));
            return res.status(500).json(new ApiResponse(500, "", "Error verifying reset code"));
        }
    }
})

const resetPassword = asyncHandler(async (req, res) => {
    const { code, newPassword } = req.body;
    // console.log(code, newPassword);

    if (!code || !newPassword) {
        logger.error(new ApiError(400, "Code or new password is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Code or new password is missing"));
    }

    try {
        // Verify the code first
        const decoded = jwt.verify(code, process.env.JWT_SECRET);

        if (!decoded) {
            logger.error(new ApiError(400, "Invalid code"));
            return res.status(400).json(new ApiResponse(400, "", "Invalid code"));
        }

        // Check if user exists
        const user = await getUserByEmail(decoded.email);

        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        // Verify the reset code matches
        if (user.resetPasswordCode !== code) {
            logger.error(new ApiError(400, "Invalid reset code"));
            return res.status(400).json(new ApiResponse(400, "", "Invalid reset code"));
        }

        // Update the password
        const passwordUpdated = await updatePassword(decoded.email, newPassword);

        if (!passwordUpdated) {
            logger.error(new ApiError(500, "Internal server error in updating password"));
            return res.status(500).json(new ApiResponse(500, "", "Internal server error in updating password"));
        }

        return res.status(200).json(new ApiResponse(200, "", "Password reset successfully"));

    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            logger.error(new ApiError(401, "Reset link has expired"));
            return res.status(401).json(new ApiResponse(401, "", "Reset link has expired. Please request a new one."));
        } else if (error.name === 'JsonWebTokenError') {
            logger.error(new ApiError(400, "Invalid reset code"));
            return res.status(400).json(new ApiResponse(400, "", "Invalid reset code"));
        } else {
            logger.error(new ApiError(500, "Error resetting password"));
            return res.status(500).json(new ApiResponse(500, "", "Error resetting password"));
        }
    }
})

const getIPTracking = asyncHandler(async (req, res) => {

    const ip = req.ip;
    // console.log(ip);
    if (!ip) {
        logger.error(new ApiError(400, "IP is missing"));
        return res.status(400).json(new ApiResponse(400, "", "IP is missing"));
    }
    const checkIp = await IPTrackingModel.findOne({ ip });
    if (!checkIp) {
        const newIp = await IPTrackingModel.create({ ip });
        return res.status(200).json(new ApiResponse(200, { searchesLeft: newIp.searchesLeft }, "IP tracking created successfully"));
    } else {
        return res.status(200).json(new ApiResponse(200, { searchesLeft: checkIp.searchesLeft }, "IP tracking fetched successfully"));
    }
})

const TrackIP = asyncHandler(async (req, res) => {
    const ip = req.ip;
    if (!ip) {
        logger.error(new ApiError(400, "IP is missing"));
        return res.status(400).json(new ApiResponse(400, "", "IP is missing"));
    }

    try {
        const checkIp = await IPTrackingModel.findOne({ ip });

        if (!checkIp) {
            const newIp = await IPTrackingModel.create({ ip });
            return res.status(200).json(new ApiResponse(200, { searchesLeft: newIp.searchesLeft }, "IP tracking created successfully"));
        } else {
            if (checkIp.searchesLeft === 0) {
                if (checkIp.renewalDate < new Date()) {
                    checkIp.searchesLeft = 3;
                    checkIp.renewalDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
                    await checkIp.save();
                    return res.status(200).json(new ApiResponse(200, { searchesLeft: checkIp.searchesLeft }, "Number of searches renewed successfully"));
                } else {
                    return res.status(200).json(new ApiResponse(200, { searchesLeft: checkIp.searchesLeft }, "Number of searches expired"));
                }
            } else {
                checkIp.searchesLeft--;
                // console.log("searchesLeft",checkIp.searchesLeft);
                await checkIp.save();
                return res.status(200).json(new ApiResponse(200, { searchesLeft: checkIp.searchesLeft }, "Number of searches updated successfully"));
            }
        }


    } catch (error) {
        logger.error(new ApiError(500, "Internal server error in getting IP tracking"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in getting IP tracking"));
    }


})


const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Google OAuth Login Handler
const googleLoginUser = asyncHandler(async (req, res) => {
    const { idToken } = req.body;

    if (!idToken) {
        logger.error(new ApiError(400, "Google ID token is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Google ID token is missing"));
    }

    try {
        // Verify the Google ID token using environment variable
        console.log('🔍 Verifying Google ID token...');
        console.log('🔑 Expected audience (Client ID):', process.env.GOOGLE_CLIENT_ID);

        const ticket = await googleClient.verifyIdToken({
            idToken: idToken,
            audience: process.env.GOOGLE_CLIENT_ID
        });

        const payload = ticket.getPayload();
        console.log('✅ Token verified successfully');
        console.log('🎯 Token audience:', payload.aud);
        console.log('📧 User email:', payload.email);

        const { email, name, given_name, family_name, picture, email_verified } = payload;

        if (!email) {
            logger.error(new ApiError(400, "Email not provided by Google"));
            return res.status(400).json(new ApiResponse(400, "", "Email not provided by Google"));
        }

        // Matching on email is what lets a password account sign in with Google, so
        // refuse an address Google says it cannot vouch for. Only an explicit false
        // is rejected: locking out every existing Google user over a missing claim
        // would be far worse than the narrow case this guards against.
        if (email_verified === false) {
            logger.error(new ApiError(400, `Google login attempted with an unverified email: ${email}`));
            return res.status(400).json(new ApiResponse(400, "", "Your Google email address is not verified"));
        }

        // Check if user exists
        const checkUserIfExists = await getUserByEmail(email);

        // No account yet — hand the caller the verified profile so it can collect
        // consent and create the account. Previously a dead end.
        if (!checkUserIfExists) {
            logger.info(`Google login for unregistered email ${email} — offering signup`);
            return res.status(404).json(new ApiResponse(404, {
                needsSignup: true,
                email,
                firstName: given_name || name?.split(' ')[0] || '',
                lastName: family_name || name?.split(' ').slice(1).join(' ') || '',
                picture: picture || ''
            }, "No account yet for this Google address"));
        }

        // Mirrors loginUser: agency clients are reachable only via their agency owner.
        if (checkUserIfExists.isAgencyClient === true || checkUserIfExists.agencyId) {
            logger.warn(`Agency client ${checkUserIfExists.email} attempted direct Google login`);
            return res.status(403).json(new ApiResponse(403, "", "Agency clients cannot login directly. Please contact your agency administrator."));
        }

        // Check trial status on Google login
        if (checkUserIfExists.isInTrialPeriod && checkUserIfExists.trialEndsDate) {
            const currentDate = new Date();
            const trialEndDate = new Date(checkUserIfExists.trialEndsDate);

            // If trial has expired according to our database, verify with payment gateway before downgrading
            if (currentDate > trialEndDate) {
                // IMPORTANT: Verify with Stripe/Razorpay before downgrading
                // This prevents incorrect downgrades when webhooks fail or are delayed
                const verificationResult = await subscriptionVerificationService.verifySubscriptionBeforeDowngrade(checkUserIfExists._id);
                
                logger.info(`User ${checkUserIfExists._id} trial expired (Google login). Verification result:`, {
                    hasActiveSubscription: verificationResult.hasActiveSubscription,
                    gateway: verificationResult.gateway,
                    gatewayStatus: verificationResult.gatewayStatus,
                    shouldDowngrade: verificationResult.shouldDowngrade,
                    message: verificationResult.message
                });

                if (verificationResult.shouldDowngrade) {
                    // Keep user as PRO - application is now free for all PRO users
                    // No downgrade to LITE anymore
                    await UserModel.findByIdAndUpdate(checkUserIfExists._id, {
                        isInTrialPeriod: false,
                        subscriptionStatus: 'active'
                    });

                    // Update the local user object for the response
                    checkUserIfExists.isInTrialPeriod = false;
                    checkUserIfExists.subscriptionStatus = 'active';

                    logger.info(`User ${checkUserIfExists._id} trial expired. Keeping as PRO user (free access enabled).`);
                } else if (verificationResult.hasActiveSubscription) {
                    // DON'T downgrade - user has an active subscription with the payment gateway
                    // Sync the subscription status from the gateway
                    const syncResult = await subscriptionVerificationService.syncSubscriptionFromGateway(
                        checkUserIfExists._id, 
                        verificationResult, 
                        UserModel
                    );
                    
                    logger.info(`User ${checkUserIfExists._id} has active ${verificationResult.gateway} subscription (${verificationResult.gatewayStatus}) during Google login. NOT downgrading. Sync result:`, syncResult);

                    // Update the local user object for the response based on sync
                    if (syncResult.synced) {
                        checkUserIfExists.isInTrialPeriod = verificationResult.gatewayStatus === 'trialing' || verificationResult.gatewayStatus === 'authenticated';
                        checkUserIfExists.subscriptionStatus = syncResult.newStatus === 'trialing' ? 'trialing' : 'active';
                        // Keep their paid package type (don't change to LITE)
                    }
                } else {
                    // Verification failed with an error - don't downgrade to be safe
                    logger.warn(`User ${checkUserIfExists._id} trial expired but verification failed (Google login). NOT downgrading to be safe. Reason: ${verificationResult.message}`);
                }
            }
        }

        // The super admin and eStore Factory staff get their portal session, as with a password sign-in.
        if (isPortalAccount(checkUserIfExists)) {
            return signInToPortal(res, checkUserIfExists, "Google login successful");
        }

        let getSellerCentral;
        let AccessToken, RefreshToken, LocationToken, adminToken = "";

        getSellerCentral = await SellerCentralModel.findOne({ User: checkUserIfExists._id });
        if (!getSellerCentral) {
            // User exists but doesn't have SellerCentral yet - allow login with default location
            // This can happen if user signed up but hasn't connected Amazon account yet
            AccessToken = await createAccessToken(checkUserIfExists._id);
            RefreshToken = await createRefreshToken(checkUserIfExists._id);
            LocationToken = await createLocationToken("US", "NA");
        } else {
            // For regular users and enterpriseAdmin, get their own seller central
            AccessToken = await createAccessToken(checkUserIfExists._id);
            RefreshToken = await createRefreshToken(checkUserIfExists._id);
            LocationToken = await createLocationToken(getSellerCentral.sellerAccount[0].country, getSellerCentral.sellerAccount[0].region);
        }

        if (!AccessToken || !RefreshToken || !LocationToken) {
            logger.error(new ApiError(500, "Internal server error in creating tokens"));
            return res.status(500).json(new ApiResponse(500, "", "Internal server error in creating tokens"));
        }

        const option = getHttpsCookieOptions();

        // Prepare response data
        const responseData = {
            firstName: checkUserIfExists.firstName,
            lastName: checkUserIfExists.lastName,
            email: checkUserIfExists.email,
            phone: checkUserIfExists.phone,
            whatsapp: checkUserIfExists.whatsapp,
            accessType: checkUserIfExists.accessType,
            packageType: checkUserIfExists.packageType,
            subscriptionStatus: checkUserIfExists.subscriptionStatus,
            isInTrialPeriod: checkUserIfExists.isInTrialPeriod || false,
            trialEndsDate: checkUserIfExists.trialEndsDate || null
        };

        // Add sellerCentral data if available (needed for SP-API and Ads connection check on frontend)
        if (getSellerCentral) {
            responseData.sellerCentral = {
                sellerAccount: getSellerCentral.sellerAccount.map(account => ({
                    country: account.country,
                    region: account.region,
                    selling_partner_id: account.selling_partner_id,
                    spiRefreshToken: account.spiRefreshToken ? 'connected' : null, // Don't expose actual token, just indicate if connected
                    adsRefreshToken: account.adsRefreshToken ? 'connected' : null, // Don't expose actual token, just indicate if connected
                    ProfileId: account.ProfileId || null // Needed so the frontend can route users without a selected profile to profile-selection
                }))
            };
        }

        responseData.kind = sellerKindFor(checkUserIfExists);
        clearSessionCookies(res, ['AdminToken', 'IBEXAccessToken', 'IBEXRefreshToken', 'IBEXLocationToken']);
        await setPlatformCookie(res, checkUserIfExists);
        res.status(200)
            .cookie("AdminToken", adminToken, option)
            .cookie("IBEXAccessToken", AccessToken, option)
            .cookie("IBEXRefreshToken", RefreshToken, option)
            .cookie("IBEXLocationToken", LocationToken, option)
            .json(new ApiResponse(200, responseData, "Google login successful"));

    } catch (error) {
        // Check if it's a JWT verification error
        if (error.message && error.message.includes('audience')) {
            logger.error(`🚫 JWT Audience Error: ${error.message}`);
            logger.error(`🔍 This usually means the Google Client ID mismatch`);
            logger.error(`🔑 Expected audience: ${process.env.GOOGLE_CLIENT_ID}`);
            logger.error(`💡 Check your Google Cloud Console OAuth configuration`);
            return res.status(400).json(new ApiResponse(400, "", "Google authentication failed: Invalid audience"));
        }

        logger.error(`Google login error: ${error.message}`);
        return res.status(500).json(new ApiResponse(500, "", "Google authentication failed"));
    }
});

// Google OAuth Register Handler
const googleRegisterUser = asyncHandler(async (req, res) => {
    // Plan fields as in registerUser: the eStore Factory pages send none, which means the free PRO plan.
    const { idToken, trialEndsDate, allTermsAndConditionsAgreed, isInTrialPeriod = false } = req.body;
    const packageType = req.body.packageType || 'PRO';
    const subscriptionStatus = req.body.subscriptionStatus || 'active';

    if (!idToken) {
        logger.error(new ApiError(400, "Google ID token is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Google ID token is missing"));
    }
    
    // If user is in trial period, trialEndsDate is required
    if (isInTrialPeriod === true && !trialEndsDate) {
        logger.error(new ApiError(400, "Trial end date is required for trial users"));
        return res.status(400).json(new ApiResponse(400, "", "Trial end date is required for trial users"));
    }

    // Accounts can now be created straight from the login page, so consent has to
    // be carried in the request rather than assumed by the caller.
    if (allTermsAndConditionsAgreed !== true) {
        logger.error(new ApiError(400, "You must agree to the Terms of Use and Privacy Policy"));
        return res.status(400).json(new ApiResponse(400, "", "You must agree to the Terms of Use and Privacy Policy"));
    }

    try {
        // Verify the Google ID token using environment variable
        console.log('🔍 Verifying Google ID token for registration...');
        console.log('🔑 Expected audience (Client ID):', process.env.GOOGLE_CLIENT_ID);

        const ticket = await googleClient.verifyIdToken({
            idToken: idToken,
            audience: process.env.GOOGLE_CLIENT_ID
        });

        const payload = ticket.getPayload();
        console.log('✅ Token verified successfully for registration');
        console.log('🎯 Token audience:', payload.aud);
        console.log('📧 User email:', payload.email);

        const { email, name, given_name, family_name, picture } = payload;

        if (!email) {
            logger.error(new ApiError(400, "Email not provided by Google"));
            return res.status(400).json(new ApiResponse(400, "", "Email not provided by Google"));
        }

        // Check if user already exists
        const checkUserIfExists = await getUserByEmail(email);

        if (checkUserIfExists) {
            // User already exists - return 409 Conflict
            logger.error(new ApiError(409, "User already exists. Please login instead."));
            return res.status(409).json(new ApiResponse(409, { email: email }, "User already exists. Please login instead."));
        }
        if (await isMemberEmail(email)) {
            return res.status(409).json(new ApiResponse(409, { email: email }, MEMBER_EMAIL_MESSAGE));
        }

        // Create new user
        const firstName = given_name || name?.split(' ')[0] || 'User';
        const derivedLastName = family_name || name?.split(' ').slice(1).join(' ') || '';
        // lastName has a minlength of 2 in the schema, so a single-word Google
        // profile name must not produce an empty string.
        const lastName = derivedLastName.length >= 2 ? derivedLastName : '--';

        // For Google OAuth users, we'll use unique placeholder values for required fields
        // Generate unique placeholder phone numbers to avoid unique constraint conflicts
        // (phone still carries a unique index in the DB, so these cannot be null).
        // needsPhoneUpdate below makes the frontend ask for the real number.
        const timestamp = Date.now().toString().slice(-10); // Last 10 digits of timestamp
        const placeholderPhone = timestamp; // Use timestamp as unique phone placeholder
        const placeholderWhatsapp = (parseInt(timestamp) + 1).toString(); // Slightly different for whatsapp

        // No password is stored. Google is the credential, so inventing one only
        // created an account the user could never sign into with the form.
        const userData = {
            firstName: firstName,
            lastName: lastName,
            phone: placeholderPhone,
            whatsapp: placeholderWhatsapp,
            email: email,
            profilePic: picture || "",
            isVerified: true, // Google accounts are pre-verified
            allTermsAndConditionsAgreed: true, // enforced from the request above
            authProvider: 'google',
            OTP: null,
            packageType: packageType,
            isInTrialPeriod: isInTrialPeriod,
            subscriptionStatus: subscriptionStatus,
            needsPhoneUpdate: true,        // phone above is a placeholder, not a real number
            phoneUpdateReason: 'missing',
            adminSignupEmailPending: true, // admin email waits for the real number (see updateUserPhone)
            sfUserId: require('crypto').randomUUID(), // the person's id across eStore Factory and its apps
        };

        // Only set trialEndsDate if it's provided (for trial users)
        if (trialEndsDate) {
            userData.trialEndsDate = trialEndsDate;
        }

        const newUser = new UserModel(userData);

        const savedUser = await newUser.save();

        if (!savedUser) {
            logger.error(new ApiError(500, "Internal server error in creating user"));
            return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.googleSignupFailed));
        }

        // Create tokens for the new user
        const AccessToken = await createAccessToken(savedUser._id);
        const RefreshToken = await createRefreshToken(savedUser._id);
        // Set default location token (US/NA) for new users - will be updated when they connect Amazon
        const LocationToken = await createLocationToken("US", "NA");

        if (!AccessToken || !RefreshToken || !LocationToken) {
            logger.error(new ApiError(500, "Internal server error in creating tokens"));
            return res.status(500).json(new ApiResponse(500, "", "Internal server error in creating tokens"));
        }

        // Initialize background job scheduling for the new user
        try {
            await UserSchedulingService.initializeUserSchedule(savedUser._id);
            logger.info(`Background job scheduling initialized for user ${savedUser._id}`);
        } catch (error) {
            logger.error(`Failed to initialize scheduling for user ${savedUser._id}:`, error);
            // Don't fail the registration process if scheduling fails
        }

        // No admin registration email here: the phone is still a placeholder.
        // updateUserPhone sends it once the real number is collected.

        const options = getHttpsCookieOptions();

        // Prepare response data
        const responseData = {
            firstName: savedUser.firstName,
            lastName: savedUser.lastName,
            email: savedUser.email,
            phone: savedUser.phone,
            whatsapp: savedUser.whatsapp,
            accessType: savedUser.accessType,
            needsPhoneUpdate: true, // Flag to indicate user needs to update phone numbers
            phoneUpdateReason: 'missing'
        };

        await setPlatformCookie(res, savedUser);
        res.status(201)
            .cookie("IBEXAccessToken", AccessToken, options)
            .cookie("IBEXRefreshToken", RefreshToken, options)
            .cookie("IBEXLocationToken", LocationToken, options)
            .json(new ApiResponse(201, responseData, "Google registration successful"));

    } catch (error) {
        // Check if it's a JWT verification error
        if (error.message && error.message.includes('audience')) {
            logger.error(`🚫 JWT Audience Error: ${error.message}`);
            logger.error(`🔍 This usually means the Google Client ID mismatch`);
            logger.error(`🔑 Expected audience: ${process.env.GOOGLE_CLIENT_ID}`);
            logger.error(`💡 Check your Google Cloud Console OAuth configuration`);
            return res.status(400).json(new ApiResponse(400, "", "Google registration failed: Invalid audience"));
        }

        logger.error(`Google registration error: ${error.message}`);
        // Two clicks racing for one Google address end as a duplicate email: say so (the React page sends a 409 to sign-in).
        const known = describeSaveError(error);
        if (known) return res.status(known.status).json(new ApiResponse(known.status, "", known.message));
        return res.status(500).json(new ApiResponse(500, "", SIGNUP_MESSAGES.googleSignupFailed));
    }
});

// Update user subscription plan to LITE
const updateSubscriptionPlan = asyncHandler(async (req, res) => {
    try {
        const userId = req.userId;
        const { planType } = req.body;

        // Validate plan type
        if (!planType || !['LITE', 'PRO', 'AGENCY'].includes(planType)) {
            return res.status(400).json(
                new ApiResponse(400, null, 'Invalid plan type')
            );
        }

        // Find and update user
        const user = await UserModel.findById(userId);
        if (!user) {
            return res.status(404).json(
                new ApiResponse(404, null, 'User not found')
            );
        }

        // Update user subscription plan (using packageType which is the actual field in the model)
        user.packageType = planType;
        user.subscriptionStatus = 'active';
        await user.save();

        logger.info(`User ${userId} subscription plan updated to ${planType}`);

        return res.status(200).json(
            new ApiResponse(200, {
                packageType: user.packageType,
                subscriptionStatus: user.subscriptionStatus
            }, `Subscription plan updated to ${planType}`)
        );

    } catch (error) {
        logger.error('Error updating subscription plan:', error);
        return res.status(500).json(
            new ApiResponse(500, null, 'Failed to update subscription plan')
        );
    }
});

// Activate 7-day free trial
const activateFreeTrial = asyncHandler(async (req, res) => {
    try {
        const userId = req.userId;

        // Find user
        const user = await UserModel.findById(userId);
        if (!user) {
            return res.status(404).json(
                new ApiResponse(404, null, 'User not found')
            );
        }

        // Check if user is already in trial period
        if (user.isInTrialPeriod) {
            return res.status(400).json(
                new ApiResponse(400, null, 'User is already in a trial period')
            );
        }

        // Check if user already has a PRO or AGENCY package
        if (user.packageType === 'PRO' || user.packageType === 'AGENCY') {
            return res.status(400).json(
                new ApiResponse(400, null, 'User already has a paid subscription')
            );
        }

        // Calculate trial end date (7 days from now)
        const trialEndsDate = new Date();
        trialEndsDate.setDate(trialEndsDate.getDate() + 7);

        // Update user with trial information
        user.isInTrialPeriod = true;
        user.trialEndsDate = trialEndsDate;
        user.packageType = 'PRO';
        user.subscriptionStatus = 'trialing'; // Mark as trialing, not active (active is for paid Pro)
        user.servedTrial = true; // Mark that user has been served a trial
        user.reviewRequestAuthStatus = true;
        await user.save();

        logger.info(`User ${userId} activated 7-day free trial. Trial ends on ${trialEndsDate}`);

        return res.status(200).json(
            new ApiResponse(200, {
                isInTrialPeriod: user.isInTrialPeriod,
                trialEndsDate: user.trialEndsDate,
                packageType: user.packageType,
                subscriptionStatus: user.subscriptionStatus
            }, 'Free trial activated successfully')
        );

    } catch (error) {
        logger.error('Error activating free trial:', error);
        return res.status(500).json(
            new ApiResponse(500, null, 'Failed to activate free trial')
        );
    }
});

// Check and update trial status endpoint
const checkTrialStatus = asyncHandler(async (req, res) => {
    const userId = req.userId;

    if (!userId) {
        logger.error(new ApiError(401, "User ID not found"));
        return res.status(401).json(new ApiResponse(401, "", "User ID not found"));
    }

    try {
        const user = await UserModel.findById(userId);

        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        // Check trial status
        if (user.isInTrialPeriod && user.trialEndsDate) {
            const currentDate = new Date();
            const trialEndDate = new Date(user.trialEndsDate);

            // If trial has expired according to our database, verify with payment gateway before downgrading
            if (currentDate > trialEndDate) {
                // IMPORTANT: Verify with Stripe/Razorpay before downgrading
                // This prevents incorrect downgrades when webhooks fail or are delayed
                const verificationResult = await subscriptionVerificationService.verifySubscriptionBeforeDowngrade(userId);
                
                logger.info(`User ${userId} trial expired (checkTrialStatus). Verification result:`, {
                    hasActiveSubscription: verificationResult.hasActiveSubscription,
                    gateway: verificationResult.gateway,
                    gatewayStatus: verificationResult.gatewayStatus,
                    shouldDowngrade: verificationResult.shouldDowngrade,
                    message: verificationResult.message
                });

                if (verificationResult.shouldDowngrade) {
                    // Safe to downgrade - no active subscription with payment gateway
                    await UserModel.findByIdAndUpdate(userId, {
                        isInTrialPeriod: false,
                        packageType: 'LITE',
                        subscriptionStatus: 'inactive'
                    });

                    logger.info(`User ${userId} trial expired and no active subscription found. Downgraded to LITE plan.`);

                    return res.status(200).json(new ApiResponse(200, {
                        isInTrialPeriod: false,
                        packageType: 'LITE',
                        subscriptionStatus: 'inactive',
                        trialEndsDate: user.trialEndsDate,
                        trialExpired: true,
                        verificationDetails: {
                            gateway: verificationResult.gateway,
                            gatewayStatus: verificationResult.gatewayStatus
                        }
                    }, "Trial expired - downgraded to LITE"));
                } else if (verificationResult.hasActiveSubscription) {
                    // DON'T downgrade - user has an active subscription with the payment gateway
                    // Sync the subscription status from the gateway
                    const syncResult = await subscriptionVerificationService.syncSubscriptionFromGateway(
                        userId, 
                        verificationResult, 
                        UserModel
                    );
                    
                    logger.info(`User ${userId} has active ${verificationResult.gateway} subscription (${verificationResult.gatewayStatus}). NOT downgrading. Sync result:`, syncResult);

                    // Determine the updated status after sync
                    const isTrialing = verificationResult.gatewayStatus === 'trialing' || verificationResult.gatewayStatus === 'authenticated';
                    const newSubscriptionStatus = isTrialing ? 'trialing' : 'active';

                    return res.status(200).json(new ApiResponse(200, {
                        isInTrialPeriod: isTrialing,
                        packageType: user.packageType, // Keep their paid package type
                        subscriptionStatus: newSubscriptionStatus,
                        trialEndsDate: user.trialEndsDate,
                        trialExpired: false,
                        subscriptionActive: true,
                        verificationDetails: {
                            gateway: verificationResult.gateway,
                            gatewayStatus: verificationResult.gatewayStatus,
                            syncResult: syncResult
                        }
                    }, `Active ${verificationResult.gateway} subscription detected - NOT downgraded`));
                } else {
                    // Verification failed with an error - don't downgrade to be safe
                    logger.warn(`User ${userId} trial expired but verification failed. NOT downgrading to be safe. Reason: ${verificationResult.message}`);

                    return res.status(200).json(new ApiResponse(200, {
                        isInTrialPeriod: user.isInTrialPeriod,
                        packageType: user.packageType,
                        subscriptionStatus: user.subscriptionStatus,
                        trialEndsDate: user.trialEndsDate,
                        trialExpired: true,
                        verificationPending: true,
                        verificationDetails: {
                            message: verificationResult.message,
                            error: verificationResult.error
                        }
                    }, "Trial expired but verification failed - not downgrading to be safe"));
                }
            }
        }

        // Return current trial status
        return res.status(200).json(new ApiResponse(200, {
            isInTrialPeriod: user.isInTrialPeriod,
            packageType: user.packageType,
            subscriptionStatus: user.subscriptionStatus,
            trialEndsDate: user.trialEndsDate,
            trialExpired: false
        }, "Trial status checked"));

    } catch (error) {
        logger.error('Error checking trial status:', error);
        return res.status(500).json(new ApiResponse(500, "", "Error checking trial status"));
    }
});

// Admin endpoints (agency admin profile – get/update details except email; logo upload via Cloudinary)
const getAdminProfile = asyncHandler(async (req, res) => {
    const adminId = req.adminId;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    const result = await AgencyAdminService.getAdminProfile(adminId);
    if (!result) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }

    return res.status(200).json(new ApiResponse(200, result, "Admin profile fetched successfully"));
});

/**
 * Update agency admin profile (firstName, lastName, phone, whatsapp, agencyName). Email is not updatable.
 */
const updateAdminProfile = asyncHandler(async (req, res) => {
    const adminId = req.adminId;
    const { firstName, lastName, phone, whatsapp, agencyName } = req.body;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    const adminUser = await UserModel.findById(adminId).select('accessType');
    if (!adminUser) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }
    if (adminUser.accessType !== 'enterpriseAdmin') {
        logger.error(new ApiError(403, "Only agency admins can update this profile"));
        return res.status(403).json(new ApiResponse(403, "", "Unauthorized"));
    }

    const payload = { firstName, lastName, phone, whatsapp, agencyName };
    const updated = await AgencyAdminService.updateAdminProfile(adminId, payload);
    if (!updated) {
        logger.error(new ApiError(500, "Failed to update admin profile"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error"));
    }

    return res.status(200).json(new ApiResponse(200, { adminInfo: updated }, "Profile updated successfully"));
});

/**
 * Upload agency logo. Same flow as user profile pic: multer stores file, then upload to Cloudinary and save URL to profilePic.
 */
const updateAdminProfilePic = asyncHandler(async (req, res) => {
    const adminId = req.adminId;
    const localFilePath = req.file?.path;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }
    if (!localFilePath) {
        logger.error(new ApiError(400, "Logo file is missing"));
        return res.status(400).json(new ApiResponse(400, "", "Logo file is missing"));
    }

    const adminUser = await UserModel.findById(adminId).select('accessType');
    if (!adminUser) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }
    if (adminUser.accessType !== 'enterpriseAdmin') {
        logger.error(new ApiError(403, "Only agency admins can upload logo"));
        return res.status(403).json(new ApiResponse(403, "", "Unauthorized"));
    }

    const result = await AgencyAdminService.uploadAgencyLogo(adminId, localFilePath);
    if (!result) {
        logger.error(new ApiError(500, "Internal server error in uploading logo"));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error in uploading logo"));
    }

    return res.status(200).json(new ApiResponse(200, { profilePicUrl: result.profilePicUrl }, "Logo updated successfully"));
});

/**
 * Update agency admin password. Requires currentPassword and newPassword; uses req.adminId.
 */
const updateAdminPassword = asyncHandler(async (req, res) => {
    const adminId = req.adminId;
    const { currentPassword, newPassword } = req.body;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }
    if (!currentPassword || !newPassword) {
        logger.error(new ApiError(400, "Current password and new password are required"));
        return res.status(400).json(new ApiResponse(400, "", "Current password and new password are required"));
    }
    if (newPassword.length < 8) {
        logger.error(new ApiError(400, "New password must be at least 8 characters"));
        return res.status(400).json(new ApiResponse(400, "", "New password must be at least 8 characters"));
    }

    const adminUser = await UserModel.findById(adminId).select('+password');
    if (!adminUser) {
        logger.error(new ApiError(404, "Admin user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
    }
    if (adminUser.accessType !== 'enterpriseAdmin') {
        logger.error(new ApiError(403, "Only agency admins can update password here"));
        return res.status(403).json(new ApiResponse(403, "", "Unauthorized"));
    }
    if (!adminUser.password) {
        logger.error(new ApiError(400, "No password set for this account"));
        return res.status(400).json(new ApiResponse(400, "", "No password set for this account"));
    }

    const isValid = await verifyPassword(currentPassword, adminUser.password);
    if (!isValid) {
        logger.error(new ApiError(401, "Current password is incorrect"));
        return res.status(401).json(new ApiResponse(401, "", "Current password is incorrect"));
    }

    const hashed = await hashPassword(newPassword);
    adminUser.password = hashed;
    await adminUser.save();

    logger.info(`Agency admin ${adminId} updated their password`);
    return res.status(200).json(new ApiResponse(200, "", "Password updated successfully"));
});

// A seller changes their own password (the eStore Factory profile page). A Google-only account (no password yet) may set one
// without a current password. Other devices are signed out; this one gets fresh cookies.
const updateUserPassword = asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body;

    const user = await UserModel.findById(req.userId).select('+password');
    if (!user) {
        return res.status(404).json(new ApiResponse(404, "", "User not found"));
    }
    if (user.password && user.authProvider !== 'google') {
        if (!currentPassword || !(await verifyPassword(currentPassword, user.password))) {
            return res.status(400).json(new ApiResponse(400, "", "Your current password is not correct."));
        }
    }

    user.password = await hashPassword(newPassword);
    user.authProvider = 'password';
    user.refreshTokens = [];
    await user.save();

    const [AccessToken, RefreshToken] = await Promise.all([createAccessToken(user._id), createRefreshToken(user._id)]);
    const option = getHttpsCookieOptions();
    logger.info(`User ${user._id} changed their password`);
    return res.status(200)
        .cookie("IBEXAccessToken", AccessToken, option)
        .cookie("IBEXRefreshToken", RefreshToken, option)
        .json(new ApiResponse(200, "", "Password updated. Other devices have been signed out."));
});

const getAdminClients = asyncHandler(async (req, res) => {
    const adminId = req.adminId;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    try {
        // Listing + Amazon connection summary is shared with the ESF portal.
        // Query matches agencyId (current) OR adminId (legacy) for compatibility.
        const clientsWithConnectionStatus = await listManagedClients(agencyClientQuery(adminId));

        return res.status(200).json(new ApiResponse(200, clientsWithConnectionStatus, "Admin clients fetched successfully"));
    } catch (error) {
        logger.error(new ApiError(500, `Error fetching admin clients: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error"));
    }
});

const removeAdminClient = asyncHandler(async (req, res) => {
    const adminId = req.adminId;
    const { clientId } = req.params;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    try {
        // Verify the client belongs to this admin (check both agencyId and legacy adminId)
        const client = await UserModel.findOne({
            _id: clientId,
            $or: [
                { agencyId: adminId },
                { adminId: adminId }
            ]
        });

        if (!client) {
            logger.error(new ApiError(404, "Client not found or doesn't belong to this admin"));
            return res.status(404).json(new ApiResponse(404, "", "Client not found"));
        }

        // Remove the client
        await UserModel.findByIdAndDelete(clientId);

        return res.status(200).json(new ApiResponse(200, "", "Client removed successfully"));
    } catch (error) {
        logger.error(new ApiError(500, `Error removing client: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error"));
    }
});

/**
 * Agency: Switch to client context (login as client).
 * Creates IBEX tokens for the client and sets them in cookies.
 * Only agency owners can switch to their own clients (client.adminId === req.userId).
 */
const switchToClient = asyncHandler(async (req, res) => {
    // Use adminId (from AdminToken) for agency owner - same pattern as superAdmin
    const agencyOwnerId = req.adminId || req.userId;
    const { clientId } = req.body;

    if (!agencyOwnerId) {
        logger.error(new ApiError(401, "Unauthorized"));
        return res.status(401).json(new ApiResponse(401, "", "Unauthorized"));
    }

    if (!clientId) {
        logger.error(new ApiError(400, "Client ID is required"));
        return res.status(400).json(new ApiResponse(400, "", "Client ID is required"));
    }

    const agencyOwner = await UserModel.findById(agencyOwnerId);
    if (!agencyOwner || agencyOwner.packageType !== 'AGENCY') {
        logger.error(new ApiError(403, "Only agency accounts can switch to client"));
        return res.status(403).json(new ApiResponse(403, "", "Only agency accounts can switch to client"));
    }

    // Check both agencyId (new) and adminId (legacy) for backward compatibility
    const client = await UserModel.findOne({
        _id: clientId,
        $or: [
            { agencyId: agencyOwnerId },
            { adminId: agencyOwnerId }
        ]
    });
    if (!client) {
        logger.error(new ApiError(404, "Client not found or does not belong to your agency"));
        return res.status(404).json(new ApiResponse(404, "", "Client not found"));
    }

    // Token minting + location resolution is shared with the ESF portal.
    const session = await issueClientSession(client._id);
    if (!session.ok) {
        logger.error(new ApiError(session.status, session.message));
        return res.status(session.status).json(new ApiResponse(session.status, "", session.message));
    }
    const { accessToken, refreshToken, locationToken } = session;

    const options = getHttpsCookieOptions();
    const responseData = {
        userId: client._id,
        firstName: client.firstName,
        lastName: client.lastName,
        email: client.email,
        packageType: client.packageType,
    };

    logger.info(`Agency ${agencyOwnerId} switched to client ${client._id} (${client.email})`);

    res.status(200)
        .cookie("IBEXAccessToken", accessToken, options)
        .cookie("IBEXRefreshToken", refreshToken, options)
        .cookie("IBEXLocationToken", locationToken, options)
        .json(new ApiResponse(200, responseData, "Successfully switched to client"));
});

/**
 * Complete agency signup without Stripe (separate flow from PRO).
 * Called after email verification when intendedPackage is AGENCY.
 * Activates the agency account and sets AdminToken so they can use manage-agency-users.
 */
const completeAgencySignup = asyncHandler(async (req, res) => {
    const userId = req.userId;
    if (!userId) {
        logger.error(new ApiError(401, "Unauthorized"));
        return res.status(401).json(new ApiResponse(401, "", "Unauthorized"));
    }

    const user = await UserModel.findById(userId);
    if (!user) {
        logger.error(new ApiError(404, "User not found"));
        return res.status(404).json(new ApiResponse(404, "", "User not found"));
    }

    if (user.packageType !== 'AGENCY') {
        logger.error(new ApiError(400, "Only agency signups can use this endpoint"));
        return res.status(400).json(new ApiResponse(400, "", "Only agency signups can use this endpoint"));
    }

    if (user.subscriptionStatus === 'active') {
        // Already activated (e.g. refresh), set all tokens and return redirect
        const adminToken = await createAccessToken(userId);
        
        // Check for existing clients - use client token if exists, otherwise agency owner
        const latestClient = await UserModel.findOne({
            $or: [{ agencyId: userId }, { adminId: userId }]
        }).sort({ createdAt: -1 });
        
        let accessToken, refreshToken;
        if (latestClient) {
            accessToken = await createAccessToken(latestClient._id);
            refreshToken = await createRefreshToken(latestClient._id);
        } else {
            accessToken = await createAccessToken(userId);
            refreshToken = await createRefreshToken(userId);
        }
        
        const options = getHttpsCookieOptions();
        return res.status(200)
            .cookie("AdminToken", adminToken, options)
            .cookie("IBEXAccessToken", accessToken, options)
            .cookie("IBEXRefreshToken", refreshToken, options)
            .json(new ApiResponse(200, { redirectTo: '/manage-agency-users' }, "Agency account ready"));
    }

    if (user.subscriptionStatus !== 'inactive') {
        logger.error(new ApiError(400, "Invalid agency signup state"));
        return res.status(400).json(new ApiResponse(400, "", "Invalid agency signup state"));
    }

    // Activate agency account (no Stripe; billing can be handled separately / contact sales)
    await UserModel.findByIdAndUpdate(userId, {
        subscriptionStatus: 'active',
        accessType: 'enterpriseAdmin',
    });

    const adminToken = await createAccessToken(userId);
    const accessToken = await createAccessToken(userId);
    const refreshToken = await createRefreshToken(userId);
    if (!adminToken || !accessToken || !refreshToken) {
        logger.error(new ApiError(500, "Failed to create tokens"));
        return res.status(500).json(new ApiResponse(500, "", "Failed to create tokens"));
    }

    const options = getHttpsCookieOptions();
    logger.info(`Agency signup completed for user ${userId} (${user.email}) without Stripe`);

    res.status(200)
        .cookie("AdminToken", adminToken, options)
        .cookie("IBEXAccessToken", accessToken, options)
        .cookie("IBEXRefreshToken", refreshToken, options)
        .json(new ApiResponse(200, { redirectTo: '/manage-agency-users' }, "Agency account activated successfully"));
});

const getAdminBillingInfo = asyncHandler(async (req, res) => {
    const adminId = req.adminId;

    if (!adminId) {
        logger.error(new ApiError(401, "Admin token required"));
        return res.status(401).json(new ApiResponse(401, "", "Admin token required"));
    }

    try {
        const adminUser = await UserModel.findById(adminId).select('packageType subscriptionStatus createdAt');

        if (!adminUser) {
            logger.error(new ApiError(404, "Admin user not found"));
            return res.status(404).json(new ApiResponse(404, "", "Admin user not found"));
        }

        // Mock billing data - replace with real Stripe data later
        const billingInfo = {
            planType: adminUser.packageType,
            monthlyPrice: adminUser.packageType === 'AGENCY' ? 49 : 10,
            status: adminUser.subscriptionStatus,
            nextBillingDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            paymentMethod: '**** **** **** 4242'
        };

        // Mock payment history
        const paymentHistory = [
            {
                id: '1',
                date: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
                amount: billingInfo.monthlyPrice,
                status: 'paid',
                invoiceNumber: 'INV-001'
            },
            {
                id: '2',
                date: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(),
                amount: billingInfo.monthlyPrice,
                status: 'paid',
                invoiceNumber: 'INV-002'
            }
        ];

        const responseData = {
            billingInfo,
            paymentHistory
        };

        return res.status(200).json(new ApiResponse(200, responseData, "Admin billing info fetched successfully"));
    } catch (error) {
        logger.error(new ApiError(500, `Error fetching admin billing info: ${error.message}`));
        return res.status(500).json(new ApiResponse(500, "", "Internal server error"));
    }
});

// Super Admin - Update any user's password
const superAdminUpdateUserPassword = asyncHandler(async (req, res) => {
    // Use superAdminId if available (when super admin is logged in as another user), otherwise use userId
    const adminId = req.superAdminId || req.userId;
    const isSuperAdminSession = req.isSuperAdminSession || false;
    const { userId, newPassword } = req.body;

    // Validate required fields
    if (!userId || !newPassword) {
        logger.error(new ApiError(400, "User ID and new password are required"));
        return res.status(400).json(new ApiResponse(400, "", "User ID and new password are required"));
    }

    // Check if the requester is a super admin
    const admin = await UserModel.findById(adminId);
    if (!admin) {
        logger.error(new ApiError(404, "Admin not found"));
        return res.status(404).json(new ApiResponse(404, "", "Admin not found"));
    }

    if (admin.accessType !== 'superAdmin' && !isSuperAdminSession) {
        logger.error(new ApiError(403, "Unauthorized: Only super admin can update user passwords"));
        return res.status(403).json(new ApiResponse(403, "", "Unauthorized: Only super admin can update user passwords"));
    }

    // Find the target user
    const targetUser = await UserModel.findById(userId);
    if (!targetUser) {
        logger.error(new ApiError(404, "Target user not found"));
        return res.status(404).json(new ApiResponse(404, "", "Target user not found"));
    }

    // Validate password strength (minimum 8 characters)
    if (newPassword.length < 8) {
        logger.error(new ApiError(400, "Password must be at least 8 characters long"));
        return res.status(400).json(new ApiResponse(400, "", "Password must be at least 8 characters long"));
    }

    // Hash the new password
    const hashedPassword = await hashPassword(newPassword);

    // Update the user's password
    // A Google account given a password by an admin genuinely has one now, so stop
    // reporting it as Google-only at login.
    targetUser.password = hashedPassword;
    targetUser.authProvider = 'password';
    await targetUser.save();

    logger.info(`Super admin ${adminId} updated password for user ${userId} (${targetUser.email})`);

    return res.status(200).json(new ApiResponse(200, {
        userId: targetUser._id,
        email: targetUser.email,
        firstName: targetUser.firstName,
        lastName: targetUser.lastName
    }, "User password updated successfully"));
});

// Sends a new sign-up code. The answer is the same whether or not the address has a pending sign-up (no account discovery),
// and never contains the code. One code a minute at most.
const resendOtp = asyncHandler(async (req, res) => {
    const { email } = req.body;
    const SENT = "If this email has a sign-up waiting for its code, a new code has been sent.";

    const user = await UserModel.findOne({ email });
    if (!user || user.isVerified !== false) {
        return res.status(200).json(new ApiResponse(200, "", SENT));
    }

    const wait = resendWaitSeconds(user);
    if (wait > 0) {
        return res.status(429).json(new ApiResponse(429, { retryAfterSeconds: wait }, `Please wait ${wait} seconds before asking for another code.`));
    }

    const otp = await issueOtp(user._id);
    const emailSent = await sendEmail(user.email, user.firstName, otp, null, { user });
    if (!emailSent) {
        return res.status(500).json(new ApiResponse(500, "", "Internal server error"));
    }

    return res.status(200).json(new ApiResponse(200, "", SENT));
});

/**
 * Check if the first analysis is done for the authenticated user
 * This endpoint is polled by the AnalysingAccount page to check when analysis completes
 */
const checkFirstAnalysisStatus = asyncHandler(async (req, res) => {
    const userId = req.userId;

    if (!userId) {
        logger.error(new ApiError(401, "User ID not found"));
        return res.status(401).json(new ApiResponse(401, "", "User ID not found"));
    }

    try {
        const status = await getFirstAnalysisStatus(userId);

        if (status === null) {
            logger.error(new ApiError(404, "User not found"));
            return res.status(404).json(new ApiResponse(404, "", "User not found"));
        }

        return res.status(200).json(new ApiResponse(200, {
            firstAnalysisDone: status
        }, status ? "Analysis complete" : "Analysis in progress"));

    } catch (error) {
        logger.error('Error checking first analysis status:', error);
        return res.status(500).json(new ApiResponse(500, "", "Error checking analysis status"));
    }
});

module.exports = {
    leaveClient,
    registerUser,
    registerAgencyClient,
    verifyUser,
    loginUser,
    profileUser,
    logoutUser,
    refreshAccessToken,
    updateProfilePic,
    updateDetails,
    updateUserPhone,
    switchAccount,
    setPreferredMarketplace,
    verifyEmailForPasswordReset,
    verifyResetPasswordCode,
    resetPassword,
    TrackIP,
    getIPTracking,
    googleLoginUser,
    googleRegisterUser,
    updateSubscriptionPlan,
    activateFreeTrial,
    checkTrialStatus,
    // Admin endpoints
    getAdminProfile,
    updateAdminProfile,
    updateAdminProfilePic,
    updateAdminPassword,
    getAdminClients,
    removeAdminClient,
    switchToClient,
    completeAgencySignup,
    getAdminBillingInfo,
    resendOtp,
    updateUserPassword,
    // Super Admin endpoints
    superAdminUpdateUserPassword,
    // Analysis status
    checkFirstAnalysisStatus
};
