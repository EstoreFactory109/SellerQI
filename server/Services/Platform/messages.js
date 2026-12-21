/**
 * What each outbox message sends, built when it is sent (from the state then). Keys are "<app>:<type>", or "<type>"
 * for a message every app understands. A builder returns { path, scope, body } for a signed POST to the app's internal
 * API, or null when there is nothing to send any more (the person or their plan is gone).
 *
 * The apps know a person by their eStore Factory id (sfUserId); messages are stored against SellerQI's user id.
 */
const User = require('../../models/user-auth/userModel.js');
const { ensureSfUserId } = require('./PlatformToken.js');
const AppAccounts = require('./AppAccounts.js');
const { listAccountsWithTokens, amazonOf } = require('./AmazonConnection.js');
const { appPaymentStatus } = require('../Billing/bidbisonPlans.js');
const logger = require('../../utils/Logger.js');

const unix = (value) => (value ? Math.floor(new Date(value).getTime() / 1000) : null);

/** The person as the apps take them, or null if they are gone. */
const personOf = async (userId) => {
    const user = await User.findById(userId).select('sfUserId email firstName lastName phone').lean();
    if (!user) return null;
    const sfUserId = user.sfUserId || await ensureSfUserId(user);
    return { sfUserId, email: user.email, firstName: user.firstName, lastName: user.lastName, phone: user.phone || null };
};

/** BidBison's copy of the plan, in the shape its billing-state API takes. */
const bidbisonBillingOf = (row, seq) => {
    const paymentStatus = appPaymentStatus({ status: row.status, cancelAtPeriodEnd: row.cancelAtPeriodEnd });
    return {
        seq,
        paymentStatus,
        // The day BidBison shows as "renews on" / "trial ends on".
        renewalDate: unix(paymentStatus === 'trialing' ? row.trialEnd ?? row.currentPeriodEnd : row.currentPeriodEnd),
        planKey: row.planKey,
        priceId: row.priceId,
        interval: row.billingInterval,
        stripeSubscriptionId: row.stripeSubscriptionId,
        stripeCustomerId: row.stripeCustomerId,
        stripeStatus: row.status,
        amountCents: row.amountCents,
        currency: row.currency,
        currentPeriodStart: unix(row.currentPeriodStart),
        currentPeriodEnd: unix(row.currentPeriodEnd),
        trialStart: unix(row.trialStart),
        trialEnd: unix(row.trialEnd),
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        canceledAt: unix(row.canceledAt),
    };
};

/** The app's answer to account.provision: { data: { appUserRef } }. From now on the person can be sent into it. */
const markReadyFrom = (app) => async (row, response) => {
    if (!row.userId) return;
    const ref = response?.data?.appUserRef;
    const appUserRef = ref === undefined || ref === null ? null : String(ref).slice(0, 64);
    await AppAccounts.markReady(row.userId, app, appUserRef);
    logger.info(`[Platform] ${app} account of ${row.userId} is ready (${appUserRef ?? 'no ref'})`);
};

/**
 * deps: { latestBidBisonPlan(userId), refunzoBillingState(userId), person(userId), amazon(userId) } (tests give fakes).
 */
const buildMessages = (deps) => {
    const isDataOnly = async (userId, app) => Boolean(deps.appAccount && (await deps.appAccount(userId, app))?.dataOnly);
    // A shared report file (central fetch). Gone (older than SharedReports.KEEP_DAYS) = nothing to send.
    const sharedDocument = (app) => async (row) => {
        const user = row.userId && await deps.person(row.userId);
        const documentId = row.data && row.data.documentId;
        if (!user || !documentId || !deps.sharedDocument) return null;
        const body = await deps.sharedDocument(app, documentId, user.sfUserId);
        return body ? { path: '/data/documents', scope: 'data:write', body } : null;
    };
    const dataState = async (row) => {
        const user = row.userId && await deps.person(row.userId);
        const where = row.data || {};
        if (!user || !where.country || !where.region || !deps.dataState) return null;
        const state = await deps.dataState(row.userId, where.country, where.region);
        if (!state || !state.through) return null;
        return { path: '/data/state', scope: 'data:write', body: require('./DataState.js').stateBody(user.sfUserId, state) };
    };
    const served = async (row) => {
        const user = row.userId && await deps.person(row.userId);
        if (!user || !user.sfUserId) return null;
        return { path: '/accounts/served', scope: 'accounts:write', body: { sfUserId: user.sfUserId, served: row.data?.served !== false } };
    };
    return {
    'bidbison:account.provision': {
        build: async (row) => {
            const user = row.userId && await deps.person(row.userId);
            if (!user) return null;
            // data-only (central fetch): BidBison fetches the person's Ads data but they are not its customer, so no plan is sent
            if (await isDataOnly(row.userId, 'bidbison')) return { path: '/accounts', scope: 'accounts:write', body: { user, dataOnly: true, amazon: amazonOf(await deps.amazon(row.userId)) } };
            const plan = await deps.latestBidBisonPlan(row.userId);
            if (!plan) return null;
            return { path: '/accounts', scope: 'accounts:write', body: { user, billing: bidbisonBillingOf(plan, Number(row.seq)), amazon: amazonOf(await deps.amazon(row.userId)) } };
        },
        onAccepted: markReadyFrom('bidbison'),
    },
    'bidbison:billing.state': {
        build: async (row) => {
            const user = row.userId && await deps.person(row.userId);
            const plan = user && await deps.latestBidBisonPlan(row.userId);
            if (!plan) return null;
            return { path: '/billing-state', scope: 'billing:write', body: { sfUserId: user.sfUserId, billing: bidbisonBillingOf(plan, Number(row.seq)) } };
        },
    },
    // The person and their Seller Central connection. Refunzo creates (or links) the person, stores a token per region and starts the first fetch.
    'refunzo:account.provision': {
        build: async (row) => {
            const user = row.userId && await deps.person(row.userId);
            if (!user) return null;
            const { spApi } = amazonOf(await deps.amazon(row.userId), { app: 'refunzo' });
            // SellerQI's own first fetch still running: Refunzo holds its first report pull until 'first-fetch.release'
            // (or a few hours), so both do not ask Amazon for the same seller's reports at once.
            const waitForSellerQi = Boolean(deps.firstFetchRunning && await deps.firstFetchRunning(row.userId));
            // data-only (central fetch): Refunzo fetches the person's data but they are not its client (no e-mails, no commission)
            const dataOnly = await isDataOnly(row.userId, 'refunzo');
            return { path: '/accounts', scope: 'accounts:write', body: { user, ...(dataOnly ? { dataOnly } : {}), amazon: { spApi, ...(waitForSellerQi ? { waitForSellerQi } : {}) } } };
        },
        onAccepted: markReadyFrom('refunzo'),
    },
    // Central fetch, Phase 3: a report SellerQI asked Amazon for, for the reader to save (Services/Platform/SharedReports.js).
    // Central fetch: the last day all of the seller's data is complete for one marketplace, and the windows (Services/Platform/DataState.js).
    'bidbison:data.state': { build: dataState },
    'refunzo:data.state': { build: dataState },
    'bidbison:data.document': { build: sharedDocument('bidbison') },
    'refunzo:data.document': { build: sharedDocument('refunzo') },
    // SellerQI's first fetch finished: Refunzo starts the first fetch it was holding.
    'refunzo:first-fetch.release': {
        build: async (row) => {
            const user = row.userId && await deps.person(row.userId);
            if (!user) return null;
            return { path: '/accounts/first-fetch-release', scope: 'accounts:write', body: { sfUserId: user.sfUserId } };
        },
    },
    // Whether the commission is paid up: payment_failed = Refunzo pauses the account; active = it resumes it.
    'refunzo:billing.state': {
        build: async (row) => {
            const user = row.userId && await deps.person(row.userId);
            if (!user) return null;
            const state = await deps.refunzoBillingState(row.userId);
            return { path: '/billing-state', scope: 'billing:write', body: { sfUserId: user.sfUserId, seq: Number(row.seq), ...state } };
        },
    },
    // eStore Factory serves the person (ServedAccounts.js): the app keeps fetching their account whatever its own plan
    // says (served: false hands it back to the app's own rules). An app with no account for them answers "unknown".
    'bidbison:account.served': { build: served },
    'refunzo:account.served': { build: served },
    // The person was deleted in SellerQI: the app stops fetching for them (it closes only a data-only account, never a
    // customer's own). Sent after the purge, so it carries the person in its data instead of a user id (DataOnlyAccounts.closeFor).
    'account.close': {
        build: async (row) => (row.data && row.data.sfUserId
            ? { path: '/accounts/close', scope: 'accounts:write', body: { sfUserId: String(row.data.sfUserId) } }
            : null),
    },
    // Proves the whole path (outbox -> queue -> signed call -> app) works. The app answers 2xx on POST <internal>/ping.
    'system.ping': {
        build: async (row) => ({ path: '/ping', scope: 'system:ping', body: { message: String(row.data?.message || 'ping') } }),
    },
    };
};

const messages = () => buildMessages({
    person: personOf,
    appAccount: (userId, app) => AppAccounts.find(userId, app),
    firstFetchRunning: async (userId) => !(await User.findById(userId).select('FirstAnalysisDone').lean())?.FirstAnalysisDone,
    amazon: listAccountsWithTokens,
    latestBidBisonPlan: (userId) => require('../../models/billing/ProductSubscriptionModel.js').findOne({ userId, product: 'bidbison' }).sort({ createdAt: -1 }).lean(),
    refunzoBillingState: (userId) => require('../Billing/index.js').refunzoCommission().billingState(userId),
    sharedDocument: (app, documentId, sfUserId) => require('./SharedReports.js').messageFor(app, documentId, sfUserId),
    dataState: (userId, country, region) => require('../../models/platform/PlatformDataStateModel.js').findOne({ userId, country, region }).lean(),
});

module.exports = { buildMessages, messages, bidbisonBillingOf, personOf };
