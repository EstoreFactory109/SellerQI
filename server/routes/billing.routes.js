/**
 * /app/billing: eStore Factory billing for the pages on access.estorefactory.com (all products:
 * Fix it, BidBison, Refunzo). Every route needs the signed-in seller. The Stripe webhook is
 * SellerQI's own (/app/stripe/webhook), which hands eStore Factory's events to Services/Billing.
 */
const express = require('express');
const auth = require('../middlewares/Auth/auth');
const { paymentRateLimiter } = require('../middlewares/rateLimiting.js');
const c = require('../controllers/billing/BillingController.js');

const router = express.Router();

router.get('/overview', auth, c.getOverview);
router.get('/invoices/:id', auth, c.downloadInvoice);

// The saved card: one per person, for every product.
router.get('/payment-method', auth, c.getPaymentMethod);
router.post('/setup-intent', auth, paymentRateLimiter, c.startCardSetup);
router.post('/setup-intent/verify', auth, paymentRateLimiter, c.confirmCardSetup);

// BidBison plans.
router.get('/bidbison/plans', auth, c.bidbisonPlans);
router.get('/bidbison/details', auth, c.bidbisonDetails);
router.post('/bidbison/subscribe', auth, paymentRateLimiter, c.bidbisonSubscribe);
router.post('/bidbison/change-plan', auth, paymentRateLimiter, c.bidbisonChangePlan);
router.post('/bidbison/cancel', auth, paymentRateLimiter, c.bidbisonCancel);
router.post('/bidbison/reactivate', auth, paymentRateLimiter, c.bidbisonReactivate);

module.exports = router;
