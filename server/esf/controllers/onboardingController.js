const { ZodError } = require('zod');
const { env } = require('../config/env.js');
const { OnboardingService } = require('../services/onboardingService.js');
const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
const userIdOrThrow = (req) => {
    if (!req.userId)
        throw new HttpError(401, 'Unauthorized');
    return req.userId;
};
// Safe to show the person: our own messages and validation problems. Anything else is logged and replaced.
const reasonFrom = (error, fallback) => {
    if (error instanceof HttpError) {
        logger.warn('Amazon connection step rejected', { reason: error.message });
        return error.message;
    }
    if (error instanceof ZodError) {
        logger.warn('Amazon connection step had invalid input', { reason: error.issues.map((i) => `${i.path.join('.')}(${i.code})`).join(', ') });
        return error.issues[0]?.message || 'Invalid request.';
    }
    logger.error(fallback, error);
    return fallback;
};
const failureRedirect = (res, reason) => {
    reason = String(reason);
    const url = new URL(env.onboardingFailureRedirect);
    url.searchParams.set('reason', reason.slice(0, 200));
    res.redirect(url.toString());
};
class OnboardingController {
    constructor(onboarding = new OnboardingService()) {
        this.checklist = async (req, res) => {
            res.status(200).json(await onboarding.checklist(userIdOrThrow(req)));
        };
        // Where to send the seller after sign-in (the first onboarding step they have not finished).
        this.next = async (req, res) => {
            res.status(200).json({ next: await onboarding.nextStep(userIdOrThrow(req)) });
        };
        // Selection step: JSON in, JSON out (errors go through errorMiddleware as per-field messages). Never talks to Amazon.
        this.saveMarketplaces = async (req, res) => {
            res.status(200).json(await onboarding.saveSelection(userIdOrThrow(req), req.body));
        };
        // Browser form posts: on failure, go back to the page with a message instead of showing raw JSON.
        this.startSpApi = async (req, res) => {
            try {
                res.redirect(await onboarding.startSpApi(userIdOrThrow(req), { ...req.query, ...req.body }));
            }
            catch (error) {
                failureRedirect(res, reasonFrom(error, 'Could not start the Amazon connection. Please try again.'));
            }
        };
        this.startAds = async (req, res) => {
            try {
                res.redirect(await onboarding.startAds(userIdOrThrow(req), { ...req.query, ...req.body }));
            }
            catch (error) {
                failureRedirect(res, reasonFrom(error, 'Could not start the Amazon Ads connection. Please try again.'));
            }
        };
        // requireAuthPage guarantees req.userId here (it renews an expired session or redirects to sign-in).
        this.oauthCallback = async (req, res) => {
            try {
                const state = String(req.query.state || '');
                // Seller Central answers with spapi_oauth_code (and the seller's id), Amazon Ads with code.
                const kind = req.query.spapi_oauth_code ? 'spapi' : 'ads';
                const code = String(req.query.spapi_oauth_code || req.query.code || '');
                const sellingPartnerId = req.query.selling_partner_id ? String(req.query.selling_partner_id) : null;
                if (req.query.error)
                    throw new HttpError(400, 'The Amazon connection was cancelled. Please try again.');
                if (!state || !code)
                    throw new HttpError(400, 'Amazon did not return a valid authorization response.');
                const result = await onboarding.handleOAuthCallback({ userId: userIdOrThrow(req), state, code, kind, sellingPartnerId });
                // Both land back on the connect page: with several marketplaces and regions it is the hub, and it links to profile choice.
                res.redirect(onboarding.successRedirect({ country: result.country, region: result.region, [result.kind]: 'connected' }));
            }
            catch (error) {
                failureRedirect(res, reasonFrom(error, 'Amazon connection failed. Please try again.'));
            }
        };
        this.profiles = async (req, res) => {
            res.status(200).json({ profiles: await onboarding.profiles(userIdOrThrow(req), req.query) });
        };
        this.saveProfile = async (req, res) => {
            res.status(200).json(await onboarding.saveProfile(userIdOrThrow(req), req.body));
        };
    }
}

module.exports = { OnboardingController };
