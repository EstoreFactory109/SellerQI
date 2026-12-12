/**
 * BidBison plans, billed by eStore Factory: the plans page on www.estorefactory.com starts a plan
 * on the person's saved card (a 14-day trial for monthly plans, 60 days for yearly), and they
 * change, cancel or reactivate it there. Stripe is the source of truth: every change is read back
 * from Stripe and copied to ProductSubscription, then BidBison is told (the outbox).
 *
 * Also the person's saved card (one for every product): the card page saves it with a SetupIntent,
 * charging nothing.
 */
const ProductSubscription = require('../../models/billing/ProductSubscriptionModel.js');
const BillingAccounts = require('./BillingAccounts.js');
const InvoiceLedger = require('./InvoiceLedger.js');
const { sfIdOf } = require('./people.js');
const plans = require('./bidbisonPlans.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const PRODUCT = plans.BILLING_APP; // 'bidbison'
const PRICE_CACHE_MS = 10 * 60 * 1000;
const OUTBOX_PROVISION = 'account.provision';
const OUTBOX_BILLING_STATE = 'billing.state';

/** { plan, interval } from the page; the interval defaults to monthly. */
const planInput = (input) => {
    const plan = input?.plan;
    const interval = input?.interval ?? 'month';
    if (!plans.isPlanKey(plan)) throw new ApiError(400, 'Choose a plan.');
    if (!plans.isInterval(interval)) throw new ApiError(400, 'Choose monthly or yearly billing.');
    return { plan, interval };
};
const setupInput = (input) => {
    const setupIntentId = input?.setupIntentId;
    if (typeof setupIntentId !== 'string' || !/^seti_[A-Za-z0-9_]{6,200}$/.test(setupIntentId)) throw new ApiError(400, 'Invalid card setup.');
    return { setupIntentId };
};

const at = (seconds) => (seconds ? new Date(seconds * 1000) : null);
const iso = (value) => (value ? new Date(value).toISOString() : null);
const errorWithCode = (status, message, code) => Object.assign(new ApiError(status, message), { code });

// The subscription that matters now: a live one if there is one, otherwise the most recently started.
const RANK = { active: 5, trialing: 5, past_due: 4, paused: 3, incomplete: 2 };
const pickCurrent = (subs) => [...subs]
    .filter((s) => (s.metadata?.product ?? PRODUCT) === PRODUCT)
    .sort((a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0) || (b.currentPeriodEnd ?? 0) - (a.currentPeriodEnd ?? 0))[0];

class BidBisonBillingService {
    /**
     * @param {object} deps
     *   gateway        StripeGateway, or null while STRIPE_SECRET_KEY is unset
     *   prices         { [plan]: { month, year } } Stripe price ids
     *   publishableKey Stripe publishable key, for the card form and 3-D Secure
     *   apps           { ensureAccount(sfUserId), accountReady(sfUserId), hasOpen(sfUserId, type), push(sfUserId, type) }
     *   selfServe      async ({ sfUserId, email }) => { selfServe, status, renewalDate } | null
     */
    constructor(deps) {
        this.gateway = deps.gateway;
        this.prices = deps.prices;
        this.publishableKey = deps.publishableKey || null;
        this.apps = deps.apps;
        this.selfServe = deps.selfServe || null;
        this.now = deps.now || (() => Date.now());
        this.priceCache = new Map();
    }

    get enabled() {
        return Boolean(this.gateway);
    }

    stripe() {
        if (!this.gateway) throw errorWithCode(503, 'Payments are not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        return this.gateway;
    }

    latest(userId) {
        return ProductSubscription.findOne({ userId, product: PRODUCT }).sort({ createdAt: -1 }).lean();
    }

    // ---- packages ----
    async livePrice(priceId) {
        if (!this.gateway || !priceId) return null;
        const cached = this.priceCache.get(priceId);
        if (cached && this.now() - cached.at < PRICE_CACHE_MS) return cached.value;
        try {
            const value = await this.gateway.getPrice(priceId);
            this.priceCache.set(priceId, { at: this.now(), value });
            return value;
        } catch (error) {
            logger.error(`[Billing] could not read price ${priceId} from Stripe: ${error.message}`);
            return cached?.value ?? null;
        }
    }

    /** The packages on the plans page. Prices come from Stripe; the fallback is only for display while Stripe is unreachable. */
    async catalog(interval) {
        const yearly = plans.PLAN_KEYS.some((key) => this.prices[key]?.year);
        const effective = interval === 'year' && yearly ? 'year' : 'month';
        const trialDays = plans.trialDaysFor(effective);
        const list = await Promise.all(plans.TIERS.map(async (tier) => {
            const priceId = plans.priceIdFor(this.prices, tier.key, effective);
            const live = await this.livePrice(priceId);
            const amountCents = live?.amountCents ?? (effective === 'month' ? tier.fallbackMonthly * 100 : null);
            const currency = live?.currency ?? 'USD';
            return {
                key: tier.key, name: tier.name, tag: tier.tag, description: tier.description, marketplaces: tier.marketplaces,
                interval: effective, available: Boolean(this.gateway && priceId),
                amount: amountCents === null ? null : amountCents / 100, currency,
                formatted: amountCents === null ? null : plans.formatMoney(amountCents, currency), trialDays,
            };
        }));
        return { app: PRODUCT, billingEnabled: this.enabled, interval: effective, intervals: { month: true, year: yearly }, trialDays, plans: list };
    }

    // ---- the person's plan ----
    publicSubscription(row) {
        const status = plans.appPaymentStatus({ status: row.status, cancelAtPeriodEnd: row.cancelAtPeriodEnd });
        const tier = plans.TIERS.find((t) => t.key === row.planKey);
        return {
            plan: row.planKey, planName: tier?.name ?? 'Custom plan', marketplaces: tier?.marketplaces ?? null, interval: row.billingInterval,
            status, stripeStatus: row.status, amount: row.amountCents / 100, currency: row.currency, formatted: plans.formatMoney(row.amountCents, row.currency),
            trialEnd: iso(row.trialEnd), currentPeriodStart: iso(row.currentPeriodStart), renewsAt: iso(row.currentPeriodEnd),
            cancelAtPeriodEnd: row.cancelAtPeriodEnd, canceledAt: iso(row.canceledAt), startedAt: iso(row.createdAt),
        };
    }

    async details(userId) {
        if (this.gateway) await this.selfHeal(userId).catch((error) => logger.error(`[Billing] could not refresh BidBison plan from Stripe: ${error.message}`));
        const [row, account] = await Promise.all([this.latest(userId), BillingAccounts.forUser(userId)]);
        const sub = row ? this.publicSubscription(row) : null;
        const live = row ? plans.LIVE_STRIPE_STATUSES.includes(row.status) : false;
        return {
            app: PRODUCT, billingEnabled: this.enabled, hasCustomer: Boolean(account), status: sub?.status ?? 'none', hasAccess: plans.hasAccess(sub?.status),
            subscription: sub,
            card: BillingAccounts.publicCard(account?.card),
            // What the page may offer: changing and cancelling need a live plan; updating the card brings a paused one back.
            canChange: live && sub?.status !== 'canceled', canCancel: live && !row?.cancelAtPeriodEnd,
            canReactivate: Boolean(row?.cancelAtPeriodEnd && row.status !== 'canceled'),
        };
    }

    /** Webhooks can arrive late or not at all. If our copy is missing or looks out of date, ask Stripe. */
    async selfHeal(userId) {
        const account = await BillingAccounts.forUser(userId);
        if (!account) return;
        const row = await this.latest(userId);
        const stale = !row
            || row.status === 'incomplete' // waiting for 3-D Secure; Stripe moves it on without telling the browser
            || (row.status === 'trialing' && row.trialEnd && new Date(row.trialEnd).getTime() < this.now())
            || (row.status === 'active' && row.currentPeriodEnd && new Date(row.currentPeriodEnd).getTime() < this.now());
        if (!stale) return;
        const best = pickCurrent(await this.stripe().listSubscriptions(account.stripeCustomerId));
        if (best) await this.sync(userId, best);
    }

    // A person still paying BidBison directly must not get a second (eStore Factory) BidBison plan.
    async assertNoSelfServe(userId) {
        if (!this.selfServe) return;
        const check = await this.selfServe(userId);
        if (check?.selfServe) {
            logger.info(`[Billing] BidBison plan refused for ${userId}: still billed by BidBison (${check.status})`);
            throw errorWithCode(409, plans.selfServeMessage(check), 'SELF_SERVE_ACTIVE');
        }
    }

    /**
     * Starts the chosen plan on the saved card. No Stripe page: if the bank wants 3-D Secure, the answer
     * carries `action` and the page confirms it with Stripe.js, then reloads the details.
     */
    async subscribe(userId, input) {
        const body = planInput(input);
        const gateway = this.stripe();
        const priceId = plans.priceIdFor(this.prices, body.plan, body.interval);
        if (!priceId) throw errorWithCode(400, 'That plan is not available right now.', 'PLAN_UNAVAILABLE');
        const card = await BillingAccounts.savedCard(userId);
        if (!card?.stripePaymentMethodId) throw errorWithCode(400, 'Save a card before choosing a plan.', 'PAYMENT_METHOD_REQUIRED');
        await this.selfHeal(userId).catch(() => undefined);
        const current = await this.latest(userId);
        if (current && plans.BLOCKS_NEW_PLAN.includes(current.status)) {
            if (current.status === 'paused' || current.status === 'past_due') {
                throw errorWithCode(400, 'Update your card to restore your plan instead of starting a new one.', 'PAYMENT_METHOD_REQUIRED');
            }
            throw errorWithCode(400, 'You already have a plan. Use “Change plan” instead.', 'ALREADY_SUBSCRIBED');
        }
        await this.assertNoSelfServe(userId);
        // An earlier try left waiting for 3-D Secure: drop it so it can never be charged next to the new one.
        if (current?.status === 'incomplete') await this.sync(userId, await gateway.cancelNow(current.stripeSubscriptionId));
        const customerId = await BillingAccounts.ensureCustomer(gateway, userId);
        // Their BidBison account is set up in the background while the plan starts, so its state has somewhere to land.
        await this.apps.ensureAccount(await sfIdOf(userId)).catch((error) => logger.error(`[Billing] could not queue the BidBison account: ${error.message}`));
        const tier = plans.TIERS.find((t) => t.key === body.plan);
        const { sub, action } = await gateway.createSubscription({
            customerId, priceId, paymentMethodId: card.stripePaymentMethodId, userId, planKey: body.plan, planName: tier.name,
            trialDays: plans.trialDaysFor(body.interval),
        });
        const status = await this.sync(userId, sub);
        logger.info(`[Billing] BidBison ${body.plan} (${body.interval}) started for ${userId}: ${status}`);
        return { ...(await this.details(userId)), status, requiresAction: Boolean(action), action, publishableKey: action ? this.publishableKey : null };
    }

    async liveSubscription(userId) {
        await this.selfHeal(userId).catch(() => undefined);
        const row = await this.latest(userId);
        if (!row || !plans.LIVE_STRIPE_STATUSES.includes(row.status)) throw errorWithCode(400, 'You do not have an active plan.', 'NO_SUBSCRIPTION');
        return this.stripe().getSubscription(row.stripeSubscriptionId);
    }

    async changePlan(userId, input) {
        const body = planInput(input);
        const priceId = plans.priceIdFor(this.prices, body.plan, body.interval);
        if (!priceId) throw errorWithCode(400, 'That plan is not available right now.', 'PLAN_UNAVAILABLE');
        const sub = await this.liveSubscription(userId);
        if (sub.priceId === priceId) throw errorWithCode(400, 'You are already on this plan.', 'SAME_PLAN');
        // BidBison's rule: a tier change in the same cycle takes the new price from the next renewal (no proration);
        // monthly <-> yearly starts the new cycle now and credits the unused time.
        const tier = plans.TIERS.find((t) => t.key === body.plan);
        const updated = await this.stripe().changePrice(sub.id, sub.itemId, priceId, sub.interval !== body.interval, tier.name);
        await this.sync(userId, updated);
        logger.info(`[Billing] BidBison plan changed for ${userId}: ${body.plan} (${body.interval})`);
        return this.details(userId);
    }

    async cancel(userId) {
        const sub = await this.liveSubscription(userId);
        if (sub.cancelAtPeriodEnd) throw errorWithCode(400, 'Your plan is already set to cancel.', 'ALREADY_CANCELING');
        // A trial has no paid time to keep, so cancelling ends it now; a paid plan runs to the end of its period.
        const updated = sub.status === 'trialing' ? await this.stripe().cancelNow(sub.id) : await this.stripe().setCancelAtPeriodEnd(sub.id, true);
        await this.sync(userId, updated);
        logger.info(`[Billing] BidBison plan cancelled for ${userId} (${sub.status === 'trialing' ? 'now' : 'at period end'})`);
        return this.details(userId);
    }

    async reactivate(userId) {
        const sub = await this.liveSubscription(userId);
        if (!sub.cancelAtPeriodEnd) throw errorWithCode(400, 'Your plan is not set to cancel.', 'NOT_CANCELING');
        await this.sync(userId, await this.stripe().setCancelAtPeriodEnd(sub.id, false));
        return this.details(userId);
    }

    // ---- the saved card (one for every product) ----
    get cardSetupEnabled() {
        return Boolean(this.gateway && this.publishableKey);
    }

    async cardStatus(userId) {
        return { enabled: this.cardSetupEnabled, card: BillingAccounts.publicCard(await BillingAccounts.savedCard(userId)) };
    }

    /** Step 1: a SetupIntent the page confirms with Stripe's card form (card details go to Stripe only). Nothing is charged. */
    async startCardSetup(userId) {
        if (!this.cardSetupEnabled) throw errorWithCode(503, 'Saving a card is not available right now. Please try again later.', 'BILLING_NOT_CONFIGURED');
        const customerId = await BillingAccounts.ensureCustomer(this.stripe(), userId);
        const intent = await this.stripe().createSetupIntent({ customerId, userId });
        return { clientSecret: intent.clientSecret, publishableKey: this.publishableKey };
    }

    /** Step 2: the page reports back. Read from Stripe (never the browser) and, if it is theirs and succeeded, make it the default. */
    async confirmCardSetup(userId, input) {
        const { setupIntentId } = setupInput(input);
        const account = await BillingAccounts.forUser(userId);
        if (!account) throw new ApiError(404, 'Card setup not found.');
        const intent = await this.stripe().retrieveSetupIntent(setupIntentId);
        if (intent.customerId !== account.stripeCustomerId) throw new ApiError(404, 'Card setup not found.');
        if (intent.status === 'requires_payment_method' && intent.lastError) {
            throw errorWithCode(400, 'Your bank did not accept this card. Please try another card.', 'CARD_DECLINED');
        }
        if (intent.status === 'succeeded') await this.applySetupIntent(userId, account.stripeCustomerId, intent);
        return { saved: intent.status === 'succeeded', status: intent.status, card: BillingAccounts.publicCard(await BillingAccounts.savedCard(userId)) };
    }

    async applySetupIntent(userId, customerId, intent) {
        if (intent.status !== 'succeeded' || !intent.paymentMethodId) return false;
        // Already the card we hold (the page and the webhook both report the same setup).
        if ((await BillingAccounts.savedCard(userId))?.stripePaymentMethodId === intent.paymentMethodId) return false;
        const gateway = this.stripe();
        // A late event about an older card must not replace a card saved after it.
        if ((await gateway.latestSucceededSetupIntentId(customerId)) !== intent.id) return false;
        // Point a live BidBison plan at the new card too, and bring one that paused for lack of a card back to life.
        const row = await this.latest(userId);
        const live = row && plans.LIVE_STRIPE_STATUSES.includes(row.status) ? row : null;
        await gateway.setDefaultCard(customerId, live?.stripeSubscriptionId ?? null, intent.paymentMethodId);
        if (intent.card) await BillingAccounts.saveCard(userId, intent.card, intent.paymentMethodId);
        if (live?.status === 'paused') await gateway.resumeAndCollect(live.stripeSubscriptionId);
        if (live) await this.sync(userId, await gateway.getSubscription(live.stripeSubscriptionId));
        logger.info(`[Billing] card saved for ${userId}: ${intent.card?.brand ?? ''} ${intent.card?.last4 ?? ''}`);
        return true;
    }

    // ---- keeping our copy (and BidBison) in step with Stripe ----
    /** The one place that turns "Stripe says this" into ProductSubscription and a message for BidBison. */
    async sync(userId, sub) {
        const matched = plans.planForPriceId(this.prices, sub.priceId);
        const status = plans.appPaymentStatus(sub);
        await ProductSubscription.updateOne(
            { stripeSubscriptionId: sub.id },
            {
                $set: {
                    stripeCustomerId: sub.customerId, status: sub.status, planKey: matched?.plan ?? null, priceId: sub.priceId,
                    billingInterval: sub.interval === 'year' ? 'year' : 'month', amountCents: sub.amountCents, currency: sub.currency,
                    currentPeriodStart: at(sub.currentPeriodStart), currentPeriodEnd: at(sub.currentPeriodEnd),
                    trialStart: at(sub.trialStart), trialEnd: at(sub.trialEnd), cancelAtPeriodEnd: sub.cancelAtPeriodEnd, canceledAt: at(sub.canceledAt),
                },
                $setOnInsert: { userId, product: PRODUCT },
            },
            { upsert: true }
        );
        // A late event about an OLDER subscription (cancelled, then bought again) must not overwrite the newer one's state.
        const latest = await this.latest(userId);
        if (latest && latest.stripeSubscriptionId !== sub.id) return status;
        if (sub.card) await BillingAccounts.saveCard(userId, sub.card);
        await this.tellBidBison(userId, status);
        return status;
    }

    /**
     * The first time the plan gives access, the person's BidBison account is set up (with their Amazon connection,
     * which starts the first data fetch). After that every change is one billing.state message, built when sent.
     */
    async tellBidBison(userId, status) {
        const sfUserId = await sfIdOf(userId);
        const ready = await this.apps.accountReady(sfUserId);
        const provisioning = await this.apps.hasOpen(sfUserId, OUTBOX_PROVISION);
        if (!ready && plans.hasAccess(status)) {
            if (!provisioning) {
                await this.apps.ensureAccount(sfUserId).catch((error) => logger.error(`[Billing] could not record the BidBison account request: ${error.message}`));
                await this.apps.push(sfUserId, OUTBOX_PROVISION);
            }
            return; // the set-up message carries the billing state itself
        }
        if (ready || provisioning) await this.apps.push(sfUserId, OUTBOX_BILLING_STATE);
    }

    /** A plan invoice Stripe reported: the ledger gets every charge (the free start of a trial is not one). */
    async recordInvoice(userId, invoice) {
        const amount = invoice.amountPaidCents > 0 ? invoice.amountPaidCents : invoice.amountDueCents;
        if (amount <= 0) return;
        const row = invoice.subscriptionId ? await ProductSubscription.findOne({ stripeSubscriptionId: invoice.subscriptionId }).lean() : null;
        const tier = plans.TIERS.find((t) => t.key === row?.planKey);
        await InvoiceLedger.record({
            userId, product: PRODUCT, description: `BidBison ${tier?.name ?? ''} plan`.replace('  ', ' '),
            amountCents: amount, currency: invoice.currency, number: invoice.number,
            status: invoice.status === 'paid' ? 'paid' : invoice.status === 'void' ? 'void' : 'due',
            stripeInvoiceId: invoice.id, hostedUrl: invoice.hostedUrl,
            issuedAt: new Date((invoice.createdAt || Math.floor(this.now() / 1000)) * 1000),
        });
    }

    /** Stripe events for BidBison plans and the saved card (PlatformWebhook routes them here). */
    async handleEvent(userId, customerId, event) {
        const gateway = this.stripe();
        switch (event.type) {
            case 'setup_intent.succeeded':
                // The card page normally reports this itself; this covers a closed tab.
                if (event.setupIntentId) await this.applySetupIntent(userId, customerId, await gateway.retrieveSetupIntent(event.setupIntentId));
                return true;
            case 'customer.subscription.created':
            case 'customer.subscription.updated':
            case 'customer.subscription.deleted':
            case 'customer.subscription.paused':
            case 'customer.subscription.resumed':
                if (event.subscriptionId) await this.sync(userId, await gateway.getSubscription(event.subscriptionId));
                return true;
            case 'invoice.paid':
            case 'invoice.payment_succeeded':
            case 'invoice.payment_failed':
            case 'invoice.payment_action_required':
                if (event.invoice) await this.recordInvoice(userId, event.invoice);
                if (event.subscriptionId) await this.sync(userId, await gateway.getSubscription(event.subscriptionId));
                return true;
            default:
                return false;
        }
    }
}

/** The newest BidBison plan of the person BidBison knows by `sfUserId` (for the messages sent to BidBison). */
const latestForSf = async (sfUserId) => {
    const { userIdForSf } = require('./people.js');
    const userId = await userIdForSf(sfUserId);
    return userId ? ProductSubscription.findOne({ userId, product: PRODUCT }).sort({ createdAt: -1 }).lean() : null;
};

module.exports = { BidBisonBillingService, PRODUCT, OUTBOX_PROVISION, OUTBOX_BILLING_STATE, pickCurrent, latestForSf };
