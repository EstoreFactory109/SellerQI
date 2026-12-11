const { randomUUID } = require('crypto');
const { z } = require('zod');
const { BILLING_APP, BLOCKS_NEW_CHECKOUT, LIVE_STRIPE_STATUSES, PLAN_KEYS, TIERS, appPaymentStatus, formatMoney, hasAccess, mirrorStatus, planForPriceId, priceIdFor, trialDaysFor } = require('../billing/bidbisonPlans.js');
const { AccountRepository } = require('../repositories/accountRepository.js');
const { AppAccountRepository } = require('../repositories/appAccountRepository.js');
const { BillingRepository } = require('../repositories/billingRepository.js');
const { IntegrationOutboxRepository } = require('../repositories/integrationOutboxRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { selfServeMessage } = require('../billing/bidbisonSelfServe.js');
const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
const { AuditService } = require('./auditService.js');
const { AppProvisioningService } = require('./appProvisioningService.js');
const PRICE_CACHE_MS = 10 * 60 * 1000;
const checkoutSchema = z.object({ plan: z.enum(PLAN_KEYS), interval: z.enum(['month', 'year']).default('month') }).strict();
const cancelSchema = z.object({ reason: z.string().trim().max(100).optional() }).strict();
const SESSION_ID = /^cs_[A-Za-z0-9_]{8,200}$/;
const setupConfirmSchema = z.object({ setupIntentId: z.string().regex(/^seti_[A-Za-z0-9_]{6,200}$/, 'Invalid card setup.') }).strict();
const publicCard = (card) => card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : null;
// Only BidBison subscriptions are run by this service. The Stripe customer is shared by every app, so a subscription another app
// starts later (metadata.app = 'sellerqi' ...) must not be mistaken for a BidBison one. Older BidBison subscriptions have app set too.
const isBidbisonSub = (sub) => (sub.metadata?.app ?? BILLING_APP) === BILLING_APP;
const at = (seconds) => (seconds ? new Date(seconds * 1000) : null);
const iso = (value) => (value ? new Date(value).toISOString() : null);
const OUTBOX_PROVISION = 'account.provision';
const OUTBOX_BILLING_STATE = 'billing.state';
class BillingService {
    constructor(config, gateway, store = new BillingRepository(), users = new UserRepository(), accounts = new AccountRepository(), appAccounts = new AppAccountRepository(), provisioning = new AppProvisioningService(), audit = new AuditService(), now = () => Date.now(), push = new IntegrationOutboxRepository(), otherApps = [], selfServe = null) {
        this.config = config;
        this.gateway = gateway;
        this.store = store;
        this.users = users;
        this.accounts = accounts;
        this.appAccounts = appAccounts;
        this.provisioning = provisioning;
        this.audit = audit;
        this.now = now;
        this.push = push;
        this.otherApps = otherApps;
        this.selfServe = selfServe;
        this.priceCache = new Map();
    }
    // A person still paying BidBison directly must not get a second (eStore Factory) BidBison plan: refuse until theirs has ended.
    async assertNoSelfServe(userId) {
        if (!this.selfServe)
            return;
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        const check = await this.selfServe({ id: user.id, email: user.email });
        if (check?.selfServe) {
            await this.audit.record('billing_self_serve_blocked', { userId, detail: { app: BILLING_APP, status: check.status } });
            throw new HttpError(409, selfServeMessage(check), 'SELF_SERVE_ACTIVE');
        }
    }
    get enabled() {
        return Boolean(this.gateway);
    }
    stripe() {
        if (!this.gateway)
            throw new HttpError(503, 'Payments are not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        return this.gateway;
    }
    // ---- packages ----
    async livePrice(priceId) {
        if (!this.gateway || !priceId)
            return null;
        const cached = this.priceCache.get(priceId);
        if (cached && this.now() - cached.at < PRICE_CACHE_MS)
            return cached.value;
        try {
            const value = await this.gateway.getPrice(priceId);
            this.priceCache.set(priceId, { at: this.now(), value });
            return value;
        }
        catch (error) {
            logger.error('Could not read a price from Stripe', error, { priceId });
            return cached?.value ?? null;
        }
    }
    // The packages shown on the plans page. Prices come from Stripe (the source of truth); the fallback is only for display when Stripe is unreachable.
    async catalog(interval) {
        const yearly = PLAN_KEYS.some((key) => this.config.prices[key].year);
        const effective = interval === 'year' && yearly ? 'year' : 'month';
        const trialDays = trialDaysFor(effective, this.config.collectCard);
        const plans = await Promise.all(TIERS.map(async (tier) => {
            const priceId = priceIdFor(this.config.prices, tier.key, effective);
            const live = await this.livePrice(priceId);
            const amountCents = live?.amountCents ?? (effective === 'month' ? tier.fallbackMonthly * 100 : null);
            const currency = live?.currency ?? 'USD';
            return {
                key: tier.key, name: tier.name, tag: tier.tag, description: tier.description, marketplaces: tier.marketplaces,
                interval: effective, available: Boolean(this.gateway && priceId),
                amount: amountCents === null ? null : amountCents / 100, currency,
                formatted: amountCents === null ? null : formatMoney(amountCents, currency), trialDays
            };
        }));
        return { app: BILLING_APP, billingEnabled: this.enabled, interval: effective, intervals: { month: true, year: yearly }, collectCard: this.config.collectCard, trialDays, plans };
    }
    // ---- the person's own subscription ----
    publicSubscription(row) {
        const status = appPaymentStatus({ status: row.status, cancelAtPeriodEnd: row.cancelAtPeriodEnd });
        const tier = TIERS.find((t) => t.key === row.planKey);
        return {
            plan: row.planKey, planName: tier?.name ?? 'Custom plan', marketplaces: tier?.marketplaces ?? null, interval: row.billingInterval,
            status, stripeStatus: row.status, amount: row.amountCents / 100, currency: row.currency, formatted: formatMoney(row.amountCents, row.currency),
            trialEnd: iso(row.trialEnd), currentPeriodStart: iso(row.currentPeriodStart), renewsAt: iso(row.currentPeriodEnd),
            cancelAtPeriodEnd: row.cancelAtPeriodEnd, canceledAt: iso(row.canceledAt)
        };
    }
    async details(userId) {
        if (this.gateway)
            await this.selfHeal(userId).catch((error) => logger.error('Could not refresh the subscription from Stripe', error));
        const row = await this.store.latestSubscription(userId, BILLING_APP);
        const customer = await this.store.findCustomer(userId);
        const pm = await this.accounts.paymentMethod(userId);
        const sub = row ? this.publicSubscription(row) : null;
        const live = row ? LIVE_STRIPE_STATUSES.includes(row.status) : false;
        return {
            app: BILLING_APP, billingEnabled: this.enabled, hasCustomer: Boolean(customer), status: sub?.status ?? 'none', hasAccess: hasAccess(sub?.status),
            subscription: sub,
            card: pm ? { brand: pm.brand, last4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear } : null,
            // What the page may offer: switching plans and cancelling need a live subscription; adding a card is how a paused account comes back.
            canChange: live && sub?.status !== 'canceled', canCancel: live && !row?.cancelAtPeriodEnd, canReactivate: Boolean(row?.cancelAtPeriodEnd && row.status !== 'canceled'),
            canAddCard: Boolean(customer && row && row.status !== 'canceled')
        };
    }
    // Webhooks can arrive late or not at all (a closed laptop, a misconfigured endpoint). If our copy is missing or looks out of date, ask Stripe.
    async selfHeal(userId) {
        const customer = await this.store.findCustomer(userId);
        if (!customer)
            return;
        const row = await this.store.latestSubscription(userId, BILLING_APP);
        const stale = !row
            // Waiting for the person to finish 3-D Secure; Stripe moves it on (or expires it) without telling the browser.
            || row.status === 'incomplete'
            || (row.status === 'trialing' && row.trialEnd && new Date(row.trialEnd).getTime() < this.now())
            || (row.status === 'active' && row.currentPeriodEnd && new Date(row.currentPeriodEnd).getTime() < this.now());
        if (!stale)
            return;
        const subs = await this.stripe().listSubscriptions(customer.stripeCustomerId);
        const best = pickCurrent(subs);
        if (best)
            await this.sync(userId, best);
    }
    // ---- buying ----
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
    async startCheckout(userId, input) {
        const body = checkoutSchema.parse(input);
        const gateway = this.stripe();
        const priceId = priceIdFor(this.config.prices, body.plan, body.interval);
        if (!priceId)
            throw new HttpError(400, 'That plan is not available right now.', 'PLAN_UNAVAILABLE');
        // One live subscription at a time (BidBison's rule). Look at Stripe, not only our copy, so a missed webhook cannot cause a double charge.
        if (await this.store.findCustomer(userId))
            await this.selfHeal(userId).catch(() => undefined);
        const current = await this.store.latestSubscription(userId, BILLING_APP);
        if (current && BLOCKS_NEW_CHECKOUT.includes(current.status)) {
            if (current.status === 'paused' || current.status === 'past_due') {
                throw new HttpError(400, 'Add a payment method to restore your plan instead of starting a new one.', 'PAYMENT_METHOD_REQUIRED');
            }
            throw new HttpError(400, 'You already have a plan. Use “Change plan” instead.', 'ALREADY_SUBSCRIBED');
        }
        await this.assertNoSelfServe(userId);
        const customerId = await this.ensureCustomer(userId);
        // Their account inside BidBison is created in the background while they pay, so the payment status has somewhere to land.
        await this.provisioning.ensure(userId, BILLING_APP).catch((error) => logger.error('Could not queue the BidBison account', error));
        const base = `${this.config.clientOrigin}/plans/bidbison/`;
        const session = await gateway.createSubscriptionCheckout({
            customerId, priceId, userId, planKey: body.plan, collectCard: this.config.collectCard,
            trialDays: trialDaysFor(body.interval, this.config.collectCard),
            successUrl: `${base}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
            cancelUrl: `${base}?checkout=cancel`
        });
        await this.audit.record('billing_checkout_started', { userId, detail: { app: BILLING_APP, plan: body.plan, interval: body.interval } });
        return { url: session.url, sessionId: session.id };
    }
    // The plans page: start the chosen package on the card saved on the card page. No Stripe page; if the bank wants 3-D Secure,
    // the answer carries `action` and the page confirms it with Stripe.js, then reloads the details.
    async subscribe(userId, input) {
        const body = checkoutSchema.parse(input);
        const gateway = this.stripe();
        const priceId = priceIdFor(this.config.prices, body.plan, body.interval);
        if (!priceId)
            throw new HttpError(400, 'That plan is not available right now.', 'PLAN_UNAVAILABLE');
        const card = await this.accounts.paymentMethod(userId);
        if (!card?.stripePaymentMethodId)
            throw new HttpError(400, 'Save a card before choosing a plan.', 'PAYMENT_METHOD_REQUIRED');
        if (await this.store.findCustomer(userId))
            await this.selfHeal(userId).catch(() => undefined);
        const current = await this.store.latestSubscription(userId, BILLING_APP);
        if (current && BLOCKS_NEW_CHECKOUT.includes(current.status)) {
            if (current.status === 'paused' || current.status === 'past_due') {
                throw new HttpError(400, 'Update your card to restore your plan instead of starting a new one.', 'PAYMENT_METHOD_REQUIRED');
            }
            throw new HttpError(400, 'You already have a plan. Use “Change plan” instead.', 'ALREADY_SUBSCRIBED');
        }
        await this.assertNoSelfServe(userId);
        // An earlier try that was left waiting for 3-D Secure: drop it so it can never be charged next to the new one.
        if (current?.status === 'incomplete')
            await this.sync(userId, await gateway.cancelNow(current.stripeSubscriptionId));
        const customerId = await this.ensureCustomer(userId);
        const { sub, action } = await gateway.createSubscription({
            customerId, priceId, paymentMethodId: card.stripePaymentMethodId, userId, planKey: body.plan,
            trialDays: trialDaysFor(body.interval, this.config.collectCard)
        });
        const status = await this.sync(userId, sub);
        await this.audit.record('billing_checkout_started', { userId, detail: { app: BILLING_APP, plan: body.plan, interval: body.interval, direct: true } });
        return { ...(await this.details(userId)), status, requiresAction: Boolean(action), action, publishableKey: action ? this.config.publishableKey ?? null : null };
    }
    // The page Stripe sends people back to calls this. It only proves the session is theirs and finished, then refreshes our copy from Stripe.
    async verifyCheckout(userId, sessionId) {
        if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId))
            throw new HttpError(400, 'Invalid checkout session.');
        const customer = await this.store.findCustomer(userId);
        const session = await this.stripe().retrieveCheckout(sessionId);
        if (!customer || session.customerId !== customer.stripeCustomerId)
            throw new HttpError(404, 'Checkout session not found.');
        const verified = session.status === 'complete';
        if (verified)
            await this.applyCheckout(userId, session);
        return { verified, mode: session.mode, ...(await this.details(userId)) };
    }
    async startCardSession(userId) {
        const customer = await this.store.findCustomer(userId);
        const row = await this.store.latestSubscription(userId, BILLING_APP);
        if (!customer || !row || row.status === 'canceled')
            throw new HttpError(400, 'You do not have a plan to add a card to.', 'NO_SUBSCRIPTION');
        const base = `${this.config.clientOrigin}/plans/bidbison/`;
        const session = await this.stripe().createSetupCheckout({
            customerId: customer.stripeCustomerId, subscriptionId: row.stripeSubscriptionId, userId,
            successUrl: `${base}?checkout=card&session_id={CHECKOUT_SESSION_ID}`, cancelUrl: `${base}?checkout=cancel`
        });
        return { url: session.url, sessionId: session.id };
    }
    // ---- the saved card (onboarding card page; one card for every app) ----
    get cardSetupEnabled() {
        return Boolean(this.gateway && this.config.publishableKey);
    }
    async cardStatus(userId) {
        const pm = await this.accounts.paymentMethod(userId);
        return { enabled: this.cardSetupEnabled, card: publicCard(pm) };
    }
    // Step 1: a SetupIntent for the person's one Stripe customer. The browser shows Stripe's card form with the client secret and
    // confirms it there (card details go to Stripe only). Nothing is charged.
    async startCardSetup(userId) {
        if (!this.cardSetupEnabled)
            throw new HttpError(503, 'Saving a card is not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        const customerId = await this.ensureCustomer(userId);
        const intent = await this.stripe().createSetupIntent({ customerId, userId });
        return { clientSecret: intent.clientSecret, publishableKey: this.config.publishableKey };
    }
    // Step 2: the page reports back. We read the SetupIntent from Stripe (never trusting the browser) and, if it is this person's
    // and it succeeded, make the card the default for every app. The webhook does the same if the page never comes back.
    async confirmCardSetup(userId, input) {
        const { setupIntentId } = setupConfirmSchema.parse(input);
        const customer = await this.store.findCustomer(userId);
        if (!customer)
            throw new HttpError(404, 'Card setup not found.');
        const intent = await this.stripe().retrieveSetupIntent(setupIntentId);
        if (intent.customerId !== customer.stripeCustomerId)
            throw new HttpError(404, 'Card setup not found.');
        if (intent.status === 'requires_payment_method' && intent.lastError)
            throw new HttpError(400, 'Your bank did not accept this card. Please try another card.', 'CARD_DECLINED');
        if (intent.status !== 'succeeded')
            return { saved: false, status: intent.status, card: publicCard(await this.accounts.paymentMethod(userId)) };
        await this.applySetupIntent(userId, customer.stripeCustomerId, intent);
        return { saved: true, status: intent.status, card: publicCard(await this.accounts.paymentMethod(userId)) };
    }
    async applySetupIntent(userId, customerId, intent) {
        if (intent.status !== 'succeeded' || !intent.paymentMethodId)
            return false;
        // Already the card we hold (the page and the webhook both report the same setup): nothing to do.
        if ((await this.accounts.paymentMethod(userId))?.stripePaymentMethodId === intent.paymentMethodId)
            return false;
        const gateway = this.stripe();
        // A late event about an older card must not replace a card saved after it.
        if ((await gateway.latestSucceededSetupIntentId(customerId)) !== intent.id)
            return false;
        // The BidBison subscription may carry its own card from its checkout: point it at the new card too, and bring a plan that
        // paused for lack of a card back to life.
        const row = await this.store.latestSubscription(userId, BILLING_APP);
        const live = row && LIVE_STRIPE_STATUSES.includes(row.status) ? row : undefined;
        await gateway.setDefaultCard(customerId, live?.stripeSubscriptionId ?? null, intent.paymentMethodId);
        if (intent.card)
            await this.saveCard(userId, intent.card, intent.paymentMethodId);
        if (live?.status === 'paused')
            await gateway.resumeAndCollect(live.stripeSubscriptionId);
        if (live)
            await this.sync(userId, await gateway.getSubscription(live.stripeSubscriptionId));
        await this.audit.record('billing_card_saved', { userId, detail: { brand: intent.card?.brand ?? '', last4: intent.card?.last4 ?? '' } });
        return true;
    }
    async saveCard(userId, card, stripePaymentMethodId) {
        await this.accounts.upsertPaymentMethod({ userId, brand: card.brand.slice(0, 16), last4: card.last4, expMonth: card.expMonth, expYear: card.expYear, stripePaymentMethodId });
    }
    // ---- managing ----
    async liveSubscription(userId) {
        await this.selfHeal(userId).catch(() => undefined);
        const row = await this.store.latestSubscription(userId, BILLING_APP);
        if (!row || !LIVE_STRIPE_STATUSES.includes(row.status))
            throw new HttpError(400, 'You do not have an active plan.', 'NO_SUBSCRIPTION');
        return this.stripe().getSubscription(row.stripeSubscriptionId);
    }
    async changePlan(userId, input) {
        const body = checkoutSchema.parse(input);
        const priceId = priceIdFor(this.config.prices, body.plan, body.interval);
        if (!priceId)
            throw new HttpError(400, 'That plan is not available right now.', 'PLAN_UNAVAILABLE');
        const sub = await this.liveSubscription(userId);
        if (sub.priceId === priceId)
            throw new HttpError(400, 'You are already on this plan.', 'SAME_PLAN');
        // BidBison's rule: switching tiers inside the same billing cycle changes the price from the next renewal (no proration);
        // switching between monthly and yearly starts the new cycle now and credits the unused time.
        const intervalChanged = sub.interval !== body.interval;
        const updated = await this.stripe().changePrice(sub.id, sub.itemId, priceId, intervalChanged);
        await this.sync(userId, updated);
        await this.audit.record('billing_plan_changed', { userId, detail: { app: BILLING_APP, plan: body.plan, interval: body.interval } });
        return this.details(userId);
    }
    async cancel(userId, input) {
        const body = cancelSchema.parse(input ?? {});
        const sub = await this.liveSubscription(userId);
        if (sub.cancelAtPeriodEnd)
            throw new HttpError(400, 'Your plan is already set to cancel.', 'ALREADY_CANCELING');
        // A trial has no paid time to keep, so cancelling it ends it now; a paid plan runs to the end of the period it was paid for.
        const updated = sub.status === 'trialing' ? await this.stripe().cancelNow(sub.id) : await this.stripe().setCancelAtPeriodEnd(sub.id, true);
        await this.sync(userId, updated);
        await this.audit.record('billing_cancel_requested', { userId, detail: { app: BILLING_APP, immediate: sub.status === 'trialing', reason: body.reason ?? '' } });
        return this.details(userId);
    }
    // Undo a cancellation that has not taken effect yet.
    async reactivate(userId) {
        const sub = await this.liveSubscription(userId);
        if (!sub.cancelAtPeriodEnd)
            throw new HttpError(400, 'Your plan is not set to cancel.', 'NOT_CANCELING');
        const updated = await this.stripe().setCancelAtPeriodEnd(sub.id, false);
        await this.sync(userId, updated);
        await this.audit.record('billing_reactivated', { userId, detail: { app: BILLING_APP } });
        return this.details(userId);
    }
    // ---- keeping our copy (and the app) in step with Stripe ----
    // The single place that turns "Stripe says this" into our tables and into a message for the app. Always called with a subscription
    // that was just read from Stripe, never with data copied out of a webhook body, so a late or repeated event cannot move things backwards.
    async sync(userId, sub) {
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        const matched = planForPriceId(this.config.prices, sub.priceId);
        const status = appPaymentStatus(sub);
        const previous = await this.store.findSubscription(sub.id);
        await this.store.upsertSubscription({
            userId, app: BILLING_APP, stripeSubscriptionId: sub.id, stripeCustomerId: sub.customerId, status: sub.status, planKey: matched?.plan ?? null,
            priceId: sub.priceId, billingInterval: sub.interval, amountCents: sub.amountCents, currency: sub.currency,
            currentPeriodStart: at(sub.currentPeriodStart), currentPeriodEnd: at(sub.currentPeriodEnd), trialStart: at(sub.trialStart), trialEnd: at(sub.trialEnd),
            cancelAtPeriodEnd: sub.cancelAtPeriodEnd, canceledAt: at(sub.canceledAt)
        });
        // A late event about an OLDER subscription (the person cancelled, then bought again) must not overwrite the newer one's state.
        const latest = await this.store.latestSubscription(userId, BILLING_APP);
        if (latest && latest.stripeSubscriptionId !== sub.id)
            return status;
        // The account page's "Subscription & billing" card reads this row.
        const tier = TIERS.find((t) => t.key === matched?.plan);
        await this.accounts.upsertSubscription({
            id: randomUUID(), userId, app: BILLING_APP, plan: tier?.name ?? 'Custom', priceCents: sub.amountCents, currency: sub.currency, billingInterval: sub.interval,
            status: mirrorStatus(status),
            features: JSON.stringify(tier ? [tier.marketplaces < 0 ? 'Unlimited Amazon marketplaces' : `${tier.marketplaces} Amazon marketplace${tier.marketplaces === 1 ? '' : 's'}`, 'Every module and feature'] : []),
            startedAt: previous?.createdAt ?? at(sub.trialStart) ?? at(sub.currentPeriodStart) ?? new Date(this.now()),
            renewsAt: at(sub.trialEnd && sub.status === 'trialing' ? sub.trialEnd : sub.currentPeriodEnd)
        });
        if (sub.card)
            await this.saveCard(userId, sub.card);
        await this.pushToApp(userId, status);
        return status;
    }
    // Tell BidBison. The first time the plan gives access, the person's account is set up there (with their Amazon connection, which
    // starts the first data fetch). After that every change is one billing.state message; the worker reads the state when it sends.
    async pushToApp(userId, status) {
        const account = await this.appAccounts.find(userId, BILLING_APP);
        if (account?.status !== 'ready' && hasAccess(status)) {
            if (!(await this.push.hasOpen(userId, BILLING_APP, OUTBOX_PROVISION))) {
                await this.provisioning.ensure(userId, BILLING_APP).catch((error) => logger.error('Could not record the BidBison account request', error));
                await this.push.add({ app: BILLING_APP, type: OUTBOX_PROVISION, userId });
            }
            return; // the set-up message carries the billing state itself
        }
        if (account?.status === 'ready' || (await this.push.hasOpen(userId, BILLING_APP, OUTBOX_PROVISION))) {
            await this.push.add({ app: BILLING_APP, type: OUTBOX_BILLING_STATE, userId });
        }
    }
    async applyCheckout(userId, session) {
        const gateway = this.stripe();
        if (session.mode === 'setup') {
            // A card was added to an existing plan: make it the default, and bring a paused plan (trial ended with no card) back to life.
            const row = await this.store.latestSubscription(userId, BILLING_APP);
            if (session.setupPaymentMethodId && session.customerId) {
                await gateway.setDefaultCard(session.customerId, row?.stripeSubscriptionId ?? null, session.setupPaymentMethodId);
                await this.audit.record('billing_card_added', { userId, detail: { app: BILLING_APP } });
            }
            if (row && row.status === 'paused')
                await gateway.resumeAndCollect(row.stripeSubscriptionId);
            if (row)
                await this.sync(userId, await gateway.getSubscription(row.stripeSubscriptionId));
            return;
        }
        if (session.subscriptionId)
            await this.sync(userId, await gateway.getSubscription(session.subscriptionId));
    }
    async recordInvoice(userId, invoice) {
        const amount = invoice.amountPaidCents > 0 ? invoice.amountPaidCents : invoice.amountDueCents;
        if (amount <= 0)
            return; // the free-trial start invoice is not worth listing
        const row = invoice.subscriptionId ? await this.store.findSubscription(invoice.subscriptionId) : undefined;
        const tier = TIERS.find((t) => t.key === row?.planKey);
        await this.accounts.insertInvoice({
            id: randomUUID(), userId, number: (invoice.number ?? invoice.id).slice(0, 32), app: BILLING_APP,
            description: `BidBison ${tier?.name ?? ''} plan`.replace('  ', ' ').slice(0, 255), amountCents: amount, currency: invoice.currency,
            status: invoice.status === 'paid' ? 'paid' : invoice.status === 'void' ? 'void' : 'due', issuedAt: new Date((invoice.createdAt || Math.floor(this.now() / 1000)) * 1000)
        });
    }
    // ---- Stripe webhook ----
    // `rawBody` must be the untouched bytes Stripe sent (the signature is over them). Throws 400 for a bad signature, and any other
    // failure after the event was accepted so Stripe tries again; a repeated delivery of an event we already handled is a quiet success.
    async handleWebhook(rawBody, signature) {
        if (!signature)
            throw new HttpError(400, 'Missing signature.', 'BAD_SIGNATURE');
        const event = this.stripe().verifyWebhook(rawBody, signature);
        if (!(await this.store.claimEvent(event.id, event.type)))
            return { received: true, duplicate: true };
        try {
            const handled = (await this.process(event)) || (await this.processOtherApps(event));
            return handled ? { received: true } : { received: true, ignored: true };
        }
        catch (error) {
            await this.store.releaseEvent(event.id).catch(() => undefined);
            throw error;
        }
    }
    async processOtherApps(event) {
        if (!this.otherApps.length)
            return false;
        const customerId = event.customerId ?? event.checkout?.customerId ?? null;
        const customer = customerId ? await this.store.findCustomerByStripeId(customerId) : undefined;
        if (!customer)
            return false;
        for (const app of this.otherApps)
            if (await app.handleEvent(customer.userId, event))
                return true;
        return false;
    }
    async process(event) {
        const customerId = event.customerId ?? event.checkout?.customerId ?? null;
        const customer = customerId ? await this.store.findCustomerByStripeId(customerId) : undefined;
        // Stripe may also send events for customers that are not ours (the account can be shared with BidBison's own billing). Those are not ours to touch.
        if (!customer) {
            logger.info('Stripe event for a customer we do not manage, ignored', { type: event.type });
            return false;
        }
        const userId = customer.userId;
        const gateway = this.stripe();
        switch (event.type) {
            case 'setup_intent.succeeded': {
                // The card page normally reports this itself; this covers a closed tab. Re-read from Stripe, as everywhere else.
                if (!event.setupIntentId)
                    return false;
                await this.applySetupIntent(userId, customer.stripeCustomerId, await gateway.retrieveSetupIntent(event.setupIntentId));
                return true;
            }
            case 'checkout.session.completed': {
                if (!event.checkout)
                    return false;
                // The webhook body does not carry the card of a setup session, so read the full session.
                await this.applyCheckout(userId, await gateway.retrieveCheckout(event.checkout.id));
                return true;
            }
            case 'customer.subscription.created':
            case 'customer.subscription.updated':
            case 'customer.subscription.deleted':
            case 'customer.subscription.paused':
            case 'customer.subscription.resumed': {
                if (!event.subscriptionId)
                    return false;
                const sub = await gateway.getSubscription(event.subscriptionId);
                if (!isBidbisonSub(sub))
                    return false; // another app's subscription: handled when that app moves here
                await this.sync(userId, sub);
                return true;
            }
            case 'invoice.payment_succeeded':
            case 'invoice.payment_failed':
            case 'invoice.payment_action_required': {
                // Only BidBison subscription invoices for now; other apps' invoices are added when those apps move here.
                if (!event.subscriptionId)
                    return false;
                const sub = await gateway.getSubscription(event.subscriptionId);
                if (!isBidbisonSub(sub))
                    return false;
                if (event.invoice)
                    await this.recordInvoice(userId, event.invoice);
                await this.sync(userId, sub);
                return true;
            }
            default:
                return false; // trial_will_end, checkout.session.expired and everything else: nothing to store
        }
    }
}
// The subscription that matters now: a live one if there is one, otherwise the most recently started.
const RANK = { active: 5, trialing: 5, past_due: 4, paused: 3, incomplete: 2 };
const pickCurrent = (subs) => [...subs].sort((a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0) || (b.currentPeriodEnd ?? 0) - (a.currentPeriodEnd ?? 0))[0];

module.exports = { OUTBOX_PROVISION, OUTBOX_BILLING_STATE, BillingService, pickCurrent };
