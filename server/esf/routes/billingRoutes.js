const { Router } = require('express');
const { BillingController } = require('../controllers/billingController.js');
const { requireAuth } = require('../middleware/authMiddleware.js');
const { rateLimit } = require('../middleware/rateLimit.js');
const { asyncHandler } = require('../utils/asyncHandler.js');
const router = Router();
const controller = new BillingController();
const readLimit = rateLimit({ windowMs: 60 * 1000, max: 60, keyFrom: (req) => req.userId || req.ip || 'anon' });
const writeLimit = rateLimit({ windowMs: 60 * 1000, max: 12, keyFrom: (req) => req.userId || req.ip || 'anon' });
// The saved card: one per person, for every app. Saving it charges nothing (a Stripe SetupIntent).
router.get('/payment-method', requireAuth, readLimit, asyncHandler(controller.paymentMethod));
router.post('/setup-intent', requireAuth, writeLimit, asyncHandler(controller.startCardSetup));
router.post('/setup-intent/verify', requireAuth, writeLimit, asyncHandler(controller.confirmCardSetup));
// BidBison only. (The Stripe webhook is mounted separately in index.ts, before the JSON body parser.)
router.get('/bidbison/plans', requireAuth, readLimit, asyncHandler(controller.plans));
router.get('/bidbison/details', requireAuth, readLimit, asyncHandler(controller.details));
router.get('/bidbison/checkout/verify', requireAuth, readLimit, asyncHandler(controller.verify));
// Starts the plan on the card saved on the card page (the plans page uses this; /checkout is the older Stripe-page route).
router.post('/bidbison/subscribe', requireAuth, writeLimit, asyncHandler(controller.subscribe));
router.post('/bidbison/checkout', requireAuth, writeLimit, asyncHandler(controller.checkout));
router.post('/bidbison/card-session', requireAuth, writeLimit, asyncHandler(controller.cardSession));
router.post('/bidbison/change-plan', requireAuth, writeLimit, asyncHandler(controller.changePlan));
router.post('/bidbison/cancel', requireAuth, writeLimit, asyncHandler(controller.cancel));
router.post('/bidbison/reactivate', requireAuth, writeLimit, asyncHandler(controller.reactivate));

module.exports = router;
