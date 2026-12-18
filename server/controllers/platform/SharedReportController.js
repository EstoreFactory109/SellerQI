// GET /app/platform/internal/v1/data/documents/:id: a reader (BidBison or Refunzo) downloads a report file SellerQI shared
// (Services/Platform/SharedReports.js). The bearer token was signed for this one file and this one app; the body is gzipped TSV.
const SharedReports = require('../../Services/Platform/SharedReports.js');
const AppReports = require('../../Services/Platform/AppReports.js');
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

/** POST /internal/v1/data/reports (Refunzo, scope data:write): a ledger / reimbursement report it finished for a seller. */
const receiveAppReport = async (req, res) => {
    try {
        const data = await AppReports.receive(req.serviceCaller.app, req.body);
        return res.status(200).json({ data });
    } catch (error) {
        const status = error.statusCode || 500;
        if (status >= 500) logger.error(`[AppReports] receive failed: ${error.message}`);
        return res.status(status).json({ error: status >= 500 ? 'Something went wrong.' : error.message, code: error.code || 'ERROR' });
    }
};

module.exports = { downloadSharedReport, receiveAppReport };
