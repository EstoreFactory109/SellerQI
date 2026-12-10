const express = require('express');
const router = express.Router();
const auth = require('../middlewares/Auth/auth.js');
const { getLocation } = require('../middlewares/Auth/getLocation.js');
const { startExport, listExports, getExport, downloadExport } = require('../controllers/exports/ExportController.js');

// Mounted in api/app.js behind esfPageGuard + memberPageGuard. Those read the request path, so the two
// "start" routes carry the page they belong to (/api/exports/your-products, /api/exports/tasks); reading
// and downloading an export is only ever the seller's own and needs no page.

// Start a build. The marketplace comes from the seller's current selection (getLocation).
router.post('/:kind(your-products|tasks)', auth, getLocation, startExport);

// The seller's exports from the last hour, for the tray (also what survives a reload).
router.get('/', auth, listExports);
router.get('/:id', auth, getExport);
router.get('/:id/download', auth, downloadExport);

module.exports = router;
