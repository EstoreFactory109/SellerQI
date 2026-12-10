/**
 * ExportController.js
 *
 * HTTP layer for the large-export feature. All work is in Services/Exports/exportService.js; every
 * handler is scoped to the signed-in seller (req.userId), so another seller's export is simply
 * "not found".
 */

const zlib = require('zlib');
const { pipeline } = require('stream');
const asyncHandler = require('../../utils/AsyncHandler.js');
const { ApiResponse } = require('../../utils/ApiResponse.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');
const service = require('../../Services/Exports/exportService.js');

/** Maps a service ApiError to the JSON error the app already understands; anything else is a 500. */
const respondError = (res, error, context) => {
    if (error instanceof ApiError) {
        return res.status(error.statusCode).json(new ApiResponse(error.statusCode, '', error.message));
    }
    logger.error(`[ExportController] ${context} failed`, { error: error && error.message, stack: error && error.stack });
    return res.status(500).json(new ApiResponse(500, '', 'Something went wrong. Please try again.'));
};

/** POST /api/exports/:kind   body { format: 'csv'|'xlsx', params } */
const startExport = asyncHandler(async (req, res) => {
    try {
        const body = req.body || {};
        const { export: job, alreadyRunning } = await service.startExport({
            userId: req.userId,
            country: req.country,
            region: req.region,
            kind: req.params.kind,
            format: body.format,
            params: body.params,
            adminId: req.adminId,
        });
        // 202: accepted, being built. 200 when the seller's earlier export of this kind is still running.
        return res.status(alreadyRunning ? 200 : 202).json(new ApiResponse(alreadyRunning ? 200 : 202, { export: job, alreadyRunning }, alreadyRunning ? 'This report is already being prepared' : 'Report started'));
    } catch (error) {
        return respondError(res, error, 'start');
    }
});

/** GET /api/exports */
const listExports = asyncHandler(async (req, res) => {
    try {
        const data = await service.listExports({ userId: req.userId });
        return res.status(200).json(new ApiResponse(200, data, 'Exports retrieved'));
    } catch (error) {
        return respondError(res, error, 'list');
    }
});

/** GET /api/exports/:id */
const getExport = asyncHandler(async (req, res) => {
    try {
        const job = await service.getExport({ userId: req.userId, id: req.params.id });
        return res.status(200).json(new ApiResponse(200, { export: job }, 'Export retrieved'));
    } catch (error) {
        return respondError(res, error, 'get');
    }
});

/** Strips anything that could break out of the Content-Disposition header. */
const safeFileName = (name) => String(name || 'export').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'export';

/** GET /api/exports/:id/download */
const downloadExport = asyncHandler(async (req, res) => {
    let file;
    try {
        file = await service.openExportFile({ userId: req.userId, id: req.params.id });
    } catch (error) {
        return respondError(res, error, 'download');
    }

    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(file.fileName)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    // A gzipped file is unpacked on the way out, so its final length is not known up front.
    if (!file.gzipped && file.sizeBytes) res.setHeader('Content-Length', file.sizeBytes);

    const streams = file.gzipped ? [file.stream, zlib.createGunzip(), res] : [file.stream, res];
    pipeline(...streams, (error) => {
        if (error) logger.warn(`[ExportController] Download of ${req.params.id} ended early: ${error.message}`);
    });
    return undefined;
});

module.exports = { startExport, listExports, getExport, downloadExport, safeFileName };
