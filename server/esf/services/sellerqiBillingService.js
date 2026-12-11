const { createHash } = require('crypto');
const { z } = require('zod');
const { COUNTRY_PATTERN, FIX_IT_PACKAGE_KEYS, FIX_IT_PACKAGES, FIX_IT_REGIONS, LIVE_PACKAGE_STATUSES, SELLERQI_APP, fixItDescription, fixItPackage, priceMatches } = require('../billing/sellerqiPackages.js');
const { AccountRepository } = require('../repositories/accountRepository.js');
const { AppPurchaseRepository } = require('../repositories/appPurchaseRepository.js');
const { BillingRepository } = require('../repositories/billingRepository.js');
const { IntegrationOutboxRepository } = require('../repositories/integrationOutboxRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
const { AuditService } = require('./auditService.js');
// SellerQI "Fix it" packages, sold on SellerQI's Tasks page and charged here on the card the person saved on eStore Factory's card
// page (one Stripe customer for every app). SellerQI asks for a purchase over the internal API; it never touches Stripe.
//
//   trial          a one-time PaymentIntent on the saved card. 3-D Secure, when the bank wants it, is confirmed in the browser with
//                  the client secret we return; the page then asks us to confirm (and the webhook does the same if it never does).
//   standard/acc.  a monthly subscription on the saved card (same 3-D Secure path for its first invoice); each paid invoice is a month.
//
// Every paid period becomes an app_purchases row and a `fixit.purchase` message to SellerQI, which runs its own after-payment work
// (acknowledgement email, ESF client, Zoho task, team email). Every subscription change is a `fixit.subscription` message.
const OUTBOX_FIXIT_PURCHASE = 'fixit.purchase';
const OUTBOX_FIXIT_SUBSCRIPTION = 'fixit.subscription';
const marketplaceSchema = {
    country: z.string().trim().toUpperCase().regex(COUNTRY_PATTERN, 'Unknown marketplace.'),
    region: z.enum(FIX_IT_REGIONS)
};
const purchaseSchema = z.object({
    packageId: z.enum(FIX_IT_PACKAGE_KEYS),
    ...marketplaceSchema,
    // What the seller was looking at (open tasks, money at stake): context for the team, never used for the price.
    context: z.object({
        openTasks: z.number().finite().nullable().optional(),
        monthlyRecoverable: z.number().finite().nullable().optional(),
        atStakeCurrency: z.string().max(5).nullable().optional()
    }).strict().optional()
}).strict();
const confirmSchema = z.union([
    z.object({ purchaseId: z.string().uuid() }).strict(),
    z.object({ subscriptionId: z.string().uuid() }).strict()
]);
const PRICE_CACHE_MS = 10 * 60 * 1000;
const at = (seconds) => (seconds ? new Date(seconds * 1000) : null);
const iso = (value) => (value ? new Date(value).toISOString() : null);
const isSellerqiSub = (sub) => sub.metadata?.app === SELLERQI_APP;
const where = (country, region) => `${country} (${region})`;
class SellerqiBillingService {
    constructor(deps) {
        this.prices = new Map();
        this.gateway = deps.gateway;
        this.publishableKey = deps.publishableKey;
        this.store = deps.store ?? new BillingRepository();
        this.purchases = deps.purchases ?? new AppPurchaseRepository();
        this.users = deps.users ?? new UserRepository();
        this.accounts = deps.accounts ?? new AccountRepository();
        this.push = deps.push ?? new IntegrationOutboxRepository();
        this.audit = deps.audit ?? new AuditService();
        this.now = deps.now ?? (() => Date.now());
    }
    stripe() {
        if (!this.gateway)
            throw new HttpError(503, 'Payments are not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        return this.gateway;
    }
    catalog() {
        return FIX_IT_PACKAGES.map((p) => ({ id: p.key, name: p.name, tasks: p.tasks, priceUsd: p.priceUsd, billing: p.billing }));
    }
    // ---- which packages this marketplace can still buy ----
    async availability(userId, input) {
        const { country, region } = z.object(marketplaceSchema).parse(input);
        const packages = Object.fromEntries(FIX_IT_PACKAGES.map((p) => [p.key, { available: true, reason: null }]));
        for (const pkg of FIX_IT_PACKAGES) {
            if (pkg.billing === 'one_time') {
                const paid = await this.purchases.firstPaidTrial(userId, SELLERQI_APP, pkg.key, country, region);
                if (paid)
                    packages[pkg.key] = { available: false, reason: 'purchased', purchasedAt: iso(paid.paidAt) };
            }
        }
        for (const sub of await this.purchases.listLiveSubscriptions(userId, SELLERQI_APP, country, region, LIVE_PACKAGE_STATUSES)) {
            if (sub.planKey && packages[sub.planKey])
                packages[sub.planKey] = { available: false, reason: 'active', subscriptionId: sub.id };
        }
        return { country, region, packages };
    }
    refusal(pkg, state, country, region) {
        if (!state || state.available)
            return null;
        return state.reason === 'purchased'
            ? `You've already used the Fix it ${pkg.name} for the ${where(country, region)} marketplace. It can be bought once per marketplace.`
            : `You already have the Fix it ${pkg.name} subscription for the ${where(country, region)} marketplace. You can manage or cancel it at the top of the Tasks page.`;
    }
    // ---- buying ----
    async priceId(pkg) {
        const cached = this.prices.get(pkg.key);
        if (cached && this.now() - cached.at < PRICE_CACHE_MS)
            return cached.id;
        const price = await this.stripe().findPriceByLookupKey(pkg.lookupKey);
        if (!price || !priceMatches(price, pkg)) {
            logger.error('Fix it package has no matching Stripe price', { package: pkg.key, lookupKey: pkg.lookupKey, found: price?.id ?? null });
            throw new HttpError(503, 'Fix it packages cannot be bought right now. Please contact support.', 'PACKAGE_UNAVAILABLE');
        }
        this.prices.set(pkg.key, { at: this.now(), id: price.id });
        return price.id;
    }
    async ensureCustomer(userId) {
        const existing = await this.store.findCustomer(userId);
        if (existing)
            return existing.stripeCustomerId;
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        const created = await this.stripe().createCustomer({ email: user.email, name: `${user.firstName} ${user.lastName}`.trim(), userId });
        return (await this.store.saveCustomer(userId, created.id)).stripeCustomerId;
    }
    async purchase(userId, input) {
        const body = purchaseSchema.parse(input);
        const pkg = fixItPackage(body.packageId);
        const gateway = this.stripe();
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        const card = await this.accounts.paymentMethod(userId);
        if (!card?.stripePaymentMethodId)
            throw new HttpError(400, 'Add a card on eStore Factory before buying a Fix it package.', 'PAYMENT_METHOD_REQUIRED');
        const customerId = await this.ensureCustomer(userId);
        // A missed webhook must not let a second monthly package start next to a live one: read this person's Stripe subscriptions first.
        if (pkg.billing === 'monthly')
            await this.refreshSubscriptions(userId, customerId);
        const { packages } = await this.availability(userId, body);
        const refusal = this.refusal(pkg, packages[pkg.key], body.country, body.region);
        if (refusal)
            throw new HttpError(409, refusal, 'PACKAGE_UNAVAILABLE');
        const priceId = await this.priceId(pkg);
        const context = body.context ? JSON.stringify(body.context) : null;
        const outcome = pkg.billing === 'one_time'
            ? await this.chargeOneTime(userId, user.email, customerId, card.stripePaymentMethodId, pkg, body.country, body.region, context)
            : await this.startMonthly(userId, customerId, card.stripePaymentMethodId, pkg, priceId, body.country, body.region, context);
        await this.audit.record('fixit_purchase_started', { userId, detail: { app: SELLERQI_APP, package: pkg.key, country: body.country, region: body.region, status: outcome.status } });
        return outcome;
    }
    async chargeOneTime(userId, email, customerId, paymentMethodId, pkg, country, region, context) {
        const gateway = this.stripe();
        // An earlier try left waiting for 3-D Secure (another tab, a closed window): close it so only one can ever be paid.
        for (const open of await this.purchases.pendingOneTime(userId, SELLERQI_APP, pkg.key, country, region)) {
            if (open.stripePaymentIntentId)
                await gateway.cancelPaymentIntent(open.stripePaymentIntentId).catch((error) => logger.warn('Could not cancel an earlier Fix it charge', { error: String(error) }));
            await this.purchases.update(open.id, { status: 'canceled' });
        }
        // The same click sent twice within a minute is one charge (Stripe returns the same payment intent for the same key).
        const idempotencyKey = `esf-sqi-${createHash('sha256').update(`${userId}|${pkg.key}|${country}|${region}`).digest('hex').slice(0, 24)}-${Math.floor(this.now() / 60_000)}`;
        const pi = await gateway.chargeCard({
            customerId, paymentMethodId, amountCents: pkg.priceUsd * 100, currency: 'USD', description: fixItDescription(pkg), receiptEmail: email,
            metadata: { esfUserId: userId, app: SELLERQI_APP, packageId: pkg.key, country, region, purchaseType: 'fixit' }, idempotencyKey
        });
        const row = (await this.purchases.findByPaymentIntent(pi.id)) ?? await this.purchases.create({
            userId, app: SELLERQI_APP, packageKey: pkg.key, billing: 'one_time', country, region, status: 'pending',
            amountCents: pi.amountCents, currency: pi.currency, stripePaymentIntentId: pi.id, context
        });
        const settled = await this.settlePaymentIntent(row, pi);
        return {
            status: settled, packageId: pkg.key, billing: 'one_time', purchaseId: row.id, subscriptionId: null,
            clientSecret: settled === 'requires_action' ? pi.clientSecret : null, actionKind: settled === 'requires_action' ? 'payment' : null,
            publishableKey: settled === 'requires_action' ? this.publishableKey : null,
            message: settled === 'failed' ? pi.lastError ?? 'Your bank did not accept this card. Update your card on eStore Factory and try again.' : null
        };
    }
    async startMonthly(userId, customerId, paymentMethodId, pkg, priceId, country, region, context) {
        const gateway = this.stripe();
        // An earlier start left `incomplete` (3-D Secure never finished) for the same package and marketplace: end it first.
        for (const old of await this.purchases.listLiveSubscriptions(userId, SELLERQI_APP, country, region, ['incomplete'])) {
            if (old.planKey === pkg.key)
                await this.syncSubscription(userId, await gateway.cancelNow(old.stripeSubscriptionId));
        }
        const { sub, action } = await gateway.createSubscription({
            customerId, priceId, paymentMethodId, trialDays: 0, userId, planKey: pkg.key, description: fixItDescription(pkg),
            metadata: { esfUserId: userId, app: SELLERQI_APP, plan: pkg.key, packageId: pkg.key, country, region, purchaseType: 'fixit' }
        });
        const row = await this.syncSubscription(userId, sub, context);
        if (sub.latestInvoiceId && !action)
            await this.recordInvoice(userId, await gateway.getInvoice(sub.latestInvoiceId), sub, context);
        const status = action ? 'requires_action'
            : LIVE_PACKAGE_STATUSES.includes(sub.status) ? 'paid' : sub.status === 'incomplete' ? 'processing' : 'failed';
        return {
            status, packageId: pkg.key, billing: 'monthly', purchaseId: null, subscriptionId: row?.id ?? null,
            clientSecret: action?.clientSecret ?? null, actionKind: action ? 'payment' : null, publishableKey: action ? this.publishableKey : null,
            message: status === 'failed' ? 'Your bank did not accept this card. Update your card on eStore Factory and try again.' : null
        };
    }
    // After 3-D Secure in the browser: re-read from Stripe (never trusting the page) and settle.
    async confirm(userId, input) {
        const body = confirmSchema.parse(input);
        const gateway = this.stripe();
        if ('purchaseId' in body) {
            const row = await this.purchases.find(body.purchaseId);
            if (!row || row.userId !== userId || row.app !== SELLERQI_APP || !row.stripePaymentIntentId)
                throw new HttpError(404, 'Purchase not found.');
            const pi = await gateway.retrievePaymentIntent(row.stripePaymentIntentId);
            const status = await this.settlePaymentIntent(row, pi);
            return {
                status, packageId: row.packageKey, billing: 'one_time', purchaseId: row.id, subscriptionId: null,
                clientSecret: status === 'requires_action' ? pi.clientSecret : null, actionKind: status === 'requires_action' ? 'payment' : null,
                publishableKey: status === 'requires_action' ? this.publishableKey : null, message: status === 'failed' ? pi.lastError : null
            };
        }
        const row = await this.purchases.findSubscription(body.subscriptionId);
        if (!row || row.userId !== userId || row.app !== SELLERQI_APP)
            throw new HttpError(404, 'Subscription not found.');
        const sub = await gateway.getSubscription(row.stripeSubscriptionId);
        await this.syncSubscription(userId, sub);
        if (sub.latestInvoiceId)
            await this.recordInvoice(userId, await gateway.getInvoice(sub.latestInvoiceId), sub);
        const live = LIVE_PACKAGE_STATUSES.includes(sub.status);
        return {
            status: live ? 'paid' : sub.status === 'incomplete' ? 'processing' : 'failed', packageId: row.planKey ?? '', billing: 'monthly', purchaseId: null,
            subscriptionId: row.id, clientSecret: null, actionKind: null, publishableKey: null, message: null
        };
    }
    // ---- what Stripe says, into our tables and a message for SellerQI ----
    // The one place a one-time payment intent is turned into a purchase state. Safe to call any number of times.
    async settlePaymentIntent(row, pi) {
        if (pi.status === 'succeeded') {
            const transitioned = await this.purchases.markPaid(row.id, {
                paidAt: new Date(this.now()), amountCents: pi.amountCents, currency: pi.currency, cardBrand: pi.card?.brand?.slice(0, 16) ?? null, cardLast4: pi.card?.last4 ?? null
            });
            if (transitioned)
                await this.afterPaid(row.userId, row.id, `SQI-${row.id.slice(0, 8).toUpperCase()}`, pi.amountCents, pi.currency, fixItPackage(row.packageKey));
            return 'paid';
        }
        if (pi.status === 'requires_action' || pi.status === 'requires_confirmation')
            return 'requires_action';
        if (pi.status === 'processing')
            return 'processing';
        if (row.status === 'pending')
            await this.purchases.update(row.id, { status: pi.status === 'canceled' ? 'canceled' : 'failed' });
        return 'failed';
    }
    async afterPaid(userId, purchaseId, invoiceNumber, amountCents, currency, pkg) {
        // The account page's invoice list (every app's invoices in one place).
        await this.accounts.insertInvoice({
            id: purchaseId, userId, number: invoiceNumber.slice(0, 32), app: SELLERQI_APP, description: (pkg ? fixItDescription(pkg) : 'SellerQI Fix it').slice(0, 255),
            amountCents, currency, status: 'paid', issuedAt: new Date(this.now())
        });
        await this.push.add({ app: SELLERQI_APP, type: OUTBOX_FIXIT_PURCHASE, userId, aggregateId: purchaseId });
        logger.info('Fix it purchase paid', { userId, purchaseId, package: pkg?.key });
    }
    // Mirror a SellerQI package subscription (read from Stripe just now) and tell SellerQI.
    async syncSubscription(userId, sub, _context = null) {
        if (!isSellerqiSub(sub))
            return undefined;
        await this.store.upsertSubscription({
            userId, app: SELLERQI_APP, stripeSubscriptionId: sub.id, stripeCustomerId: sub.customerId, status: sub.status, planKey: sub.metadata.packageId ?? sub.metadata.plan ?? null,
            priceId: sub.priceId, billingInterval: sub.interval, amountCents: sub.amountCents, currency: sub.currency,
            currentPeriodStart: at(sub.currentPeriodStart), currentPeriodEnd: at(sub.currentPeriodEnd), trialStart: at(sub.trialStart), trialEnd: at(sub.trialEnd),
            cancelAtPeriodEnd: sub.cancelAtPeriodEnd, canceledAt: at(sub.canceledAt),
            country: sub.metadata.country ?? null, region: sub.metadata.region ?? null
        });
        const row = await this.store.findSubscription(sub.id);
        // `incomplete` subscriptions (3-D Secure not done yet) are nothing to SellerQI until they are paid.
        if (row && sub.status !== 'incomplete')
            await this.push.add({ app: SELLERQI_APP, type: OUTBOX_FIXIT_SUBSCRIPTION, userId, aggregateId: row.id });
        return row;
    }
    // A paid invoice of a package subscription is one paid month (the first one included). Once per invoice.
    async recordInvoice(userId, invoice, sub, context = null) {
        if (!isSellerqiSub(sub) || invoice.status !== 'paid' || invoice.amountPaidCents <= 0)
            return;
        if (await this.purchases.findByInvoice(invoice.id))
            return;
        const pkg = fixItPackage(sub.metadata.packageId ?? '');
        let row;
        try {
            row = await this.purchases.create({
                userId, app: SELLERQI_APP, packageKey: pkg?.key ?? String(sub.metadata.packageId ?? 'unknown').slice(0, 24), billing: 'monthly',
                country: sub.metadata.country ?? '', region: sub.metadata.region ?? '', status: 'paid', amountCents: invoice.amountPaidCents, currency: invoice.currency,
                stripeSubscriptionId: sub.id, stripeInvoiceId: invoice.id, period: (await this.purchases.countPaidMonths(sub.id)) + 1, periodEnd: at(invoice.periodEnd),
                cardBrand: sub.card?.brand?.slice(0, 16) ?? null, cardLast4: sub.card?.last4 ?? null, context,
                paidAt: at(invoice.paidAt) ?? new Date(this.now())
            });
        }
        catch (error) {
            // The page and the webhook recorded the same invoice at the same moment: the unique index kept one.
            if (String(error.code ?? error.cause?.code) === 'ER_DUP_ENTRY')
                return;
            throw error;
        }
        await this.afterPaid(userId, row.id, (invoice.number ?? invoice.id).slice(0, 32), invoice.amountPaidCents, invoice.currency, pkg);
    }
    // A refunded one-time charge (or a month's invoice payment). SellerQI is told so its records match.
    async recordRefund(paymentIntentId, refund) {
        const row = await this.purchases.findByPaymentIntent(paymentIntentId);
        if (!row || row.app !== SELLERQI_APP)
            return false;
        const full = refund.amountRefundedCents >= refund.amountCents;
        await this.purchases.update(row.id, { amountRefundedCents: refund.amountRefundedCents, ...(full ? { status: 'refunded', refundedAt: new Date(this.now()) } : {}) });
        await this.push.add({ app: SELLERQI_APP, type: OUTBOX_FIXIT_PURCHASE, userId: row.userId, aggregateId: row.id });
        return true;
    }
    // Webhooks can be missed: read this person's SellerQI subscriptions from Stripe before deciding anything about them.
    async refreshSubscriptions(userId, customerId) {
        try {
            for (const sub of await this.stripe().listSubscriptions(customerId))
                if (isSellerqiSub(sub))
                    await this.syncSubscription(userId, sub);
        }
        catch (error) {
            logger.warn('Could not refresh SellerQI subscriptions from Stripe', { userId, error: String(error) });
        }
    }
    // ---- the Tasks page: the seller's subscriptions ----
    async subscriptions(userId) {
        const rows = await this.purchases.listSubscriptions(userId, SELLERQI_APP);
        const live = (row) => LIVE_PACKAGE_STATUSES.includes(row.status);
        const key = (row) => `${row.country}|${row.region}|${row.planKey}`;
        const liveKeys = new Set(rows.filter(live).map(key));
        const seenEnded = new Set();
        // Every live one, plus the newest ended one of each package and marketplace with nothing live ("ended on ...").
        const shown = rows.filter((row) => {
            if (row.status === 'incomplete' || row.status === 'incomplete_expired')
                return false;
            if (live(row))
                return true;
            if (liveKeys.has(key(row)) || seenEnded.has(key(row)))
                return false;
            seenEnded.add(key(row));
            return true;
        });
        return Promise.all(shown.map(async (row) => this.subscriptionView(row)));
    }
    async subscriptionView(row) {
        const pkg = fixItPackage(row.planKey ?? '');
        return {
            id: row.id, packageId: row.planKey, packageName: pkg?.name ?? row.planKey, tasks: pkg?.tasks ?? null, priceUsd: row.amountCents / 100,
            country: row.country, region: row.region, status: row.status, live: LIVE_PACKAGE_STATUSES.includes(row.status),
            cancelAtPeriodEnd: row.cancelAtPeriodEnd, currentPeriodEnd: iso(row.currentPeriodEnd), endedAt: row.status === 'canceled' ? iso(row.canceledAt) : null,
            monthsPaid: await this.purchases.countPaidMonths(row.stripeSubscriptionId)
        };
    }
    // Cancel at the end of the paid month (the team keeps working until then; no refund), or undo that before the month ends.
    async setCancelAtPeriodEnd(userId, subscriptionId, value) {
        const row = z.string().uuid().safeParse(subscriptionId).success ? await this.purchases.findSubscription(subscriptionId) : undefined;
        if (!row || row.userId !== userId || row.app !== SELLERQI_APP)
            throw new HttpError(404, 'Fix it subscription not found.');
        if (!LIVE_PACKAGE_STATUSES.includes(row.status))
            throw new HttpError(409, 'This Fix it subscription has already ended.', 'SUBSCRIPTION_ENDED');
        const updated = await this.stripe().setCancelAtPeriodEnd(row.stripeSubscriptionId, value);
        await this.syncSubscription(userId, updated);
        await this.audit.record(value ? 'fixit_cancel_requested' : 'fixit_reactivated', { userId, detail: { app: SELLERQI_APP, package: row.planKey ?? '', country: row.country ?? '', region: row.region ?? '' } });
        return this.subscriptionView((await this.purchases.findSubscription(subscriptionId)));
    }
    // ---- Stripe webhook (BillingService routes every event that is not BidBison's here) ----
    async handleEvent(userId, event) {
        const gateway = this.stripe();
        if (event.type.startsWith('payment_intent.') && event.paymentIntentId) {
            const row = await this.purchases.findByPaymentIntent(event.paymentIntentId);
            if (!row || row.app !== SELLERQI_APP)
                return false;
            await this.settlePaymentIntent(row, await gateway.retrievePaymentIntent(event.paymentIntentId));
            return true;
        }
        if (event.type === 'charge.refunded' && event.paymentIntentId && event.refund)
            return this.recordRefund(event.paymentIntentId, event.refund);
        if (!event.subscriptionId)
            return false;
        const sub = await gateway.getSubscription(event.subscriptionId);
        if (!isSellerqiSub(sub))
            return false;
        if (event.type.startsWith('customer.subscription.')) {
            await this.syncSubscription(userId, sub);
            return true;
        }
        if (event.type.startsWith('invoice.')) {
            await this.syncSubscription(userId, sub);
            if (event.invoice && event.type === 'invoice.payment_succeeded')
                await this.recordInvoice(userId, event.invoice, sub);
            return true;
        }
        return false;
    }
}

module.exports = { OUTBOX_FIXIT_PURCHASE, OUTBOX_FIXIT_SUBSCRIPTION, SellerqiBillingService };
