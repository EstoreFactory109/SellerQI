/**
 * SellerQI's internal API, called only by eStore Factory's background worker (never a browser):
 *
 *   GET  /internal/v1/ping                 is the integration set up (and is the token good)
 *   POST /internal/v1/accounts             provision the person's account + Amazon, start the first fetch
 *   GET  /internal/v1/accounts/:sfUserId/analysis  is the first analysis done (+ each marketplace's fetch);
 *                                          404 ESF_NOT_PROVISIONED while the account push has not landed
 *   POST /internal/v1/fixit/purchases      a Fix it period eStore Factory charged (or its refund)
 *   POST /internal/v1/fixit/subscriptions  a Fix it subscription's state
 *
 * Every call carries eStore Factory's signed service token (RS256, audience 'sellerqi', 5 minutes)
 * with the scope the route names. Messages may arrive more than once: every handler is idempotent.
 * Answers: 2xx done, 4xx never retried (eStore Factory parks it for a person to look at), 5xx retried.
 * Mounted before the app-wide 16 KB JSON parser, with its own (Amazon tokens make bodies larger).
 */
const express = require('express');
const { requireService } = require('../Services/Esf/EsfPlatform.js');
const { provisionAccount } = require('../Services/Esf/EsfProvisioning.js');
const { analysisFor } = require('../Services/Esf/EsfAnalysis.js');
const FixItEsfBilling = require('../Services/Stripe/FixItEsfBilling.js');
const { ApiError } = require('../utils/ApiError.js');
const logger = require('../utils/Logger.js');

const router = express.Router();
router.use(express.json({ limit: '256kb' }));
router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

const handle = (fn) => async (req, res) => {
    try {
        res.status(200).json({ data: await fn(req) });
    } catch (error) {
        const status = error instanceof ApiError ? error.statusCode : 500;
        if (status >= 500) logger.error(`[ESF internal] ${req.method} ${req.path} failed: ${error.message}`);
        else logger.warn(`[ESF internal] ${req.method} ${req.path} refused (${status}): ${error.message}`);
        res.status(status).json({ error: status >= 500 ? 'Internal error' : error.message });
    }
};

router.get('/ping', requireService(), (req, res) => res.json({ data: { app: 'sellerqi', ok: true } }));
router.post('/accounts', requireService('accounts:write'), handle((req) => provisionAccount(req.body)));
router.get('/accounts/:sfUserId/analysis', requireService('accounts:read'), handle((req) => analysisFor(req.params.sfUserId)));
router.post('/fixit/purchases', requireService('billing:write'), handle((req) => FixItEsfBilling.applyPurchase(req.body?.sfUserId, req.body?.purchase)));
router.post('/fixit/subscriptions', requireService('billing:write'), handle((req) => FixItEsfBilling.applySubscription(req.body?.sfUserId, req.body?.subscription)));

// A body that is not JSON, or too large: the caller's fault, never retried.
router.use((error, req, res, next) => {
    if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
        return res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'Bad request body' });
    }
    return next(error);
});

module.exports = router;
