/**
 * "Does this person have an account inside BidBison / Refunzo yet?" (models/platform/AppAccountModel.js).
 * The first time someone opens Refunzo, or their BidBison plan starts, the row is set to pending; the worker sends
 * account.provision to the app, and the app's answer marks it ready (Services/Platform/messages).
 */
const AppAccount = require('../../models/platform/AppAccountModel.js');
const { ApiError } = require('../../utils/ApiError.js');

const PUSHED_APPS = ['bidbison', 'refunzo'];
const MAX_PROVISIONING_ATTEMPTS = 5;

const find = (userId, app) => AppAccount.findOne({ userId, app }).lean();

/** 'none' | 'pending' | 'ready' | 'failed' */
const status = async (userId, app) => (await find(userId, app))?.status ?? 'none';

/** The person is wanted in the app. Safe to call again (one row per person and app); a failed row under the cap is asked again. */
const request = async (userId, app) => {
    try {
        await AppAccount.updateOne({ userId, app }, { $setOnInsert: { userId, app, status: 'pending', requestedAt: new Date() } }, { upsert: true });
    } catch (error) {
        if (error?.code !== 11000) throw error; // two requests at once: the other one created it
    }
    await AppAccount.updateOne(
        { userId, app, status: 'failed', attempts: { $lt: MAX_PROVISIONING_ATTEMPTS } },
        { $set: { status: 'pending', requestedAt: new Date(), lastError: null } }
    );
    return find(userId, app);
};

/** Makes sure the person is queued (or already set up) for the app and returns where things stand. */
const ensure = async (userId, app) => {
    const existing = await find(userId, app);
    if (existing && existing.status !== 'failed') return existing.status;
    if (existing && existing.attempts >= MAX_PROVISIONING_ATTEMPTS) {
        throw Object.assign(new ApiError(503, 'We could not set up your account in this app. Please contact support.'), { code: 'APP_ACCOUNT_FAILED' });
    }
    return (await request(userId, app)).status;
};

/** The app confirmed the person now exists there. */
const markReady = (userId, app, appUserRef) => AppAccount.updateOne(
    { userId, app },
    { $set: { status: 'ready', readyAt: new Date(), appUserRef: appUserRef ?? null, lastError: null } }
);

/** The app refused the account for good, or the messages ran out of retries: the next open asks again (up to the cap). */
const markFailed = (userId, app, reason) => AppAccount.updateOne(
    { userId, app, status: { $ne: 'ready' } },
    { $set: { status: 'failed', lastError: String(reason || '').slice(0, 255) }, $inc: { attempts: 1 } }
);

/** The app has the person's data (BidBison's first Amazon fetch arrived). Set once. */
const markDataReady = (userId, app) => AppAccount.updateOne({ userId, app, dataReadyAt: null }, { $set: { dataReadyAt: new Date() } });

module.exports = { PUSHED_APPS, MAX_PROVISIONING_ATTEMPTS, find, status, request, ensure, markReady, markFailed, markDataReady };
