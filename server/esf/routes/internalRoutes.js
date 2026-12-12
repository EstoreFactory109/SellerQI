const { Router } = require('express');
const { z } = require('zod');
const billing = require('../../Services/Billing/index.js');
const { userIdForSf } = require('../../Services/Billing/people.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { asyncHandler } = require('../utils/asyncHandler.js');
const { HttpError, isHttpError } = require('../utils/httpError.js');
const { serviceTokens } = require('./oauthRoutes.js');
const requireCaller = (app, scope, tokens = serviceTokens) => (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    try {
        if (!token)
            throw new HttpError(401, 'Service token required.', 'invalid_token');
        const caller = tokens().verifyCaller(token, scope);
        if (caller.app !== app)
            throw new HttpError(403, 'This token does not allow that.', 'insufficient_scope');
        req.serviceCaller = caller;
        next();
    }
    catch (error) {
        if (isHttpError(error)) {
            res.locals.logReason = error.message;
            if (error.statusCode === 401)
                res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
            res.status(error.statusCode).json({ error: error.code ?? 'invalid_token', error_description: error.message });
            return;
        }
        next(error);
    }
};
const users = new UserRepository();
const sfUserIdSchema = z.string().uuid('Unknown person.');
// The person the app is asking about. Unknown = 404 (the app may hold an id of a person who was deleted here).
const personOf = async (req) => {
    const sfUserId = sfUserIdSchema.parse(req.method === 'GET' ? req.query.sfUserId : req.body?.sfUserId);
    if (!(await users.findById(sfUserId)))
        throw new HttpError(404, 'Unknown person.', 'UNKNOWN_USER');
    return sfUserId;
};
const withoutPerson = (body) => {
    if (!body || typeof body !== 'object')
        return {};
    const { sfUserId: _drop, ...rest } = body;
    return rest;
};
const router = Router();
router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
// ---- Refunzo commission ----
const refunzo = Router();
// A month's reimbursements for one region, sent by Refunzo once its monthly report is in. Repeating a report changes nothing.
refunzo.post('/usage', requireCaller('refunzo', 'usage:write'), asyncHandler(async (req, res) => {
    const userId = await userIdForSf(await personOf(req));
    res.json({ data: await billing.refunzoCommission().recordUsage(userId, withoutPerson(req.body)) });
}));
// Whether the person owes a failed commission payment (Refunzo also gets this pushed whenever it changes).
refunzo.get('/state', requireCaller('refunzo', 'billing:read'), asyncHandler(async (req, res) => {
    const userId = await userIdForSf(await personOf(req));
    res.json({ data: await billing.refunzoCommission().billingState(userId) });
}));
router.use('/billing/refunzo', refunzo);

module.exports = router;
Object.assign(module.exports, { requireCaller });
