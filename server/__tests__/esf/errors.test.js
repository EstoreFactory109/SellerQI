require('./setup.js');
const assert = require('assert/strict');
const { errorMiddleware } = require('../../esf/middleware/errorMiddleware.js');
const { HttpError } = require('../../esf/utils/httpError.js');
const { registerSchema } = require('../../esf/services/authService.js');
const { redact, maskEmail, describeError, requestContext } = require('../../esf/utils/logger.js');
const run = (error, requestId) => {
    const res = { statusCode: 0, body: undefined, locals: {}, headersSent: false };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    const call = () => errorMiddleware(error, {}, res, () => { });
    if (requestId)
        requestContext.run({ id: requestId }, call);
    else
        call();
    return res;
};
const zodError = (input) => { try { registerSchema.parse(input); } catch (e) { return e; } throw new Error('expected validation to fail'); };
describe('validation errors', () => {
    it('map to per-field, human-readable messages (no zod jargon)', () => {
        const res = run(zodError({ firstname: 'A', lastname: 'Mandal', phone: '+1 5551234567', email: 'not-an-email', password: 'short' }));
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, 'VALIDATION_FAILED');
        assert.equal(res.body.fields.email, 'Enter a valid email address.');
        assert.match(res.body.fields.password, /at least 8/);
        assert.match(res.body.fields.firstname, /at least 2|letters/i);
        assert.equal(res.body.fields.allTermsAndConditionsAgreed, 'You must accept the Terms of Use and Privacy Policy.');
        assert.ok(!JSON.stringify(res.body).includes('Invalid input: expected'));
    });
    it('treat a missing field as required', () => {
        assert.equal(run(zodError({})).body.fields.firstname, 'This field is required.');
    });
    it('refuse a name longer than SellerQI stores (50 characters)', () => {
        assert.ok(run(zodError({ firstname: 'A'.repeat(51), lastname: 'Mandal', phone: '+1 5551234567', email: 'a@example.com', password: 'long-enough-1', allTermsAndConditionsAgreed: true })).body.fields.firstname);
    });
    it('log which fields failed but never the submitted values', () => {
        const res = run(zodError({ firstname: 'Ankan', lastname: 'Mandal', phone: '+1 5551234567', email: 'ankan@example.com', password: 'SuperSecret' }));
        assert.match(res.locals.logReason, /allTermsAndConditionsAgreed\(/);
        assert.ok(!res.locals.logReason.includes('SuperSecret'));
        assert.ok(!res.locals.logReason.includes('ankan@example.com'));
    });
});
describe('other errors', () => {
    it('include the request id so a browser error can be matched to the server log', () => {
        assert.equal(run(new HttpError(409, 'exists'), 'abc123').body.requestId, 'abc123');
    });
    it('keep HttpError status, message and code', () => {
        const res = run(new HttpError(403, 'verify first', 'EMAIL_NOT_VERIFIED'));
        assert.deepEqual([res.statusCode, res.body.error, res.body.code], [403, 'verify first', 'EMAIL_NOT_VERIFIED']);
    });
    it('answer malformed JSON with 400 (it used to be a 500)', () => {
        const res = run(Object.assign(new SyntaxError('Unexpected token'), { type: 'entity.parse.failed', status: 400 }));
        assert.deepEqual([res.statusCode, res.body.code], [400, 'BAD_JSON']);
    });
    it('answer an oversized body with 413', () => {
        assert.equal(run(Object.assign(new Error('too large'), { type: 'entity.too.large', status: 413 })).statusCode, 413);
    });
    it('never leak internals on an unexpected error', () => {
        const res = run(new Error('connect ECONNREFUSED 10.0.0.5:3306 password=hunter2'));
        assert.equal(res.statusCode, 500);
        assert.ok(!JSON.stringify(res.body).includes('hunter2'));
    });
});
describe('logger helpers', () => {
    it('redact secrets by key name', () => {
        const out = redact({ userId: 'u1', password: 'x', refreshToken: 'y', otp: '123456', cookie: 'z', authorization: 'Bearer q', region: 'EU' });
        assert.deepEqual(out, { userId: 'u1', password: '[redacted]', refreshToken: '[redacted]', otp: '[redacted]', cookie: '[redacted]', authorization: '[redacted]', region: 'EU' });
    });
    it('mask emails', () => {
        assert.equal(maskEmail('jane.doe@example.com'), 'j***@example.com');
        assert.equal(maskEmail(undefined), '(none)');
    });
    it('describe an AWS-style error compactly, without node_modules frames', () => {
        const err = new Error('Email address is not verified');
        err.name = 'MessageRejected';
        err.Code = 'MessageRejected';
        err.$metadata = { requestId: 'req-1', httpStatusCode: 400 };
        const info = describeError(err);
        assert.deepEqual([info.name, info.code, info.status, info.awsRequestId], ['MessageRejected', 'MessageRejected', 400, 'req-1']);
        assert.ok(info.frames.length <= 6 && info.frames.every((f) => !f.includes('node_modules')));
    });
});
