const { Router } = require('express');
const { AccountController } = require('../controllers/accountController.js');
const { requireAuth } = require('../middleware/authMiddleware.js');
const { asyncHandler } = require('../utils/asyncHandler.js');
const router = Router();
const controller = new AccountController();
router.put('/profile', requireAuth, asyncHandler(controller.updateProfile));
router.get('/subscriptions', requireAuth, asyncHandler(controller.subscriptions));
router.get('/billing', requireAuth, asyncHandler(controller.billing));
router.get('/amazon', requireAuth, asyncHandler(controller.amazon));
router.get('/invoices/:id/download', requireAuth, asyncHandler(controller.invoice));
router.get('/apps', requireAuth, asyncHandler(controller.apps));
// Registered before /apps/:app/status. Is SellerQI's first analysis done ({ state: admin | unavailable | provisioning | analysing | ready }).
router.get('/apps/sellerqi/analysis', requireAuth, asyncHandler(controller.sellerqiAnalysis));
router.get('/apps/:app/status', requireAuth, asyncHandler(controller.appStatus));
// Launch an app (or, with {"admin": true}, its admin panel; admins only). Answers with the URL to open.
router.post('/apps/:app/launch', requireAuth, asyncHandler(controller.launch));

module.exports = router;
