// /app/apps: opening BidBison, Refunzo and the dashboard from the eStore Factory services page.
const express = require('express');
const auth = require('../middlewares/Auth/auth.js');
const superAdminAuth = require('../middlewares/Auth/superAdminAuth.js');
const { launch, status } = require('../controllers/platform/AppsController.js');

const router = express.Router();

// A seller's session (IBEXAccessToken), else the admin's (SuperAdminToken, super admins only): the admin page opens the
// apps' admin sides with the admin session alone, which has no seller cookie.
const sellerOrAdmin = (req, res, next) => {
    if (req.cookies?.IBEXAccessToken || !req.cookies?.SuperAdminToken) return auth(req, res, next);
    return superAdminAuth(req, res, () => { req.userId = req.SuperAdminId; next(); });
};

router.get('/:app/status', auth, status);
// Launch an app (or, with {"admin": true}, its admin side; admins only). Answers with the URL to open.
router.post('/:app/launch', sellerOrAdmin, launch);

module.exports = router;
