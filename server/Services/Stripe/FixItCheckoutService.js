/**
 * Buying a "Fix it" package through Stripe Checkout: the Trial as a one-time payment, Standard
 * and Accelerated as monthly subscriptions (renewals: FixItSubscriptionService).
 *
 *   start   — createFixItCheckout: the server picks the price (by lookup_key); the client only
 *             names the package. Never touches the seller's Subscription. Each package is sold
 *             per marketplace (FixItAvailability): the Trial once, a monthly one while not live.
 *   finish  — completeFixItPurchase: called by BOTH the webhook (checkout.session.completed) and
 *             the success page (/fix-it/confirm). Either may arrive first or alone, so it is
 *             idempotent, and the support email is claimed atomically so it goes out once.
 *   then    — runAfterPayment (background): the buyer gets an acknowledgement (first payment
 *             only), an ESF client's purchase becomes a task in their Zoho project
 *             (FixItZohoService), then support and the admins are emailed with the outcome.
 *   refund  — handleFixItRefund: a refunded package charge marks the purchase, and must never
 *             reach the subscription refund logic (same Stripe customer for PRO sellers).
 */
const StripeService = require('./StripeService.js');
const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
const User = require('../../models/user-auth/userModel.js');
const Subscription = require('../../models/user-auth/SubscriptionModel.js');
const PaymentLogs = require('../../models/system/PaymentLogsModel.js');
const FixItSubscription = require('../../models/system/FixItSubscriptionModel.js');
const { getFixItPackage, productName, isMonthly, priceMatches } = require('./fixItPackages.js');
const { sendFixItPurchaseEmail } = require('../Email/SendFixItPurchaseEmail.js');
const { sendFixItAcknowledgementEmail } = require('../Email/SendFixItAcknowledgementEmail.js');
const { availabilityFor, refusalMessage } = require('./FixItAvailability.js');
const { addFixItTaskToZoho } = require('./FixItZohoService.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const PURCHASE_TYPE = 'fixit';
// Lazy: FixItSubscriptionService requires this module (runInBackground) too.
const FixItSubscriptionService = () => require('./FixItSubscriptionService.js');
const stripe = () => StripeService.stripe;

const frontendBase = () => {
    const base = process.env.FRONTEND_URL || 'http://localhost:3000';
    return (/^https?:\/\//.test(base) ? base : `https://${base}`).replace(/\/+$/, '');
};

const priceCache = new Map();
/**
 * The Stripe Price for a package, by lookup_key. Refuses one whose amount or currency differs
 * from the server's list — better no sale than charging a price nobody agreed to.
 */
const resolvePrice = async (pkg) => {
    if (priceCache.has(pkg.id)) return priceCache.get(pkg.id);
    const { data } = await stripe().prices.list({ lookup_keys: [pkg.lookupKey], active: true, limit: 1 });
    const price = data?.[0];
    if (!price) {
        logger.error(`[FixIt] no active Stripe price with lookup_key ${pkg.lookupKey} — run server/scripts/createFixItStripePrices.js`);
        throw new ApiError(503, 'Fix it packages cannot be bought right now. Please contact support.');
    }
    if (!priceMatches(price, pkg)) {
        logger.error(`[FixIt] Stripe price ${price.id} (${price.unit_amount} ${price.currency}, ${price.type}) does not match ${pkg.id} $${pkg.priceUsd}`);
        throw new ApiError(503, 'Fix it packages cannot be bought right now. Please contact support.');
    }
    priceCache.set(pkg.id, price.id);
    return price.id;
};

/**
 * Reuse the seller's Stripe customer: their subscription's (createOrGetCustomer), else the one
 * from an earlier package — so a LITE seller buying twice does not get two customers.
 */
const customerFor = async (user) => {
    // eStore Factory people: their one eStore Factory customer (the one BidBison and Refunzo bill), so every
    // payment of theirs is on one customer, with one card and one invoice history.
    if (user.sfUserId) {
        const billing = require('../Billing/index.js');
        const { ensureCustomer } = require('../Billing/BillingAccounts.js');
        if (billing.gateway()) return { id: await ensureCustomer(billing.gateway(), user._id) };
    }
    const hasSubscriptionCustomer = await Subscription.exists({ userId: user._id, stripeCustomerId: { $nin: [null, ''] } });
    if (!hasSubscriptionCustomer) {
        const earlier = await FixItPurchase.findOne({ userId: user._id, stripeCustomerId: { $ne: null } })
            .sort({ createdAt: -1 }).select('stripeCustomerId').lean();
        if (earlier?.stripeCustomerId) {
            try {
                const customer = await stripe().customers.retrieve(earlier.stripeCustomerId);
                if (customer && !customer.deleted) return customer;
            } catch (_) { /* gone: make a new one below */ }
        }
    }
    return StripeService.createOrGetCustomer(user._id, user.email, `${user.firstName || ''} ${user.lastName || ''}`.trim());
};

/** Close this seller's still-open checkouts for the same package and marketplace. */
const expireOpenCheckouts = async (userId, packageId, country, region) => {
    const open = await FixItPurchase.find({ userId, packageId, country, region, status: 'pending' }).select('stripeSessionId').lean();
    for (const row of open) {
        try {
            await stripe().checkout.sessions.expire(row.stripeSessionId);
        } catch (error) {
            // Already completed or expired in Stripe: the webhook settles it; only a still-pending
            // row whose session is gone is marked below.
            logger.info(`[FixIt] could not expire session ${row.stripeSessionId}: ${error.message}`);
            continue;
        }
        await FixItPurchase.updateOne({ _id: row._id, status: 'pending' }, { $set: { status: 'expired' } });
    }
};

const finiteOrNull = (value) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);

/**
 * @returns {Promise<{ url: string, sessionId: string }>}
 */
const createFixItCheckout = async (userId, { packageId, openTasks, monthlyRecoverable, atStakeCurrency, country = null, region = null } = {}) => {
    const pkg = getFixItPackage(packageId);
    if (!pkg) throw new ApiError(400, 'Unknown Fix it package');
    if (!process.env.STRIPE_SECRET_KEY) throw new ApiError(503, 'Payments are not configured');

    // The team works on one marketplace's tasks, and every package is sold per marketplace.
    if (!country || !region) throw new ApiError(400, 'Pick a marketplace first, then choose a Fix it package for it.');

    const user = await User.findById(userId).select('firstName lastName email sfUserId').lean();
    if (!user) throw new ApiError(404, 'User not found');

    // Trial: once per marketplace. Standard/Accelerated: not while live in this marketplace.
    const availability = await availabilityFor(user._id, country, region);
    const refusal = refusalMessage(pkg, availability[pkg.id], country, region);
    if (refusal) throw new ApiError(409, refusal);

    const priceId = await resolvePrice(pkg);
    const customer = await customerFor(user);
    // A checkout left open in another tab could otherwise be paid as well: close it first.
    await expireOpenCheckouts(user._id, pkg.id, country, region);
    // The marketplace rides on the session AND the subscription, so every webhook knows it.
    const metadata = { userId: String(user._id), purchaseType: PURCHASE_TYPE, packageId: pkg.id, country, region };
    const base = frontendBase();

    const session = await stripe().checkout.sessions.create({
        mode: isMonthly(pkg) ? 'subscription' : 'payment',
        customer: customer.id,
        line_items: [{ price: priceId, quantity: 1 }],
        metadata,
        ...(isMonthly(pkg)
            // The subscription carries purchaseType too: every renewal and status webhook is
            // routed by it, away from the SellerQI-plan handlers.
            ? { subscription_data: { metadata, description: productName(pkg) } }
            // receipt_email makes Stripe send the seller a receipt whatever the dashboard setting.
            : { payment_intent_data: { metadata, description: productName(pkg), ...(user.email ? { receipt_email: user.email } : {}) } }),
        allow_promotion_codes: true,
        success_url: `${base}/fix-it/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/seller-central-checker/tasks?fixit=cancelled`,
    });

    await FixItPurchase.create({
        userId: user._id,
        packageId: pkg.id,
        packageName: pkg.name,
        tasks: pkg.tasks,
        amount: pkg.priceUsd,
        currency: 'USD',
        stripeSessionId: session.id,
        stripeCustomerId: customer.id,
        billing: pkg.billing,
        period: isMonthly(pkg) ? 1 : null,
        country,
        region,
        openTasks: finiteOrNull(openTasks),
        monthlyRecoverable: finiteOrNull(monthlyRecoverable),
        atStakeCurrency: typeof atStakeCurrency === 'string' ? atStakeCurrency.slice(0, 5) : null,
    });
    await PaymentLogs.logEvent({
        userId: user._id,
        eventType: 'STRIPE_CHECKOUT_CREATED',
        paymentGateway: 'STRIPE',
        status: 'PENDING',
        amount: pkg.priceUsd,
        currency: 'USD',
        orderId: session.id,
        message: `Fix it checkout started: ${pkg.name} ($${pkg.priceUsd})`,
        source: 'API',
        metadata: { purchaseType: PURCHASE_TYPE, packageId: pkg.id },
    });
    logger.info(`[FixIt] checkout ${session.id} started for ${user._id}: ${pkg.id}`);
    return { url: session.url, sessionId: session.id };
};

/** Send the support email once; release the claim if it fails so the other path retries. */
const notifySupportOnce = async (purchase) => {
    const claimed = await FixItPurchase.findOneAndUpdate(
        { _id: purchase._id, supportNotifiedAt: null },
        { $set: { supportNotifiedAt: new Date() } },
        { new: true }
    ).lean();
    if (!claimed) return false;
    const sent = await sendFixItPurchaseEmail(claimed);
    if (!sent) {
        await FixItPurchase.updateOne({ _id: purchase._id }, { $set: { supportNotifiedAt: null } });
        return false;
    }
    return true;
};

/** The buyer's acknowledgement, first payment only, once; released if it fails so a later path retries. */
const acknowledgeBuyerOnce = async (purchaseId) => {
    const claimed = await FixItPurchase.findOneAndUpdate(
        { _id: purchaseId, status: 'paid', userAckSentAt: null, $or: [{ period: null }, { period: { $lte: 1 } }] },
        { $set: { userAckSentAt: new Date() } },
        { new: true }
    ).lean();
    if (!claimed) return false;
    const sent = await sendFixItAcknowledgementEmail(claimed);
    if (!sent) {
        await FixItPurchase.updateOne({ _id: purchaseId }, { $set: { userAckSentAt: null } });
        return false;
    }
    return true;
};

/** A 'running' Zoho claim this old was abandoned (a crash or a deploy mid-way) and is taken over. */
const ZOHO_CLAIM_STALE_MS = 10 * 60 * 1000;

/** The Zoho task for an ESF client's purchase — once, however many paths arrive. */
const runZohoOnce = async (purchaseId) => {
    const now = new Date();
    const claimed = await FixItPurchase.findOneAndUpdate(
        { _id: purchaseId, $or: [
            { zohoStatus: null },
            { zohoStatus: 'running', zohoClaimedAt: { $lt: new Date(now.getTime() - ZOHO_CLAIM_STALE_MS) } },
        ] },
        { $set: { zohoStatus: 'running', zohoClaimedAt: now } },
        { new: true }
    ).lean();
    if (!claimed) return;
    const outcome = await addFixItTaskToZoho(claimed);
    await FixItPurchase.updateOne({ _id: purchaseId }, { $set: {
        zohoStatus: outcome.status,
        zohoError: outcome.error || null,
        zohoProjectId: outcome.projectId || null,
        zohoProjectName: outcome.projectName || null,
        zohoProjectSource: outcome.projectSource || null,
        zohoTaskId: outcome.taskId || null,
        zohoTaskName: outcome.taskName || null,
    } });
};

/**
 * After payment: the Zoho task (ESF clients), then the support email — which reports what
 * happened in Zoho, so it waits for that step. Runs in the background so neither the webhook
 * (Stripe wants a quick answer) nor the success page waits on Zoho and the AI.
 */
const runAfterPayment = async (purchaseId) => {
    // The buyer hears from us straight away, whatever happens in Zoho.
    try {
        await acknowledgeBuyerOnce(purchaseId);
    } catch (error) {
        logger.warn(`[FixIt] acknowledgement for ${purchaseId} failed: ${error.message}`);
    }
    // Already done in completeFixItPurchase; again here for renewals and as a retry.
    const paid = await FixItPurchase.findById(purchaseId).select('userId stripePaymentIntentId paidAt').lean().catch(() => null);
    if (paid?.userId) await enrollBuyer(paid.userId, purchaseId);
    // The admin panel shows them as "Card Added", with the card's brand and last 4.
    if (paid) await require('./FixItCard.js').recordCardFromPurchase(paid);
    try {
        await runZohoOnce(purchaseId);
    } catch (error) {
        logger.error(`[FixIt] Zoho step for ${purchaseId} crashed: ${error.message}`);
        await FixItPurchase.updateOne({ _id: purchaseId, zohoStatus: 'running' }, { $set: { zohoStatus: 'failed', zohoError: String(error.message).slice(0, 300) } }).catch(() => {});
    }
    const current = await FixItPurchase.findById(purchaseId).lean();
    // Another path holds the Zoho claim right now; it sends the email when it is done.
    if (!current || current.zohoStatus === 'running') return;
    await notifySupportOnce(current);
};

/** Any Fix it purchase makes the buyer an ESF client, for good (FixItEsfClient). Never throws. */
const enrollBuyer = async (userId, purchaseId) => {
    try {
        await require('./FixItEsfClient.js').enroll(userId);
    } catch (error) {
        logger.warn(`[FixIt] could not make the buyer of ${purchaseId} an ESF client: ${error.message}`);
    }
};

/** In-flight background runs, so tests (and a graceful shutdown) can wait for them. */
const inFlight = new Set();
const runInBackground = (purchaseId) => {
    const run = new Promise((resolve) => setImmediate(resolve))
        .then(() => runAfterPayment(purchaseId))
        .catch((error) => logger.error(`[FixIt] after-payment work for ${purchaseId} failed: ${error.message}`))
        .finally(() => inFlight.delete(run));
    inFlight.add(run);
    return run;
};
const drainBackground = () => Promise.all([...inFlight]);

/**
 * Record a paid Checkout session and tell support. Safe to call any number of times.
 * @param {object} session  a Stripe Checkout Session with metadata.purchaseType === 'fixit'
 * @param {{ source: 'WEBHOOK'|'API', webhookEventId?: string }} opts
 * @returns {Promise<object|null>} the purchase, or null while the payment is not complete
 */
const completeFixItPurchase = async (session, { source = 'API', webhookEventId = null } = {}) => {
    if (session?.metadata?.purchaseType !== PURCHASE_TYPE) return null;
    if (session.payment_status !== 'paid') {
        logger.info(`[FixIt] session ${session.id} is ${session.payment_status}, not recording yet`);
        return null;
    }
    const pkg = getFixItPackage(session.metadata.packageId);
    const idOf = (v) => (typeof v === 'string' ? v : v?.id || null);
    const customerId = idOf(session.customer);
    const subscriptionId = idOf(session.subscription);
    const invoiceId = idOf(session.invoice);
    // A subscription's first payment is an invoice; its payment intent (for matching a later
    // refund) hangs off the invoice's payments since API 2025-03-31.basil.
    const paymentIntentId = idOf(session.payment_intent)
        || (invoiceId ? await FixItSubscriptionService().paymentIntentOfInvoice(invoiceId) : null);
    const amount = typeof session.amount_total === 'number' ? session.amount_total / 100 : null;

    let purchase = await FixItPurchase.findOne({ stripeSessionId: session.id });
    if (!purchase) {
        // The row written at checkout is missing (it should not be) — rebuild it from Stripe.
        purchase = await FixItPurchase.findOneAndUpdate(
            { stripeSessionId: session.id },
            { $setOnInsert: {
                userId: session.metadata.userId,
                packageId: pkg?.id || session.metadata.packageId,
                packageName: pkg?.name || session.metadata.packageId,
                tasks: pkg?.tasks || 0,
                stripeSessionId: session.id,
                country: session.metadata.country || null,
                region: session.metadata.region || null,
            } },
            { upsert: true, new: true }
        );
    }
    if (purchase.status === 'refunded') return purchase.toObject();

    const transitioned = await FixItPurchase.findOneAndUpdate(
        { _id: purchase._id, status: { $in: ['pending', 'expired'] } },
        { $set: {
            status: 'paid',
            paidAt: new Date(),
            amount,
            currency: (session.currency || 'usd').toUpperCase(),
            stripePaymentIntentId: paymentIntentId,
            stripeCustomerId: customerId || purchase.stripeCustomerId,
            ...(subscriptionId ? { billing: 'monthly', period: 1, stripeSubscriptionId: subscriptionId, stripeInvoiceId: invoiceId } : {}),
        } },
        { new: true }
    );
    // The subscription record exists from the first payment, whichever webhook comes first.
    if (subscriptionId) await FixItSubscriptionService().syncFromStripe(subscriptionId).catch((error) => logger.warn(`[FixIt] could not read subscription ${subscriptionId}: ${error.message}`));
    const current = transitioned || await FixItPurchase.findById(purchase._id);

    if (transitioned || webhookEventId) {
        const log = {
            userId: current.userId,
            eventType: 'STRIPE_PAYMENT_SUCCESS',
            paymentGateway: 'STRIPE',
            status: 'SUCCESS',
            amount: current.amount ?? undefined,
            currency: current.currency,
            paymentId: paymentIntentId,
            orderId: session.id,
            message: `Fix it package paid: ${current.packageName} (${current.tasks} tasks)`,
            source,
            metadata: { purchaseType: PURCHASE_TYPE, packageId: current.packageId },
        };
        if (webhookEventId) await PaymentLogs.logWebhookEvent({ ...log, webhookEventId });
        else await PaymentLogs.logEvent(log);
    }
    if (transitioned) {
        logger.info(`[FixIt] purchase ${current._id} paid (${source}): ${current.packageId} for ${current.userId}`);
        await flagIfDuplicate(current);
    }

    // Before answering: the page the buyer lands on next loads their profile, and the ESF pages
    // must already be open to them — not only after the background work has caught up.
    if (current.status === 'paid' && current.userId) await enrollBuyer(current.userId, current._id);

    runInBackground(current._id);
    return current.toObject();
};

/**
 * Last safeguard: the same package already paid for this marketplace (a Trial) or live there
 * (another subscription to it) means two checkouts both went through. Flag it for the team —
 * refunding is a human decision.
 */
const flagIfDuplicate = async (purchase) => {
    if (!purchase?.country || !purchase?.region) return;
    const where = { userId: purchase.userId, country: purchase.country, region: purchase.region, packageId: purchase.packageId };
    const other = purchase.billing === 'monthly'
        ? await FixItSubscription.exists({ ...where, status: { $in: FixItSubscription.LIVE_STATUSES }, stripeSubscriptionId: { $ne: purchase.stripeSubscriptionId } })
        : await FixItPurchase.exists({ ...where, status: 'paid', _id: { $ne: purchase._id } });
    if (!other) return;
    logger.warn(`[FixIt] purchase ${purchase._id}: ${purchase.packageId} was already bought for ${purchase.country} (${purchase.region}) — flagged as a possible duplicate`);
    await FixItPurchase.updateOne({ _id: purchase._id }, { $set: { duplicate: true } });
    if (typeof purchase.set === 'function') purchase.set('duplicate', true);
};

/**
 * Success page: check the session is this seller's and record it if paid.
 * @returns {Promise<{ status: 'paid'|'processing', purchase?: object }>}
 */
const confirmFixItPurchase = async (sessionId, userId) => {
    if (!sessionId || !/^cs_[A-Za-z0-9_]+$/.test(String(sessionId))) throw new ApiError(400, 'Session ID is required');
    let session;
    try {
        session = await stripe().checkout.sessions.retrieve(sessionId);
    } catch (err) {
        throw new ApiError(404, 'Checkout session not found');
    }
    if (session?.metadata?.purchaseType !== PURCHASE_TYPE || session.metadata.userId !== String(userId)) {
        throw new ApiError(403, 'Session does not belong to this user');
    }
    const purchase = await completeFixItPurchase(session, { source: 'API' });
    if (!purchase || purchase.status !== 'paid') return { status: 'processing' };
    const subscription = purchase.stripeSubscriptionId
        ? await FixItSubscription.findOne({ stripeSubscriptionId: purchase.stripeSubscriptionId }).select('currentPeriodEnd').lean()
        : null;
    // Not shared yet: the success page sends them to the access guide.
    const esfAccessShared = await require('./FixItEsfAccess.js').isShared(userId).catch(() => true);
    return {
        status: 'paid',
        esfAccessShared,
        purchase: {
            billing: purchase.billing || 'one_time',
            packageId: purchase.packageId,
            packageName: purchase.packageName,
            tasks: purchase.tasks,
            amount: purchase.amount,
            currency: purchase.currency,
            paidAt: purchase.paidAt,
            renewsAt: subscription?.currentPeriodEnd || null,
        },
    };
};

/** An abandoned checkout: mark the pending row so it is not mistaken for an open order. */
const expireFixItCheckout = async (session) => {
    if (session?.metadata?.purchaseType !== PURCHASE_TYPE) return false;
    await FixItPurchase.updateOne({ stripeSessionId: session.id, status: 'pending' }, { $set: { status: 'expired' } });
    return true;
};

/**
 * A refunded charge. Returns true when it belonged to a Fix it package (handled here, and the
 * caller must stop), false when it is someone else's business (subscriptions).
 */
const handleFixItRefund = async (charge, webhookEventId = null) => {
    const paymentIntentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    const purchase = paymentIntentId ? await FixItPurchase.findOne({ stripePaymentIntentId: paymentIntentId }) : null;
    if (!purchase && charge.metadata?.purchaseType !== PURCHASE_TYPE) return false;

    const isFullRefund = charge.amount_refunded >= charge.amount;
    if (purchase) {
        await FixItPurchase.updateOne({ _id: purchase._id }, { $set: {
            amountRefunded: charge.amount_refunded / 100,
            ...(isFullRefund ? { status: 'refunded', refundedAt: new Date() } : {}),
        } });
    }
    await PaymentLogs.logWebhookEvent({
        userId: purchase?.userId || charge.metadata?.userId,
        eventType: 'STRIPE_CHARGE_REFUNDED',
        paymentGateway: 'STRIPE',
        status: 'SUCCESS',
        paymentId: charge.id,
        amount: charge.amount_refunded / 100,
        currency: (charge.currency || 'usd').toUpperCase(),
        message: `Fix it package ${isFullRefund ? 'fully' : 'partly'} refunded`,
        source: 'WEBHOOK',
        webhookEventId,
        metadata: { purchaseType: PURCHASE_TYPE, packageId: purchase?.packageId || charge.metadata?.packageId },
    });
    logger.info(`[FixIt] refund on ${charge.id} recorded (${isFullRefund ? 'full' : 'partial'}); subscription untouched`);
    return true;
};

module.exports = {
    PURCHASE_TYPE,
    createFixItCheckout,
    completeFixItPurchase,
    confirmFixItPurchase,
    expireFixItCheckout,
    handleFixItRefund,
    runAfterPayment,
    acknowledgeBuyerOnce,
    runInBackground,
    drainBackground,
    frontendBase,
    _priceCache: priceCache,
};
