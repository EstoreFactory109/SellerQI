const { ZodError } = require('zod');
const { isHttpError } = require('../utils/httpError.js');
const { currentRequestId, logger } = require('../utils/logger.js');
const FIELD_LABELS = {
    firstname: 'First name',
    lastname: 'Last name',
    phone: 'Phone number',
    email: 'Email',
    password: 'Password',
    otp: 'Verification code',
    allTermsAndConditionsAgreed: 'Terms',
    country: 'Marketplace',
    region: 'Region',
    profileId: 'Ads profile'
};
// Zod's default texts ("Invalid input: expected string, received undefined") are for developers.
// Turn them into something a person filling in a form can act on. Custom messages we wrote in the schemas pass through.
const friendly = (issue) => {
    const field = String(issue.path?.[0] ?? '');
    if (field === 'allTermsAndConditionsAgreed')
        return 'You must accept the Terms of Use and Privacy Policy.';
    switch (issue.code) {
        case 'invalid_type':
            return /undefined|null/.test(issue.message) ? 'This field is required.' : 'This value is not the right type.';
        case 'too_small':
            return issue.origin === 'string' && issue.minimum === 1 ? 'This field is required.' : `Must be at least ${issue.minimum} ${issue.origin === 'string' ? 'characters' : ''}`.trim() + '.';
        case 'too_big':
            return `Must be at most ${issue.maximum} ${issue.origin === 'string' ? 'characters' : ''}`.trim() + '.';
        case 'invalid_format':
            return issue.format === 'email' ? 'Enter a valid email address.' : issue.message;
        default:
            return issue.message;
    }
};
const withRequestId = (body) => {
    const requestId = currentRequestId();
    return requestId ? { ...body, requestId } : body;
};
const errorMiddleware = (error, _req, res, _next) => {
    if (res.headersSent) {
        logger.error('Error after the response had started', error);
        return;
    }
    if (error instanceof ZodError) {
        const fields = {};
        for (const issue of error.issues) {
            const key = issue.path.join('.') || '_';
            if (!fields[key])
                fields[key] = friendly(issue);
        }
        const [firstKey, firstMessage] = Object.entries(fields)[0] ?? ['_', 'Invalid request.'];
        // Field names + rule names only. Never the submitted values (they can be passwords).
        res.locals.logReason = `validation failed: ${error.issues.map((i) => `${i.path.join('.') || '_'}(${i.code})`).join(', ')}`;
        res.status(400).json(withRequestId({
            error: `${FIELD_LABELS[firstKey] ? `${FIELD_LABELS[firstKey]}: ` : ''}${firstMessage}`,
            code: 'VALIDATION_FAILED',
            fields
        }));
        return;
    }
    if (isHttpError(error)) {
        // Recorded on the one-line request log. The underlying cause of a 5xx we raise on purpose (e.g. SES failing) is logged
        // where it happens, with its hint, so it isn't printed a second time here.
        res.locals.logReason = error.code ? `${error.message} [${error.code}]` : error.message;
        res.status(error.statusCode).json(withRequestId({ error: error.message, ...(error.code ? { code: error.code } : {}) }));
        return;
    }
    // Errors from express's own body parsing: malformed JSON, body too large, unsupported charset...
    const parsed = error;
    if (parsed?.type === 'entity.parse.failed') {
        res.locals.logReason = 'request body is not valid JSON';
        res.status(400).json(withRequestId({ error: 'The request body is not valid JSON.', code: 'BAD_JSON' }));
        return;
    }
    if (parsed?.type === 'entity.too.large') {
        res.locals.logReason = 'request body too large';
        res.status(413).json(withRequestId({ error: 'The request body is too large.', code: 'BODY_TOO_LARGE' }));
        return;
    }
    if (typeof parsed?.status === 'number' && parsed.status >= 400 && parsed.status < 500 && parsed.expose) {
        res.locals.logReason = parsed.message;
        res.status(parsed.status).json(withRequestId({ error: parsed.message || 'Bad request.' }));
        return;
    }
    logger.error('Unhandled error', error);
    res.locals.logReason = 'unhandled error (see the ERROR entry above)';
    res.status(500).json(withRequestId({ error: 'Internal server error', code: 'INTERNAL_ERROR' }));
};

module.exports = { errorMiddleware };
