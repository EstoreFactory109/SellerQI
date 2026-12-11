const { randomBytes } = require('crypto');
const { env } = require('../config/env.js');
const { AuthService } = require('../services/authService.js');
const { startSellerqiSession, endSellerqiSession } = require('../auth/sellerqiSession.js');
const { landingPath } = require('../services/landing.js');
const { clearGoogleOAuthCookies, clearSessionCookies, readRefreshToken, setGoogleOAuthCookies, setSessionCookies } = require('../utils/cookies.js');
const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
const auth = new AuthService();
const { UserRepository } = require('../repositories/userRepository.js');
const users = new UserRepository();
// What the browser gets about the person (never SellerQI's internal id).
const publicOf = ({ sellerqiUserId: _internal, ...user }) => user;
const metaFrom = (req) => ({
    userAgent: req.get('user-agent'),
    ipAddress: req.ip
});
class AuthController {
    constructor() {
        this.register = async (req, res) => {
            const result = await auth.register(req.body);
            res.status(201).json(result);
        };
        this.verifyOtp = async (req, res) => {
            const result = await auth.verifyOtp(req.body, metaFrom(req));
            setSessionCookies(res, result, req);
            await startSellerqiSession(res, result.user);
            res.status(200).json({ accessToken: result.accessToken, user: publicOf(result.user), next: await landingPath(result.user.id) });
        };
        this.resendOtp = async (req, res) => {
            const result = await auth.resendOtp(req.body);
            res.status(200).json(result);
        };
        this.login = async (req, res) => {
            const result = await auth.login(req.body, metaFrom(req));
            setSessionCookies(res, result, req);
            await startSellerqiSession(res, result.user);
            res.status(200).json({ accessToken: result.accessToken, user: publicOf(result.user), next: await landingPath(result.user.id) });
        };
        this.googleStart = async (req, res) => {
            const input = { ...req.query, ...req.body };
            const data = auth.validateGoogleStart(input);
            const state = randomBytes(24).toString('hex');
            setGoogleOAuthCookies(res, state, data.phone);
            res.redirect(auth.getGoogleAuthorizationUrl(state));
        };
        this.googleCallback = async (req, res) => {
            const failWith = (reason) => {
                clearGoogleOAuthCookies(res);
                const failureUrl = new URL(env.googleAuthFailureRedirect);
                failureUrl.searchParams.set('reason', reason.slice(0, 200));
                res.redirect(failureUrl.toString());
            };
            const { code, state, error } = req.query;
            if (error) {
                failWith(String(error));
                return;
            }
            try {
                if (!code || !state || state !== req.cookies?.googleOAuthState)
                    throw new HttpError(400, 'Invalid Google OAuth state.');
                const phone = req.cookies?.googleSignupPhone;
                if (!phone)
                    throw new HttpError(400, 'Phone number is required before Google signup.');
                const result = await auth.googleCallback(String(code), String(phone), metaFrom(req));
                clearGoogleOAuthCookies(res);
                setSessionCookies(res, result, req);
                await startSellerqiSession(res, result.user);
                // Session cookies are already set; never put tokens in the URL (history, logs, extensions).
                // Resume where the seller stopped (or the dashboard once set up).
                res.redirect(new URL(await landingPath(result.user.id), env.portalOrigin).toString());
            }
            catch (err) {
                if (err instanceof HttpError)
                    logger.warn('Google sign-in rejected', { reason: err.message });
                else
                    logger.error('Google sign-in failed', err);
                failWith(err instanceof HttpError ? err.message : 'Google sign-in failed. Please try again.');
            }
        };
        // The dashboard's way back in when only its own (SellerQI) session has lapsed: the eStore Factory session (renewed here
        // by requireAuthPage, or else sign-in) starts a new SellerQI session, then on to the dashboard, or to the onboarding step
        // the person has not finished. A top-level visit to this host, so the refresh cookie (this host only) is sent.
        this.dashboard = async (req, res) => {
            const user = await users.findById(req.userId);
            if (!user) {
                res.redirect(env.signInRedirect);
                return;
            }
            await startSellerqiSession(res, user);
            const next = user.role === 'admin' ? env.dashboardAdminUrl : await landingPath(user.id);
            res.redirect(new URL(next, env.portalOrigin).toString());
        };
        this.refresh = async (req, res) => {
            const result = await auth.refresh(readRefreshToken(req), metaFrom(req));
            setSessionCookies(res, result, req);
            res.status(200).json({ accessToken: result.accessToken, user: publicOf(result.user) });
        };
        this.forgotPassword = async (req, res) => {
            res.status(200).json(await auth.forgotPassword(req.body, metaFrom(req)));
        };
        this.resetPassword = async (req, res) => {
            res.status(200).json(await auth.resetPassword(req.body, metaFrom(req)));
        };
        this.logout = async (req, res) => {
            const result = await auth.logout(readRefreshToken(req));
            clearSessionCookies(res);
            await endSellerqiSession(req, res);
            res.status(200).json(result);
        };
        // Signing out from the dashboard: SellerQI's sign-in page sends the browser here (a top-level visit, so this host's refresh
        // cookie comes along) to end the eStore Factory session too, then on to sign-in.
        this.signOut = async (req, res) => {
            await auth.logout(readRefreshToken(req)).catch((error) => logger.error('Could not end the eStore Factory session', error));
            clearSessionCookies(res);
            await endSellerqiSession(req, res);
            res.redirect('/sign-in/');
        };
        this.me = async (req, res) => {
            if (!req.userId) {
                res.status(401).json({ error: 'Unauthorized' });
                return;
            }
            const result = await auth.getMe(req.userId);
            res.status(200).json(result);
        };
    }
}

module.exports = { AuthController };
