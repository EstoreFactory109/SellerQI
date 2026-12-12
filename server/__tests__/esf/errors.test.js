require('./setup.js');
const assert = require('assert/strict');
const { errorMiddleware } = require('../../esf/middleware/errorMiddleware.js');
const { HttpError } = require('../../esf/utils/httpError.js');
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
