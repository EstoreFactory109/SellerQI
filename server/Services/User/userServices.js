const UserModel = require('../../models/user-auth/userModel.js');
const SellerCentralModel = require('../../models/user-auth/sellerCentralModel.js');
const { ApiError } = require("../../utils/ApiError.js");
const { hashPassword } = require("../../utils/HashPassword.js");
const logger = require("../../utils/Logger.js");
const { findUserByAnyEmail, normalizeEmail } = require("./emailAccounts.js");
const { randomUUID } = require("crypto");
const { checkOtp } = require("./OtpService.js");


/**
 * Creates a SellerQI user. `otpFields` is what OtpService.newOtp() returns in `fields` (the hashed code and its expiry).
 * Plan fields default to the free PRO plan (eStore Factory sign-ups send none; the React sign-up sends its own).
 */
const createUser = async ({
    firstname, lastname, phone, whatsapp, email, password, otpFields,
    allTermsAndConditionsAgreed, packageType = 'PRO', isInTrialPeriod = false, subscriptionStatus = 'active',
    trialEndsDate = null, agencyName = null,
}) => {
    if (!firstname || !lastname || !phone || !email || !password || !otpFields) {
        logger.error(new ApiError(400, "Details and credentials are missing"));
        return false;
    }

    // If user is in trial period, trialEndsDate is required
    if (isInTrialPeriod === true && !trialEndsDate) {
        logger.error(new ApiError(400, "Trial end date is required for trial users"));
        return false;
    }

    // Agency name is required for AGENCY package type
    if (packageType === 'AGENCY' && !agencyName) {
        logger.error(new ApiError(400, "Agency name is required for AGENCY package"));
        return false;
    }

    if (allTermsAndConditionsAgreed !== true) {
        logger.error(new ApiError(400, "Terms and conditions agreement is required"));
        return false;
    }

    try {
        const hashedPassword = await hashPassword(password);
        const userData = {
            firstName: firstname,
            lastName: lastname,
            phone: phone,
            whatsapp: whatsapp || phone,
            email: email,
            password: hashedPassword,
            ...otpFields,
            allTermsAndConditionsAgreed: true,
            packageType: packageType,
            isInTrialPeriod: isInTrialPeriod,
            subscriptionStatus: subscriptionStatus,
            // The person's id across eStore Factory and its apps (the subject of the shared sign-in).
            sfUserId: randomUUID(),
        };

        // Only set trialEndsDate if it's provided (for trial users)
        if (trialEndsDate) {
            userData.trialEndsDate = trialEndsDate;
        }

        // Set agencyName for AGENCY package users
        if (agencyName) {
            userData.agencyName = agencyName;
        }

        const user = new UserModel(userData);
        return await user.save();
    } catch (error) {
        logger.error(`Error in registering user: ${error}`);
        // Passed on so the sign-up can tell the user what to change (controllers/user-auth/UserController.js registerUser).
        throw error;
    }
}

/**
 * Look a user up by ANY of their addresses - primary, or a verified additional
 * one. Sign-in, duplicate checks and password recovery all go through here, so
 * every address a user has proved they own behaves the same way.
 */
const getUserByEmail =async(email)=>{
    
    if(!email){
        logger.error(new ApiError(404,"Email is missing"));
        return false;
    }
    return await findUserByAnyEmail(email, { withPassword: true });

    
}

const getUserById =async(id)=>{
    if(!id){
        logger.error(new ApiError(404,"Id is missing"));
        return false;
    }
    const user=await UserModel.findOne({_id:id}).select("firstName lastName phone whatsapp email profilePic packageType subscriptionStatus isInTrialPeriod trialEndsDate accessType servedTrial agencyName agencyId isAgencyClient isEsfClient fixItHistory esfAccessSharedAt needsPhoneUpdate phoneUpdateReason isVerified");
    if(!user){
        logger.error(new ApiError(404,"User not found"));
        return false;
    }

    // Fetch seller central data for this user
    const sellerCentral = await SellerCentralModel.findOne({ User: id });

    const userData = {
        userId:user._id,
        firstName : user.firstName,
        lastName : user.lastName ,
        phone:user.phone ,
        whatsapp:user.whatsapp ,
        email:user.email ,
        profilePic:user.profilePic,
        packageType: user.packageType,
        subscriptionStatus: user.subscriptionStatus,
        isInTrialPeriod: user.isInTrialPeriod,
        trialEndsDate: user.trialEndsDate,
        accessType: user.accessType,
        servedTrial: user.servedTrial,
        isVerified: user.isVerified,
        agencyName: user.agencyName || null,
        agencyId: user.agencyId || null,
        isAgencyClient: user.isAgencyClient || false,
        // Drives the ESF-only pages in the client's sidebar
        isEsfClient: user.isEsfClient || false,
        // A past Fix it buyer keeps the Status page (what the team did) as a normal seller.
        fixItHistory: user.fixItHistory || false,
        // Null until a Fix it buyer says they shared Seller Central access with ESF: drives
        // the access guide after payment and the reminder banner.
        esfAccessSharedAt: user.esfAccessSharedAt || null,
        // Drives the phone-collection modal on the frontend
        needsPhoneUpdate: user.needsPhoneUpdate || false,
        phoneUpdateReason: user.phoneUpdateReason || null,
        // Brand lives at the root of the Seller document (not on sellerAccount[]).
        // It has to ship with the profile: the nav/sidebar read state.Auth.user.brand,
        // and without this the only source is the secondary /api/pagewise/navbar call,
        // which is 300s-cached and skipped entirely when a user is redirected to
        // onboarding - so the UI fell back to the 'Your Brand' placeholder.
        brand: sellerCentral?.brand || null,
        // Include sellerCentral data for SP-API and Ads connection check
        sellerCentral: sellerCentral ? {
            sellerAccount: (sellerCentral.sellerAccount || []).map(account => ({
                country: account.country,
                region: account.region,
                selling_partner_id: account.selling_partner_id,
                spiRefreshToken: account.spiRefreshToken ? 'connected' : null, // Don't expose actual token, just indicate if connected
                adsRefreshToken: account.adsRefreshToken ? 'connected' : null // Don't expose actual token, just indicate if connected
            }))
        } : null
    };
    
    // Debug logging
    console.log('=== BACKEND getUserById DEBUG ===');
    console.log('Raw user from DB:', {
        packageType: user.packageType,
        subscriptionStatus: user.subscriptionStatus,
        isInTrialPeriod: user.isInTrialPeriod,
        trialEndsDate: user.trialEndsDate,
        email: user.email
    });
    console.log('sellerCentral found:', !!sellerCentral);
    if (sellerCentral) {
        console.log('sellerAccount count:', sellerCentral.sellerAccount?.length || 0);
        console.log('Has spiRefreshToken:', sellerCentral.sellerAccount?.some(acc => acc.spiRefreshToken && acc.spiRefreshToken.trim() !== ''));
    }
    console.log('Returned userData:', userData);
    
    return userData;
}


// Checks the sign-up code (OtpService: hashed, 10 minutes, 5 tries) and marks the user verified.
// Returns { ok: true, user } or { ok: false, reason }.
const verify=async(email,otp)=>{
    if(!email || !otp){
        return { ok: false, reason: 'invalid' };
    }
    try {
        return await checkOtp(email, otp);
    } catch (error) {
        logger.error(`Error in verifying user: ${error}`);
        return { ok: false, reason: 'invalid' };
    }
}

const updateInfo=async(userId,firstName,lastName,phone,whatsapp,email)=>{
    if(!userId){
        logger.error(new ApiError(404,"User id is missing"));
        return false;
    }

    try {
        const getUser=await UserModel.findById(userId).select("firstname lastname phone whatsapp email");
        if(!getUser){
            logger.error(new ApiError(404,"User not found"));
            return false;
        }

        getUser.firstName=firstName;
        getUser.lastName=lastName;
        getUser.phone=phone;
        getUser.whatsapp=whatsapp;
        getUser.email=email;
        await getUser.save();

        return {
           firstName: getUser.firstName,
           lastName:getUser.lastName,
           phone:getUser.phone,
           whatsapp:getUser.whatsapp,
           email:getUser.email
        };
    } catch (error) {
        logger.error(`Error in updating user info: ${error}`);
        return false;
    }
}

const updatePassword = async (email, newPassword) => {
    if (!email || !newPassword) {
        logger.error(new ApiError(400, "Email or password is missing"));
        return false;
    }

    try {
        // Match any of the user's addresses - a reset started from a secondary
        // address must still find (and update) the right account.
        const user = await findUserByAnyEmail(email);
        
        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return false;
        }

        // Hash the new password
        const hashedPassword = await hashPassword(newPassword);
        
        // Update the password and clear the reset code
        user.password = hashedPassword;
        user.resetPasswordCode = null;
        // Completing a reset means the account really does have a password now —
        // reachable for a Google account only via a code issued before resets were
        // gated, but the stored provider should still match reality.
        user.authProvider = 'password';
        // A new password ends every signed-in device (whoever had the old one is out too).
        user.refreshTokens = [];

        await user.save();
        
        return true;
    } catch (error) {
        logger.error(`Error in updating password: ${error}`);
        return false;
    }
}

/**
 * Mark first analysis as done for a user
 * This is called after the integration worker successfully completes
 * and sends the analysis ready email
 * @param {string} userId - The user ID
 * @returns {Promise<boolean>} - Returns true if successful, false otherwise
 */
const markFirstAnalysisDone = async (userId) => {
    if (!userId) {
        logger.error(new ApiError(400, "User ID is missing"));
        return false;
    }

    try {
        const user = await UserModel.findById(userId);
        
        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return false;
        }

        // Only update if not already done (to avoid unnecessary writes)
        if (!user.FirstAnalysisDone) {
            user.FirstAnalysisDone = true;
            await user.save();
            logger.info(`FirstAnalysisDone marked as true for user ${userId}`);
        }
        
        return true;
    } catch (error) {
        logger.error(`Error in marking first analysis done: ${error}`);
        return false;
    }
}

/**
 * Get the FirstAnalysisDone status for a user
 * @param {string} userId - The user ID
 * @returns {Promise<boolean|null>} - Returns the status or null if user not found
 */
const getFirstAnalysisStatus = async (userId) => {
    if (!userId) {
        logger.error(new ApiError(400, "User ID is missing"));
        return null;
    }

    try {
        const user = await UserModel.findById(userId).select("FirstAnalysisDone");
        
        if (!user) {
            logger.error(new ApiError(404, "User not found"));
            return null;
        }
        
        return user.FirstAnalysisDone;
    } catch (error) {
        logger.error(`Error in getting first analysis status: ${error}`);
        return null;
    }
}

module.exports = { createUser, getUserByEmail, verify, getUserById, updateInfo, updatePassword, markFirstAnalysisDone, getFirstAnalysisStatus }

