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

const overview = async (userId) => {
    const [bidbison, fixIt, account, invoices, usage, unpaid] = await Promise.all([
        ProductSubscription.findOne({ userId, product: 'bidbison' }).sort({ createdAt: -1 }).lean(),
        FixItSubscription.find({ userId, status: { $in: FixItSubscription.LIVE_STATUSES } }).sort({ createdAt: -1 }).lean(),
        BillingAccounts.forUser(userId),
        InvoiceLedger.list(userId),
        RefunzoUsage.exists({ userId }),
        CommissionInvoice.exists({ userId, status: 'failed' }),
    ]);
    const subscriptions = [
        ...(bidbison ? [bidbisonEntry(bidbison)] : []),
        ...fixIt.map(fixItEntry),
        ...(usage ? [refunzoEntry(Boolean(unpaid))] : []),
    ];
    const card = account?.card;
    return {
        subscriptions,
        paymentMethod: card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : null,
        invoices: invoices.map((i) => {
            const pub = InvoiceLedger.publicInvoice(i);
            return { ...pub, app: pub.product };
        }),
    };
};

module.exports = { overview };
