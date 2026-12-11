const { randomUUID } = require('crypto');
const { logger, requestContext } = require('../utils/logger.js');
// One line per request: method, path, status, time, and (for 4xx/5xx) the reason the error handler recorded.
// Also gives every request an id (returned as the X-Request-Id header and inside error bodies) so a screenshot of an
// error in the browser can be matched to the exact lines in the terminal.
const requestLogger = (req, res, next) => {
    const incoming = req.get('x-request-id');
    const id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID().slice(0, 8);
    res.setHeader('X-Request-Id', id);
    const startedAt = process.hrtime.bigint();
    const path = req.originalUrl.split('?')[0];
    requestContext.run({ id }, () => {
        let finished = false;
        res.on('finish', () => {
            finished = true;
            const ms = Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6);
            const meta = { ms, ip: req.ip, origin: req.get('origin'), reason: res.locals.logReason };
            const line = `${req.method} ${path} ${res.statusCode}`;
            if (res.statusCode >= 500)
                logger.error(line, undefined, meta);
            else if (res.statusCode >= 400)
                logger.warn(line, meta);
            else if (path === '/health')
                logger.debug(line, meta);
            else
                logger.info(line, { ms });
        });
        res.on('close', () => {
            if (!finished)
                logger.warn(`${req.method} ${path} aborted by client`, { ms: Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6) });
        });
        next();
    });
};

module.exports = { requestLogger };
