const express=require('express');
const router=express.Router();
const {registerUser,registerAgencyClient,verifyUser,loginUser,profileUser,logoutUser,refreshAccessToken,updateProfilePic,updateDetails,updateUserPhone,switchAccount,setPreferredMarketplace,verifyEmailForPasswordReset,resetPassword,TrackIP,getIPTracking, googleLoginUser,googleRegisterUser, updateSubscriptionPlan, activateFreeTrial, checkTrialStatus, getAdminProfile, updateAdminProfile, updateAdminProfilePic, updateAdminPassword, getAdminClients, removeAdminClient, switchToClient, completeAgencySignup, getAdminBillingInfo, resendOtp, updateUserPassword, superAdminUpdateUserPassword, checkFirstAnalysisStatus, leaveClient}=require('../controllers/user-auth/UserController.js')
const registerValidate=require('../middlewares/validator/registerValidate.js')
const validateLogin =require('../middlewares/validator/LoginValidate.js');
const { validatePasswordResetEmail, validateResetPasswordCode, validateNewPassword, validateChangePassword } = require('../middlewares/validator/passwordResetValidate.js');
const { validateOtpResend } = require('../middlewares/validator/otpValidate.js');
const { validateUpdateDetails } = require('../middlewares/validator/updateDetailsValidate.js');
const { validateUpdatePhone } = require('../middlewares/validator/updatePhoneValidate.js');
const { validateGoogleIdToken } = require('../middlewares/validator/googleAuthValidate.js');
const { validateAgencyClientRegistration } = require('../middlewares/validator/agencyClientValidate.js');
const { validateAgencyAdminProfile } = require('../middlewares/validator/agencyAdminProfileValidate.js');
const { validateUpdateSubscriptionPlan } = require('../middlewares/validator/subscriptionValidate.js');
const auth=require('../middlewares/Auth/auth.js')
// The owner's own details (name, phone, photo, emails, password) - members can't change them.
const ownerOnly=require('../middlewares/Auth/ownerOnly.js')
const { refuseIfOtherSession } = require('../middlewares/Auth/singleSession.js');
const { getActiveSession } = require('../controllers/user-auth/SessionController.js');
const upload=require('../middlewares/multer/multer.js')
const {verifyResetPasswordCode}=require('../controllers/user-auth/UserController.js')
const { authRateLimiter, registerRateLimiter, passwordResetRateLimiter, otpRateLimiter } = require('../middlewares/rateLimiting.js');
const {
    listEmails,
    addEmail,
    verifyEmail,
    resendVerification,
    updateEmailPreference,
    removeEmail,
} = require('../controllers/user-auth/EmailAccountsController.js');



// Rate limiting applied to authentication endpoints
// The sign-up for both the eStore Factory pages and the React app.
router.post('/register', registerRateLimiter, registerValidate, registerUser);
// One session per browser: a seller login may replace a seller/agency session,
// but not stack on top of an admin or ESF one (see middlewares/Auth/singleSession.js).
const sellerLoginOnly = refuseIfOtherSession('user', 'agency');
router.get('/session', getActiveSession);
// The one sign-in page for everyone (sellers, agencies, the admin, eStore Factory staff): a new sign-in replaces whatever
// session the browser held (Services/User/sessionCookies.js), so no refuseIfOtherSession here.
router.post('/login', authRateLimiter, validateLogin, loginUser);
router.post('/verify-user', authRateLimiter, sellerLoginOnly, verifyUser);
router.get('/profile', auth, profileUser);
router.post('/refresh-token', refreshAccessToken); // No auth middleware - uses refresh token from cookie
router.get('/logout', logoutUser);
// Callers are split between GET and POST (TopNav, useAuth and the agency layout
// POST; the nav sections and onboarding pages GET). The POSTs were silently
// 404ing, so those logouts never reached the server to revoke the session.
router.post('/logout', logoutUser);
// Back from a client account an admin or staff member opened: only the client's cookies go (TopNav's switch-account buttons).
router.post('/leave-client', leaveClient);
router.put('/updateProfilePic', auth, ownerOnly, upload.single('avatar'), updateProfilePic);
router.put('/updateDetails', auth, ownerOnly, validateUpdateDetails, updateDetails);
router.put('/update-phone', auth, ownerOnly, validateUpdatePhone, updateUserPhone); // phone-collection modal
router.put('/update-password', auth, ownerOnly, passwordResetRateLimiter, validateChangePassword, updateUserPassword); // eStore Factory profile page
router.post('/switch-account', auth, switchAccount);
router.put('/preferences/marketplace', auth, setPreferredMarketplace); // per-page marketplace switcher
router.post('/verify-email-for-password-reset', passwordResetRateLimiter, validatePasswordResetEmail, verifyEmailForPasswordReset);
router.post('/verify-reset-password-code', passwordResetRateLimiter, validateResetPasswordCode, verifyResetPasswordCode);
router.post('/reset-password', passwordResetRateLimiter, validateNewPassword, resetPassword);
router.post('/track-ip', TrackIP);
router.post('/get-ip-tracking', getIPTracking);
router.put('/update-subscription-plan', auth, validateUpdateSubscriptionPlan, updateSubscriptionPlan); // New route
router.post('/activate-free-trial', auth, activateFreeTrial); // New route for free trial (no body params needed)
router.get('/check-trial-status', auth, checkTrialStatus); // New route for checking trial status
router.get('/check-first-analysis-status', auth, checkFirstAnalysisStatus); // Route to check if first analysis is complete


router.post('/google-login', authRateLimiter, validateGoogleIdToken, googleLoginUser);
router.post('/google-register', registerRateLimiter, validateGoogleIdToken, sellerLoginOnly, googleRegisterUser);
router.post('/register-agency-client', auth, validateAgencyClientRegistration, registerAgencyClient);

// ===== EMAIL ADDRESSES =====
// Multiple addresses per account, managed from the profile page.
// Added addresses are verified by code, then receive mail and can be used to
// sign in. Any address (including the primary) can be muted, but not the last one.
router.get('/emails', auth, listEmails);
router.post('/emails', auth, ownerOnly, otpRateLimiter, addEmail);
router.post('/emails/verify', auth, ownerOnly, verifyEmail);
router.post('/emails/resend', auth, ownerOnly, otpRateLimiter, resendVerification);
router.patch('/emails/preferences', auth, ownerOnly, updateEmailPreference);
router.delete('/emails', auth, ownerOnly, removeEmail);

// Admin routes
router.get('/admin/profile', auth, getAdminProfile);
router.put('/admin/profile', auth, ownerOnly, validateAgencyAdminProfile, updateAdminProfile);
router.put('/admin/profile-pic', auth, ownerOnly, upload.single('avatar'), updateAdminProfilePic);
router.put('/admin/update-password', auth, ownerOnly, updateAdminPassword);
router.get('/admin/clients', auth, getAdminClients);
router.delete('/admin/clients/:clientId', auth, removeAdminClient);
router.post('/admin/switch-to-client', auth, switchToClient);
router.post('/complete-agency-signup', auth, completeAgencySignup);
router.get('/admin/billing', auth, getAdminBillingInfo);
router.post('/resend-otp', otpRateLimiter, validateOtpResend, resendOtp);

// Super Admin routes
router.put('/super-admin/update-user-password', auth, superAdminUpdateUserPassword);

module.exports=router;