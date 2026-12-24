// Sign-up and profile failures reach the user in plain words ("This phone number is already linked to another account")
// instead of "Internal server error in registering user". Runs against a real MongoDB (in memory) so the unique phone
// and email indexes really refuse the save; each test is skipped when there is no mongod to start.
require('../../helpers/platformSetup.js');
jest.mock('../../../Services/Email/SendOtp.js', () => ({ sendEmail: jest.fn(async () => true) }));
jest.mock('../../../Services/Email/SendEmailOnRegistered.js', () => ({ sendRegisteredEmail: jest.fn(async () => true) }));
jest.mock('../../../Services/BackgroundJobs/UserSchedulingService.js', () => ({ UserSchedulingService: { initializeUserSchedule: jest.fn(async () => true) } }));

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { validationResult } = require('express-validator');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { sendEmail } = require('../../../Services/Email/SendOtp.js');
const UserModel = require('../../../models/user-auth/userModel.js');
const { registerUser, verifyUser, updateDetails } = require('../../../controllers/user-auth/UserController.js');
const { createManagedClient } = require('../../../Services/User/ManagedClientService.js');
const { SIGNUP_MESSAGES, isPlaceholderPhone, describeSaveError } = require('../../../Services/User/signupErrors.js');
const registerValidate = require('../../../middlewares/validator/registerValidate.js');
const { validateUpdatePhone } = require('../../../middlewares/validator/updatePhoneValidate.js');
const { hashPassword } = require('../../../utils/HashPassword.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });

const fakeRes = () => {
    const res = { statusCode: 200, body: undefined, cookies: {} };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (body) => { res.body = body; return res; };
    res.cookie = (name, value, options) => { res.cookies[name] = { value, options }; return res; };
    res.clearCookie = () => res;
    return res;
};
// SellerQI's asyncHandler does not return its promise, so wait for the response (or the error) instead.
const call = (handler, req) => new Promise((resolve, reject) => {
    const res = fakeRes();
    const json = res.json;
    res.json = (body) => { json(body); resolve(res); return res; };
    handler({ headers: {}, cookies: {}, ip: '127.0.0.1', get: () => undefined, ...req }, res, (err) => (err ? reject(err) : resolve(res)));
});
const signUp = (email, extra = {}) => ({
    firstname: 'Umang', lastname: 'Patel', phone: '+15550102030', email, password: 'Password1!', allTermsAndConditionsAgreed: true, ...extra,
});
const anAccount = async (extra = {}) => UserModel.create({
    firstName: 'Zara', lastName: 'Taylor', phone: '+15550102030', whatsapp: '+15550102030', email: 'owner@example.com',
    password: await hashPassword('Password1!'), isVerified: true, allTermsAndConditionsAgreed: true, ...extra,
});
const runValidators = async (chain, body) => {
    const req = { body: { ...body } };
    for (const middleware of chain.slice(0, -1)) await middleware.run(req);
    return validationResult(req).array().map((e) => e.msg);
};

describe('sign-up and profile failures in plain words', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('signup_errors_test'));
            await UserModel.syncIndexes(); // the unique phone and email indexes must exist for the database to refuse
            ready = true;
        } catch (error) {
            console.warn(`SKIPPING signupErrors tests: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    }, 120000);
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });
    afterEach(async () => { if (ready) await UserModel.deleteMany({}); });
    // jest.config resets mocks before every test, so give them their behaviour again here.
    beforeEach(() => {
        sendEmail.mockImplementation(async () => true);
        require('../../../Services/Email/SendEmailOnRegistered.js').sendRegisteredEmail.mockImplementation(async () => true);
        require('../../../Services/BackgroundJobs/UserSchedulingService.js').UserSchedulingService.initializeUserSchedule.mockImplementation(async () => true);
    });

    it('a phone number already on another account is named, and nothing is created or emailed', async () => {
        await anAccount();
        const res = await call(registerUser, { body: signUp('new@example.com') });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.message, SIGNUP_MESSAGES.phoneTaken);
        assert.equal(await UserModel.countDocuments({ email: 'new@example.com' }), 0);
        assert.equal(sendEmail.mock.calls.length, 0);
    });

    it('starting one\'s own unfinished sign-up again with the same number still works', async () => {
        assert.equal((await call(registerUser, { body: signUp('again@example.com') })).statusCode, 201);
        const res = await call(registerUser, { body: signUp('again@example.com', { firstname: 'Ana' }) });
        assert.equal(res.statusCode, 201);
    });

    it('two sign-ups racing for one number: the database refuses the second, and the user is told why', async () => {
        await anAccount();
        // The check before the save misses (the other sign-up had not saved yet); the unique index catches it.
        jest.spyOn(UserModel, 'exists').mockResolvedValue(null);
        const res = await call(registerUser, { body: signUp('racer@example.com') });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.message, SIGNUP_MESSAGES.phoneTaken);
    });

    it('an email already in use says so in words the user can act on', async () => {
        await anAccount({ email: 'taken@example.com' });
        const res = await call(registerUser, { body: signUp('taken@example.com', { phone: '+15550109999' }) });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.message, SIGNUP_MESSAGES.emailTaken);
    });

    it('a field the database refuses (name too long) gets the field\'s own message', async () => {
        const res = await call(registerUser, { body: signUp('long@example.com', { firstname: 'A'.repeat(60) }) });
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.message, 'First name must not exceed 50 characters');
    });

    it('an unexpected failure asks the user to try again instead of reporting a server error', async () => {
        jest.spyOn(UserModel.prototype, 'save').mockRejectedValue(new Error('connection reset'));
        const res = await call(registerUser, { body: signUp('flaky@example.com') });
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.message, SIGNUP_MESSAGES.signupFailed);
        assert.doesNotMatch(res.body.message, /internal server error|connection reset/i);
    });

    it('a code that could not be emailed says so plainly', async () => {
        sendEmail.mockResolvedValueOnce(false);
        const res = await call(registerUser, { body: signUp('nomail@example.com') });
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.message, SIGNUP_MESSAGES.codeNotSent);
    });

    it('a wrong code reaches the page with its message (it used to arrive with none)', async () => {
        await call(registerUser, { body: signUp('code@example.com') });
        const emailed = String(sendEmail.mock.calls.at(-1)[2]);
        const wrong = emailed === '000000' ? '111111' : '000000';
        const res = await call(verifyUser, { body: { email: 'code@example.com', otp: wrong } });
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.message, "That code isn't right. Please check the email we sent and try again.");
    });

    it('the profile form names a phone or email that belongs to someone else', async () => {
        await anAccount();
        const me = await anAccount({ email: 'me@example.com', phone: '+15550104444', whatsapp: '+15550104444' });
        const base = { firstName: 'Me', lastName: 'Myself', phone: '+15550104444', whatsapp: '+15550104444', email: 'me@example.com' };
        const phone = await call(updateDetails, { userId: me._id, body: { ...base, phone: '+15550102030' } });
        assert.equal(phone.statusCode, 409);
        assert.equal(phone.body.message, SIGNUP_MESSAGES.phoneTakenElsewhere);
        const email = await call(updateDetails, { userId: me._id, body: { ...base, email: 'owner@example.com' } });
        assert.equal(email.statusCode, 409);
        assert.equal(email.body.message, SIGNUP_MESSAGES.emailTakenElsewhere);
        // Keeping one's own number and address is not a clash.
        assert.equal((await call(updateDetails, { userId: me._id, body: base })).statusCode, 200);
    });

    it('an agency adding a client with a number already in use is told so', async () => {
        await anAccount();
        const result = await createManagedClient({ firstname: 'Cli', lastname: 'Ent', phone: '+15550102030', email: 'client@example.com', allTermsAndConditionsAgreed: true });
        assert.equal(result.ok, false);
        assert.equal(result.status, 409);
        assert.equal(result.message, SIGNUP_MESSAGES.phoneTakenElsewhere);
    });
});

describe('obvious stand-in phone numbers', () => {
    global.it('are refused at sign-up and in the phone form, before anything is saved', async () => {
        const body = signUp('zeros@example.com', { phone: '+1 0000000000' });
        assert.deepEqual(await runValidators(registerValidate, body), [SIGNUP_MESSAGES.notRealPhone]);
        assert.deepEqual(await runValidators(validateUpdatePhone, { phone: '+61 444444444' }), [SIGNUP_MESSAGES.notRealPhone]);
        assert.deepEqual(await runValidators(registerValidate, signUp('real@example.com', { phone: '+1 604 409 3675' })), []);
    });

    global.it('only an ending of 8 or more identical digits counts', () => {
        for (const fake of ['+10000000000', '+11111111111', '+61 4 9999 9999', '+44 7000 000000']) assert.equal(isPlaceholderPhone(fake), true, fake);
        for (const real of ['+16044093675', '+919876543210', '+11234567890', '+61412345678', '+1 212 555 0000', '']) assert.equal(isPlaceholderPhone(real), false, real);
    });
});

describe('describeSaveError', () => {
    global.it('turns duplicate keys and the schema\'s own messages into answers, and leaves the rest to "try again"', () => {
        const dup = (keyPattern, message = '') => Object.assign(new Error(message), { code: 11000, keyPattern });
        assert.deepEqual(describeSaveError(dup({ phone: 1 })), { status: 409, message: SIGNUP_MESSAGES.phoneTaken });
        assert.deepEqual(describeSaveError(dup({ phone: 1 }), { signedIn: true }), { status: 409, message: SIGNUP_MESSAGES.phoneTakenElsewhere });
        assert.deepEqual(describeSaveError(dup({ email: 1 })), { status: 409, message: SIGNUP_MESSAGES.emailTaken });
        // Older drivers name the index only in the message.
        assert.deepEqual(describeSaveError(dup(undefined, 'E11000 duplicate key error collection: IBEX.users index: phone_1 dup key')),
            { status: 409, message: SIGNUP_MESSAGES.phoneTaken });
        assert.equal(describeSaveError(dup({ sfUserId: 1 })), null);
        assert.equal(describeSaveError(Object.assign(new Error('x'), { name: 'ValidationError', errors: { a: { message: 'Path `a` is required.' } } })), null);
        assert.equal(describeSaveError(new Error('socket hang up')), null);
        assert.equal(describeSaveError(null), null);
    });
});
