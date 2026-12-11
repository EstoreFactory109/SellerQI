const { AsyncLocalStorage } = require('async_hooks');
const ORDER = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const requestContext = new AsyncLocalStorage();
const currentRequestId = () => requestContext.getStore()?.id;
const threshold = () => ORDER[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? ORDER.info;
const useJson = () => process.env.LOG_FORMAT === 'json' || (process.env.NODE_ENV === 'production' && process.env.LOG_FORMAT !== 'pretty');
const useColor = () => !useJson() && Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const SENSITIVE_KEY = /pass(word)?|secret|token|otp|authorization|cookie|api[-_]?key|encryption/i;
const redact = (meta) => {
    const out = {};
    for (const [key, value] of Object.entries(meta)) {
        out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : value;
    }
    return out;
};
// jane.doe@example.com -> j***@example.com  (logs should be debuggable without becoming a list of customer emails)
const maskEmail = (email) => {
    if (!email)
        return '(none)';
    const at = email.lastIndexOf('@');
    return at <= 0 ? '***' : `${email[0]}***${email.slice(at)}`;
};
// Short, useful version of an error: the message plus only OUR stack frames (not 30 lines of node_modules).
const describeError = (error) => {
    if (!(error instanceof Error))
        return { name: 'NonError', message: String(error), frames: [] };
    const e = error;
    const frames = (e.stack || '').split('\n').slice(1)
        .map((line) => line.trim())
        .filter((line) => line.startsWith('at ') && !line.includes('node_modules') && !line.includes('node:internal'))
        .slice(0, 6);
    const cause = e.cause instanceof Error ? ` (cause: ${e.cause.message})` : '';
    return {
        name: e.name,
        message: e.message + cause,
        code: e.code || e.Code || e.cause?.code,
        status: e.status || e.statusCode || e.$metadata?.httpStatusCode,
        awsRequestId: e.$metadata?.requestId,
        frames
    };
};
const COLORS = { debug: '\x1b[90m', info: '\x1b[36m', warn: '\x1b[33m', error: '\x1b[31m' };
const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const fmtValue = (value) => {
    if (typeof value === 'string')
        return /[\s"=]/.test(value) ? JSON.stringify(value) : value;
    if (value === undefined)
        return 'undefined';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
};
const write = (level, message, error, meta = {}) => {
    if (ORDER[level] < threshold())
        return;
    const requestId = currentRequestId();
    const info = error === undefined ? undefined : describeError(error);
    const safe = redact(meta);
    const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
    if (useJson()) {
        stream.write(`${JSON.stringify({ time: new Date().toISOString(), level, requestId, message, ...safe, ...(info ? { error: info } : {}) })}\n`);
        return;
    }
    const color = useColor();
    const time = new Date().toISOString().slice(11, 23);
    const tag = level.toUpperCase().padEnd(5);
    const head = color ? `${DIM}${time}${RESET} ${COLORS[level]}${tag}${RESET}` : `${time} ${tag}`;
    const id = requestId ? (color ? ` ${DIM}[${requestId}]${RESET}` : ` [${requestId}]`) : '';
    const pairs = Object.entries(safe).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${fmtValue(v)}`).join(' ');
    let line = `${head}${id} ${message}${pairs ? ` ${color ? DIM : ''}${pairs}${color ? RESET : ''}` : ''}`;
    if (info) {
        const bits = [info.name, info.code && info.code !== info.name ? `code=${info.code}` : '', info.status ? `status=${info.status}` : '', info.awsRequestId ? `aws_request_id=${info.awsRequestId}` : ''].filter(Boolean).join(' ');
        line += `\n      ${COLORS[level] && color ? COLORS[level] : ''}↳ ${bits}: ${info.message}${color ? RESET : ''}`;
        for (const frame of info.frames)
            line += `\n        ${color ? DIM : ''}${frame}${color ? RESET : ''}`;
    }
    stream.write(`${line}\n`);
};
const logger = {
    debug: (message, meta) => write('debug', message, undefined, meta),
    info: (message, meta) => write('info', message, undefined, meta),
    warn: (message, meta) => write('warn', message, undefined, meta),
    // error(message, err, meta): the error is printed compactly with its relevant stack frames.
    error: (message, error, meta) => write('error', message, error, meta)
};

module.exports = { requestContext, currentRequestId, redact, maskEmail, describeError, logger };
