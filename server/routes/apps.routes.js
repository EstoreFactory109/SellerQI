// /app/apps: opening BidBison, Refunzo and the dashboard from the eStore Factory services page.
const express = require('express');
const auth = require('../middlewares/Auth/auth.js');
const { launch, status } = require('../controllers/platform/AppsController.js');

const router = express.Router();

router.get('/:app/status', auth, status);
// Launch an app (or, with {"admin": true}, its admin side; admins only). Answers with the URL to open.
router.post('/:app/launch', auth, launch);

module.exports = router;
