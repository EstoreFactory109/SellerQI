/**
 * Fix it packages billed by eStore Factory, for accounts eStore Factory provisioned (User.sfUserId).
 *
 * eStore Factory owns the price list, the rules (the Trial once per marketplace, one live monthly
 * package per marketplace), the card, the charge and the invoice. SellerQI keeps everything after
 * the payment, unchanged: the FixItPurchase / FixItSubscription records, the buyer's
 * acknowledgement, ESF-client enrolment, the Zoho task and the support email.
 *
 *   Tasks page -> SellerQI -> eStore Factory   purchase, confirm, availability, subscriptions, cancel/resume
 *   eStore Factory -> SellerQI (its outbox)    applyPurchase (each paid period, or its refund),
 *                                              applySubscription (each subscription state)
 *
 * eStore Factory runs inside this backend (server/esf): both directions are in-process calls.
 *
 * Accounts that signed up on SellerQI itself (no sfUserId) keep SellerQI's own Stripe Checkout.
 */
const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
const FixItSubscription = require('../../models/system/FixItSubscriptionModel.js');
const User = require('../../models/user-auth/userModel.js');
const PaymentLogs = require('../../models/system/PaymentLogsModel.js');
const { getFixItPackage, FIX_IT_PACKAGES } = require('./fixItPackages.js');
const { canCallEsf, callEsf, baseUrl } = require('../Esf/EsfBillingInProcess.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const Checkout = () => require('./FixItCheckoutService.js');
const Subscriptions = () => require('./FixItSubscriptionService.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const date = (value) => (value ? new Date(value) : null);
const finiteOrNull = (value) => (value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null);

/** The eStore Factory person behind this account, when their packages are billed there; else null. */
const esfPersonOf = async (userId) => {
    if (!canCallEsf() || !userId) return null;
    const user = await User.findById(userId).select('sfUserId').lean();
    return user?.sfUserId || null;
};

/** Where eStore Factory shows the card and the invoices. */
const esfBase = () => String(process.env.ESF_APP_URL || baseUrl()).replace(/\/+$/, '');
const accountUrl = () => `${esfBase()}/account/`;
/** eStore Factory's card page, coming back to the Tasks page once the card is saved (nothing is charged there). */
const cardPageUrl = () => `${esfBase()}/payment-method/?return=${encodeURIComponent(`${Checkout().frontendBase()}/seller-central-checker/tasks?fixit=card-saved`)}`;

const successUrl = (ref) => `${Checkout().frontendBase()}/fix-it/success?esf=${encodeURIComponent(ref)}`;
const refOf = (outcome) => (outcome.purchaseId ? `p:${outcome.purchaseId}` : `s:${outcome.subscriptionId}`);
const parseRef = (ref) => {
    const match = /^(p|s):([0-9a-f-]{36})$/i.exec(String(ref || ''));
    if (!match || !UUID.test(match[2])) throw new ApiError(400, 'Payment reference is missing');
    return match[1] === 'p' ? { purchaseId: match[2] } : { subscriptionId: match[2] };
};

// No card yet: the first Fix it package is the moment one is asked for.
const CARD_REQUIRED = Symbol('card required');
const rethrow = (error) => {
    if (error?.code === 'PAYMENT_METHOD_REQUIRED') return CARD_REQUIRED;
    throw error;
};

/* ------------------------------------------------------------------ Tasks page -- */

/**
 * Buy a package on the card saved at eStore Factory. Answers like SellerQI's own checkout ({ url })
 * so the Tasks page does not change: the url is the success page, which confirms it. When the bank
 * wants the buyer to approve (3-D Secure), `action` carries what Stripe.js needs on that page.
 */
const purchase = async (userId, sfUserId, { packageId, country, region, openTasks, monthlyRecoverable, atStakeCurrency } = {}) => {
    const pkg = getFixItPackage(packageId);
    if (!pkg) throw new ApiError(400, 'Unknown Fix it package');
    if (!country || !region) throw new ApiError(400, 'Pick a marketplace first, then choose a Fix it package for it.');
    const context = {
        openTasks: finiteOrNull(openTasks),
        monthlyRecoverable: finiteOrNull(monthlyRecoverable),
        atStakeCurrency: typeof atStakeCurrency === 'string' ? atStakeCurrency.slice(0, 5) : null,
    };
    const outcome = await callEsf('POST', '/billing/sellerqi/purchases', { body: { sfUserId, packageId: pkg.id, country, region, context } }).catch(rethrow);
    // The Tasks page goes wherever `url` points: here, to save a card, then back to choose the package again.
    if (outcome === CARD_REQUIRED) {
        logger.info(`[FixItEsf] ${userId} has no card yet: sent to save one before ${pkg.id}`);
        return { url: cardPageUrl(), billedBy: 'esf', status: 'card_required' };
    }
    logger.info(`[FixItEsf] ${userId} bought ${pkg.id} for ${country}-${region} through eStore Factory: ${outcome?.status}`);
    if (outcome.status === 'failed') throw new ApiError(402, outcome.message || 'Your card was declined. Update it on your eStore Factory account and try again.');
    if (outcome.status === 'paid') await enrollQuietly(userId);
    return {
        url: successUrl(refOf(outcome)),
        billedBy: 'esf',
        status: outcome.status,
        ...(outcome.status === 'requires_action' ? { action: { clientSecret: outcome.clientSecret, publishableKey: outcome.publishableKey } } : {}),
    };
};

/** The success page: where the payment stands (it settles the purchase at eStore Factory too). */
const confirm = async (userId, sfUserId, ref) => {
    const outcome = await callEsf('POST', '/billing/sellerqi/purchases/confirm', { body: { sfUserId, ...parseRef(ref) } });
    if (outcome.status === 'requires_action') {
        return { status: 'requires_action', action: { clientSecret: outcome.clientSecret, publishableKey: outcome.publishableKey } };
    }
    if (outcome.status === 'failed') return { status: 'failed', message: outcome.message || 'The payment did not go through.' };
    if (outcome.status !== 'paid') return { status: 'processing' };

    // Before answering: the next page loads their profile, and the ESF pages must already be open.
    await enrollQuietly(userId);
    const pkg = getFixItPackage(outcome.packageId);
    const subscription = outcome.subscriptionId
        ? await FixItSubscription.findOne({ esfSubscriptionId: outcome.subscriptionId }).select('currentPeriodEnd').lean()
        : null;
    const esfAccessShared = await require('./FixItEsfAccess.js').isShared(userId).catch(() => true);
    return {
        status: 'paid',
        esfAccessShared,
        purchase: {
            billing: outcome.billing,
            packageId: outcome.packageId,
            packageName: pkg?.name || outcome.packageId,
            tasks: pkg?.tasks ?? null,
            amount: pkg?.priceUsd ?? null,
            currency: 'USD',
            paidAt: new Date(),
            renewsAt: subscription?.currentPeriodEnd || null,
        },
    };
};

const availability = async (sfUserId, country, region) => {
    if (!country || !region) {
        return { country, region, packages: Object.fromEntries(FIX_IT_PACKAGES.map((p) => [p.id, { available: true, reason: null }])) };
    }
    return callEsf('GET', '/billing/sellerqi/availability', { query: { sfUserId, country, region } });
};

/** Same shape as FixItSubscriptionService.listForUser; ids are eStore Factory's. */
const listSubscriptions = (sfUserId) => callEsf('GET', '/billing/sellerqi/subscriptions', { query: { sfUserId } });

const setCancelAtPeriodEnd = (sfUserId, id, value) => {
    if (!UUID.test(String(id || ''))) throw new ApiError(404, 'Fix it subscription not found');
    return callEsf('POST', `/billing/sellerqi/subscriptions/${encodeURIComponent(id)}/${value ? 'cancel' : 'resume'}`, { body: { sfUserId } });
};

const enrollQuietly = async (userId) => {
    try {
        await require('./FixItEsfClient.js').enroll(userId);
    } catch (error) {
        logger.warn(`[FixItEsf] could not make ${userId} an ESF client: ${error.message}`);
    }
};

/* ----------------------------------------------------- pushed by eStore Factory -- */

const accountOf = async (sfUserId) => {
    const user = UUID.test(String(sfUserId || '')) ? await User.findOne({ sfUserId: String(sfUserId).toLowerCase() }).select('_id').lean() : null;
    if (!user) throw new ApiError(404, 'Unknown person: their SellerQI account has not been provisioned');
    return user._id;
};

/**
 * One paid period (the Trial, or one month of a subscription), or its refund. Keyed by eStore
 * Factory's purchase id, so a repeated message changes nothing. A paid one runs the same
 * after-payment work as SellerQI's own checkout.
 */
const applyPurchase = async (sfUserId, p) => {
    if (!p || !UUID.test(String(p.purchaseId || ''))) throw new ApiError(400, 'purchase.purchaseId is required');
    const pkg = getFixItPackage(p.packageId);
    if (!pkg) throw new ApiError(400, `Unknown Fix it package ${p.packageId}`);
    if (!['paid', 'refunded'].includes(p.status)) throw new ApiError(400, 'Only paid or refunded purchases are recorded');
    const userId = await accountOf(sfUserId);
    const monthly = p.billing === 'monthly';
    const key = `esf:${p.purchaseId}`;

    const result = await FixItPurchase.findOneAndUpdate(
        { stripeSessionId: key },
        {
            $setOnInsert: {
                userId,
                source: 'esf',
                esfPurchaseId: p.purchaseId,
                stripeSessionId: key,
                packageId: pkg.id,
                packageName: pkg.name,
                tasks: pkg.tasks,
                billing: monthly ? 'monthly' : 'one_time',
                period: monthly ? (Number(p.period) || 1) : null,
                periodEnd: date(p.periodEnd),
                country: p.country || null,
                region: p.region || null,
                amount: typeof p.amount === 'number' ? p.amount : pkg.priceUsd,
                currency: String(p.currency || 'USD').toUpperCase(),
                status: 'paid',
                paidAt: date(p.paidAt) || new Date(),
                stripeSubscriptionId: p.stripeSubscriptionId || null,
                stripeInvoiceId: p.stripeInvoiceId || null,
                stripePaymentIntentId: p.stripePaymentIntentId || null,
                cardBrand: p.card?.brand || null,
                cardLast4: p.card?.last4 ? String(p.card.last4).slice(-4) : null,
                openTasks: finiteOrNull(p.context?.openTasks),
                monthlyRecoverable: finiteOrNull(p.context?.monthlyRecoverable),
                atStakeCurrency: typeof p.context?.atStakeCurrency === 'string' ? p.context.atStakeCurrency.slice(0, 5) : null,
            },
        },
        { upsert: true, new: true, includeResultMetadata: true }
    );
    const row = result.value;
    const created = !result.lastErrorObject?.updatedExisting;

    const refunded = Number(p.amountRefunded) || 0;
    if (p.status === 'refunded' || refunded > 0) {
        await FixItPurchase.updateOne({ _id: row._id }, { $set: {
            amountRefunded: refunded,
            ...(p.status === 'refunded' ? { status: 'refunded', refundedAt: date(p.refundedAt) || new Date() } : {}),
        } });
        logger.info(`[FixItEsf] purchase ${row._id} ${p.status === 'refunded' ? 'refunded' : 'partly refunded'} at eStore Factory`);
    }
    if (p.status !== 'paid') return { purchaseId: String(row._id), created };

    if (created) {
        logger.info(`[FixItEsf] purchase ${row._id} paid at eStore Factory: ${pkg.id}${monthly ? ` month ${row.period}` : ''} for ${userId}`);
        await PaymentLogs.logEvent({
            userId,
            eventType: 'STRIPE_PAYMENT_SUCCESS',
            paymentGateway: 'STRIPE',
            status: 'SUCCESS',
            amount: row.amount ?? undefined,
            currency: row.currency,
            paymentId: row.stripePaymentIntentId || undefined,
            orderId: key,
            message: `Fix it package paid at eStore Factory: ${pkg.name} (${pkg.tasks} tasks)${monthly ? `, month ${row.period}` : ''}`,
            source: 'SYSTEM',
            metadata: { purchaseType: 'fixit', packageId: pkg.id, billedBy: 'esf' },
        }).catch((error) => logger.warn(`[FixItEsf] payment log not written for ${row._id}: ${error.message}`));
    }
    // Every step in it is claimed once, so a repeat is harmless and also retries what failed.
    Checkout().runInBackground(row._id);
    return { purchaseId: String(row._id), created };
};

/**
 * A subscription state. `seq` orders them: an older state that arrives late is ignored. Tells
 * support once about a cancellation and updates the Zoho work order, as SellerQI's own does.
 */
const applySubscription = async (sfUserId, s) => {
    if (!s || !s.stripeSubscriptionId || !s.esfSubscriptionId) throw new ApiError(400, 'subscription.stripeSubscriptionId and esfSubscriptionId are required');
    const pkg = getFixItPackage(s.packageId);
    if (!pkg || pkg.billing !== 'monthly') throw new ApiError(400, `Unknown Fix it subscription package ${s.packageId}`);
    const userId = await accountOf(sfUserId);
    const seq = Number(s.seq) || 0;

    const existing = await FixItSubscription.findOne({ stripeSubscriptionId: s.stripeSubscriptionId }).select('esfSeq userId').lean();
    if (existing && String(existing.userId) !== String(userId)) throw new ApiError(409, 'That subscription belongs to another account');
    if (existing?.esfSeq !== null && existing?.esfSeq !== undefined && seq <= existing.esfSeq) return { applied: false, reason: 'stale' };

    const cancelling = Boolean(s.cancelAtPeriodEnd) || s.status === 'canceled';
    const set = {
        status: String(s.status || 'incomplete'),
        cancelAtPeriodEnd: Boolean(s.cancelAtPeriodEnd),
        currentPeriodEnd: date(s.currentPeriodEnd),
        canceledAt: date(s.canceledAt),
        endedAt: date(s.endedAt),
        esfSeq: seq,
        // A seller who resumes, then cancels again, is a new cancellation to report.
        ...(cancelling ? {} : { cancelNotifiedAt: null }),
    };
    const filter = existing
        ? { _id: existing._id, $or: [{ esfSeq: null }, { esfSeq: { $lt: seq } }] }
        : { stripeSubscriptionId: s.stripeSubscriptionId };
    let doc;
    try {
        doc = await FixItSubscription.findOneAndUpdate(filter, {
            $set: set,
            $setOnInsert: {
                userId,
                source: 'esf',
                esfSubscriptionId: s.esfSubscriptionId,
                stripeSubscriptionId: s.stripeSubscriptionId,
                packageId: pkg.id,
                packageName: pkg.name,
                tasks: pkg.tasks,
                priceUsd: typeof s.priceUsd === 'number' ? s.priceUsd : pkg.priceUsd,
                country: s.country || null,
                region: s.region || null,
                startedAt: date(s.startedAt) || new Date(),
            },
        }, { upsert: !existing, new: true }).lean();
    } catch (error) {
        if (error?.code === 11000) return applySubscription(sfUserId, s); // created by a parallel delivery: apply against it
        throw error;
    }
    if (!doc) return { applied: false, reason: 'stale' }; // a newer state landed in between

    if (cancelling) await Subscriptions().notifyCancellationOnce(doc);
    await Promise.resolve()
        .then(() => require('./FixItZohoService.js').onSubscriptionChanged(doc))
        .catch((error) => logger.warn(`[FixItEsf] work order not updated for ${s.stripeSubscriptionId}: ${error.message}`));
    logger.info(`[FixItEsf] subscription ${s.stripeSubscriptionId} is ${set.status}${set.cancelAtPeriodEnd ? ' (cancels at period end)' : ''} (seq ${seq})`);
    return { applied: true, subscriptionId: String(doc._id) };
};

/**
 * Stripe objects eStore Factory created (its metadata names esfUserId). SellerQI's own webhook must
 * leave them alone: eStore Factory handles them and tells SellerQI (applyPurchase / applySubscription).
 */
const isEsfBilled = (object) => [
    object?.metadata,
    object?.subscription_details?.metadata,
    object?.parent?.subscription_details?.metadata,
    object?.lines?.data?.[0]?.metadata,
].some((meta) => Boolean(meta?.esfUserId));

module.exports = {
    esfPersonOf,
    accountUrl,
    purchase,
    confirm,
    availability,
    listSubscriptions,
    setCancelAtPeriodEnd,
    applyPurchase,
    applySubscription,
    isEsfBilled,
};
