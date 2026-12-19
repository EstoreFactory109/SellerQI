// /app/platform: what BidBison and Refunzo call on eStore Factory (their ESF_BASE_URL is https://<dashboard>/app/platform).
const express = require('express');
const router = express.Router();
const { jwks, refresh, logout } = require('../controllers/platform/PlatformAuthController.js');
const { token, refunzoUsage, refunzoState } = require('../controllers/platform/PlatformServiceController.js');
const { requireServiceCaller } = require('../middlewares/Auth/serviceCaller.js');
const { serviceTokenRateLimiter } = require('../middlewares/rateLimiting.js');

router.get('/.well-known/jwks.json', jwks);
// Called every 15 minutes by every open BidBison/Refunzo tab, so not on the sign-in rate limit; it needs a valid refresh cookie.
router.post('/auth/refresh', refresh);
router.post('/auth/logout', logout);
router.get('/auth/logout', logout);

// The other products' backends: their service login, then the internal API with the token they got.
router.post('/oauth/token', serviceTokenRateLimiter, express.urlencoded({ extended: false, limit: '10kb' }), token());
router.post('/internal/v1/billing/refunzo/usage', requireServiceCaller('refunzo', 'usage:write'), refunzoUsage);
router.get('/internal/v1/billing/refunzo/state', requireServiceCaller('refunzo', 'billing:read'), refunzoState);
// Central fetch: a reader downloads a report file SellerQI shared (token signed for that file only).
// Central fetch: Refunzo announces a ledger / reimbursement report it finished, for SellerQI to read instead of asking Amazon.
router.post('/internal/v1/data/reports', requireServiceCaller('refunzo', 'data:write'), require('../controllers/platform/SharedReportController.js').receiveAppReport);
router.get('/internal/v1/data/documents/:id', require('../controllers/platform/SharedReportController.js').downloadSharedReport);

module.exports = router;
