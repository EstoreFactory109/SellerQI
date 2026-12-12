// /app/platform: what BidBison and Refunzo call on eStore Factory (their ESF_BASE_URL is https://<dashboard>/app/platform).
const express = require('express');
const router = express.Router();
const { jwks, refresh, logout } = require('../controllers/platform/PlatformAuthController.js');

router.get('/.well-known/jwks.json', jwks);
// Called every 15 minutes by every open BidBison/Refunzo tab, so not on the sign-in rate limit; it needs a valid refresh cookie.
router.post('/auth/refresh', refresh);
router.post('/auth/logout', logout);
router.get('/auth/logout', logout);

module.exports = router;
