const { Router } = require('express');
const { OnboardingController } = require('../controllers/onboardingController.js');
const { requireAuth, requireAuthPage } = require('../middleware/authMiddleware.js');
const { asyncHandler } = require('../utils/asyncHandler.js');
const router = Router();
const controller = new OnboardingController();
router.get('/checklist', requireAuth, asyncHandler(controller.checklist));
router.get('/next', requireAuth, asyncHandler(controller.next));
router.post('/marketplaces', requireAuth, asyncHandler(controller.saveMarketplaces));
// Browser navigations: POST only (starting an OAuth flow changes state, so no GET), with silent session renewal.
router.post('/spapi/start', requireAuthPage, asyncHandler(controller.startSpApi));
router.post('/ads/start', requireAuthPage, asyncHandler(controller.startAds));
router.get('/oauth/callback', requireAuthPage, asyncHandler(controller.oauthCallback));
router.get('/profiles', requireAuth, asyncHandler(controller.profiles));
router.post('/profiles', requireAuth, asyncHandler(controller.saveProfile));

module.exports = router;
