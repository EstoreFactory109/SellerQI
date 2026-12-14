const express = require('express');
const router = express.Router();

// Import controllers
const {
    createCheckoutSession,
    handlePaymentSuccess,
    getSubscription,
    cancelSubscription,
    reactivateSubscription,
    getPaymentHistory,
    getInvoiceDownloadUrl,
    getSubscriptionConfig
} = require('../controllers/payments/StripeController');

const {
    createFixItCheckout,
    confirmFixItPurchase,
    getFixItAvailability,
    getFixItSubscriptions,
    cancelFixItSubscription,
    resumeFixItSubscription,
    fixItBillingPortal,
    markEsfAccessShared,
} = require('../controllers/payments/FixItController');

const {
    handleWebhook,
    testWebhook
} = require('../controllers/payments/StripeWebhookController');

// Import middleware
const auth = require('../middlewares/Auth/auth');
const { getLocationOptional } = require('../middlewares/Auth/getLocation.js');
const { selfServeClosed, selfServeClosedUnlessEsf } = require('../middlewares/Auth/selfServeClosed.js');
const { validateCheckoutSession } = require('../middlewares/validator/paymentValidate.js');

// Webhook routes (no auth required, Stripe handles verification via signature)
router.post('/webhook', handleWebhook);

// Test webhook endpoint - restrict in production
router.get('/webhook/test', (req, res, next) => {
    if (process.env.NODE_ENV === 'production') {
        return res.status(404).json({ message: 'Not found' });
    }
    next();
}, testWebhook);

// Subscription management routes (auth required)
router.post('/create-checkout-session', auth, selfServeClosed('purchase'), validateCheckoutSession, createCheckoutSession);
router.get('/payment-success', auth, handlePaymentSuccess);
router.get('/subscription', auth, getSubscription);
router.post('/cancel-subscription', auth, cancelSubscription);
router.post('/reactivate-subscription', auth, reactivateSubscription);
router.get('/payment-history', auth, getPaymentHistory);
router.get('/invoice-download', auth, getInvoiceDownloadUrl);

// "Fix it" packages (Tasks page): one-time payments, separate from the subscription above.
// The marketplace the seller is looking at is whose tasks the team works on, and each package
// is sold per marketplace.
router.post('/fix-it/checkout', auth, selfServeClosedUnlessEsf('purchase'), getLocationOptional, createFixItCheckout);
router.get('/fix-it/availability', auth, getLocationOptional, getFixItAvailability);
router.get('/fix-it/confirm', auth, confirmFixItPurchase);
router.get('/fix-it/subscriptions', auth, getFixItSubscriptions);
router.post('/fix-it/subscriptions/:id/cancel', auth, cancelFixItSubscription);
router.post('/fix-it/subscriptions/:id/resume', auth, resumeFixItSubscription);
router.post('/fix-it/subscriptions/:id/portal', auth, fixItBillingPortal);
// The "Completed" button on the Seller Central access guide (/fix-it/share-access).
router.post('/fix-it/esf-access', auth, markEsfAccessShared);

// Configuration routes (no auth required for config)
router.get('/config', getSubscriptionConfig);

module.exports = router; 