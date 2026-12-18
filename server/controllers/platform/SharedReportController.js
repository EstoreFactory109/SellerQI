// GET /app/platform/internal/v1/data/documents/:id: a reader (BidBison or Refunzo) downloads a report file SellerQI shared
// (Services/Platform/SharedReports.js). The bearer token was signed for this one file and this one app; the body is gzipped TSV.
const SharedReports = require('../../Services/Platform/SharedReports.js');
const logger = require('../../utils/Logger.js');

const bearer = (req) => {
    const h = String(req.headers.authorization || '');
    return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
};

const downloadSharedReport = async (req, res) => {
    const id = String(req.params.id || '');
    const app = SharedReports.readerFor(bearer(req), id);
    if (!app) return res.status(401).json({ error: 'invalid_token' });
    const file = await SharedReports.find(id).catch(() => null);
    if (!file) return res.status(410).json({ error: 'gone' });
    res.set({ 'Content-Type': 'application/gzip', 'Content-Length': String(file.length), 'Cache-Control': 'no-store' });
    const stream = SharedReports.openDownload(id);
    stream.on('error', (err) => {
        logger.error(`[SharedReports] download ${id} for ${app} failed: ${err.message}`);
        if (!res.headersSent) res.status(500).end(); else res.destroy(err);
    });
    stream.pipe(res);
    logger.info(`[SharedReports] ${app} downloads ${id}`);
};

module.exports = { downloadSharedReport };
