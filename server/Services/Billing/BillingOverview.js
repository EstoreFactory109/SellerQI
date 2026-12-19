/**
 * Everything the billing page on access.estorefactory.com shows, for every product in one answer:
 * the plans and subscriptions, the saved card, and every invoice (the ledger).
 */
const ProductSubscription = require('../../models/billing/ProductSubscriptionModel.js');
const CommissionInvoice = require('../../models/billing/CommissionInvoiceModel.js');
const RefunzoUsage = require('../../models/billing/RefunzoUsageModel.js');
const FixItSubscription = require('../../models/system/FixItSubscriptionModel.js');
const BillingAccounts = require('./BillingAccounts.js');
const InvoiceLedger = require('./InvoiceLedger.js');
const plans = require('./bidbisonPlans.js');
const AppAccounts = require('../Platform/AppAccounts.js');

// The small status the page's cards understand.
const pageStatus = (status) => ({ trialing: 'trial', canceling: 'active', unpaid: 'past_due', incomplete_expired: 'canceled' }[status] || status);

const bidbisonEntry = (row) => {
    const tier = plans.TIERS.find((t) => t.key === row.planKey);
    const status = plans.appPaymentStatus({ status: row.status, cancelAtPeriodEnd: row.cancelAtPeriodEnd });
    return {
        app: 'bidbison',
        plan: tier?.name ?? 'Custom',
        price: row.amountCents / 100,
        currency: row.currency,
        interval: row.billingInterval,
        status: pageStatus(status),
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        features: tier ? [tier.marketplaces < 0 ? 'Unlimited Amazon marketplaces' : `${tier.marketplaces} Amazon marketplace${tier.marketplaces === 1 ? '' : 's'}`, 'Every module and feature'] : [],
        startedAt: row.createdAt,
        renewsAt: status === 'trialing' ? row.trialEnd ?? row.currentPeriodEnd : row.currentPeriodEnd,
    };
};

// A BidBison customer moved to the eStore Factory sign-in keeps paying BidBison directly until that plan ends.
const directBidBisonEntry = (answer) => ({
    app: 'bidbison',
    plan: answer ? 'Billed by BidBison' : 'Plan status unavailable',
    price: null,
    currency: 'USD',
    interval: 'month',
    status: answer ? pageStatus(answer.status) : 'active',
    cancelAtPeriodEnd: answer?.status === 'canceling',
    features: answer ? ['Paid directly to BidBison', 'Change or cancel it in BidBison, under Plans & Billing'] : ['We could not reach BidBison just now'],
    startedAt: null,
    renewsAt: answer?.renewalDate ? new Date(answer.renewalDate * 1000) : null,
    billedBy: 'bidbison',
});

const DIRECT_CACHE_MS = 10 * 60 * 1000;
const directCache = new Map();

/** Asks BidBison (cached 10 minutes) whether the person pays it directly. -> { selfServe, status?, renewalDate? } | null */
const defaultDirectCheck = (userId) => {
    const { bidbisonSelfServeChecker } = require('../Platform/BidBisonSelfServe.js');
    const { serviceTokens } = require('../Platform/ServiceTokens.js');
    const { estorefactory } = require('../../config/estorefactory.js');
    const User = require('../../models/user-auth/userModel.js');
    const { sfIdOf } = require('./people.js');
    const check = bidbisonSelfServeChecker({
        internalUrl: () => estorefactory().apps.bidbison.internalUrl,
        mintToken: (app, scopes) => serviceTokens().mintAppToken(app, scopes),
    });
    return (async () => {
        const user = await User.findById(userId).select('email').lean();
        return check({ sfUserId: await sfIdOf(userId), email: user?.email });
    })();
};

/**
 * BidBison for someone with a BidBison account but no live eStore Factory plan: listed as active when they pay BidBison
 * directly (so the services page says Open tool, never Subscribe, and nobody pays twice). BidBison not answering =
 * listed as unavailable, never as "not subscribed".
 */
const directBidBison = async (userId, check) => {
    if ((await AppAccounts.customerStatus(userId, 'bidbison')) !== 'ready') return null;
    const key = String(userId);
    const cached = directCache.get(key);
    if (cached && Date.now() - cached.at < DIRECT_CACHE_MS) return cached.entry;
    let entry;
    try {
        const answer = await check(userId);
        if (!answer) return null; // BidBison's internal API is not set up here
        entry = answer.selfServe ? directBidBisonEntry(answer) : null;
    } catch {
        return directBidBisonEntry(null); // not cached: asked again on the next load
    }
    directCache.set(key, { at: Date.now(), entry });
    return entry;
};

const fixItEntry = (row) => ({
    app: 'sellerqi',
    plan: `Fix it ${row.packageName}${row.country ? ` · ${row.country}` : ''}`,
    price: row.priceUsd,
    currency: 'USD',
    interval: 'month',
    status: pageStatus(row.status),
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    features: [`${row.tasks} tasks fixed every month`],
    startedAt: row.startedAt || row.createdAt,
    renewsAt: row.currentPeriodEnd,
});

const refunzoEntry = (unpaid) => ({
    app: 'refunzo',
    plan: `${Math.round(Number(process.env.REFUNZO_COMMISSION_RATE || '0.15') * 100)}% commission`,
    price: null,
    currency: 'USD',
    interval: 'month',
    status: unpaid ? 'past_due' : 'active',
    cancelAtPeriodEnd: false,
    features: ['Charged monthly on the reimbursements Refunzo recovers'],
    startedAt: null,
    renewsAt: null,
});

const overview = async (userId, { directCheck = defaultDirectCheck } = {}) => {
    const [bidbison, fixIt, account, invoices, usage, unpaid, refunzoAccount] = await Promise.all([
        ProductSubscription.findOne({ userId, product: 'bidbison' }).sort({ createdAt: -1 }).lean(),
        FixItSubscription.find({ userId, status: { $in: FixItSubscription.LIVE_STATUSES } }).sort({ createdAt: -1 }).lean(),
        BillingAccounts.forUser(userId),
        InvoiceLedger.list(userId),
        RefunzoUsage.exists({ userId }),
        CommissionInvoice.exists({ userId, status: 'failed' }),
        AppAccounts.customerStatus(userId, 'refunzo'),
    ]);
    // Refunzo commission waiting for a card (customers moved from Refunzo): the account page asks for one.
    const cardNeeded = Boolean(await CommissionInvoice.exists({ userId, status: 'awaiting_card' })) && !account?.card?.stripePaymentMethodId;
    const esfPlan = bidbison ? bidbisonEntry(bidbison) : null;
    const direct = !esfPlan || esfPlan.status === 'canceled' ? await directBidBison(userId, directCheck) : null;
    // Refunzo has no plan to buy: a Refunzo account plus a saved card (so the commission can be charged when money is
    // recovered) is a subscription, as is anyone already charged commission.
    const refunzoOn = Boolean(usage) || (refunzoAccount === 'ready' && Boolean(account?.card?.stripePaymentMethodId));
    const subscriptions = [
        ...(direct ? [direct] : esfPlan ? [esfPlan] : []),
        ...fixIt.map(fixItEntry),
        ...(refunzoOn ? [refunzoEntry(Boolean(unpaid))] : []),
    ];
    const card = account?.card;
    return {
        subscriptions,
        paymentMethod: card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : null,
        cardNeeded,
        invoices: invoices.map((i) => {
            const pub = InvoiceLedger.publicInvoice(i);
            return { ...pub, app: pub.product };
        }),
    };
};

module.exports = { overview, _directCache: directCache };
