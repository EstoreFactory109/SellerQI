// BidBison's packages and payment-status rules, copied from how BidBison itself charges (its backend: lib/stripe-plans.ts and
// services/subscription.service.ts). Pure data and functions, no I/O, so the rules are easy to test and to compare with BidBison.
const BILLING_APP = 'bidbison';
const BILLING_APPS = [BILLING_APP];
const isBillingApp = (app) => BILLING_APPS.includes(app);
const PLAN_KEYS = ['starter', 'growth', 'scale', 'unlimited'];
const isPlanKey = (value) => typeof value === 'string' && PLAN_KEYS.includes(value);
const isInterval = (value) => value === 'month' || value === 'year';
// Every tier gets the full product; the tiers only differ in how many Amazon marketplaces can be connected (-1 = unlimited).
const TIERS = [
    { key: 'starter', name: 'Starter', tag: 'Self-serve · 1 marketplace', description: 'The complete platform for one Amazon marketplace.', marketplaces: 1, fallbackMonthly: 49 },
    { key: 'growth', name: 'Growth', tag: 'Self-serve · 2 marketplaces', description: 'Run the platform across two Amazon marketplaces.', marketplaces: 2, fallbackMonthly: 79 },
    { key: 'scale', name: 'Scale', tag: 'Self-serve · 3 marketplaces', description: 'Manage three Amazon marketplaces on one plan.', marketplaces: 3, fallbackMonthly: 129 },
    { key: 'unlimited', name: 'Unlimited', tag: 'Self-serve · Unlimited marketplaces', description: 'Every marketplace you sell in, on one plan.', marketplaces: -1, fallbackMonthly: 179 }
];
const priceIdFor = (prices, plan, interval) => prices[plan]?.[interval] || '';
const planForPriceId = (prices, priceId) => {
    if (!priceId)
        return undefined;
    for (const plan of PLAN_KEYS) {
        if (prices[plan].month === priceId)
            return { plan, interval: 'month' };
        if (prices[plan].year === priceId)
            return { plan, interval: 'year' };
    }
    return undefined;
};
// Trial length, decided here and never taken from the browser. Card collected: 14 days monthly / 60 days yearly. No card: 90 days either way.
const trialDaysFor = (interval, collectCard) => (collectCard ? (interval === 'year' ? 60 : 14) : 90);
// Same rules as BidBison's mapUserStripeStatus.
const appPaymentStatus = (sub) => {
    if (sub.cancelAtPeriodEnd && (sub.status === 'active' || sub.status === 'trialing'))
        return 'canceling';
    switch (sub.status) {
        case 'active': return 'active';
        case 'trialing': return 'trialing';
        case 'canceled':
        case 'incomplete_expired': return 'canceled';
        case 'past_due':
        case 'unpaid': return 'past_due';
        case 'paused': return 'paused';
        default: return 'incomplete';
    }
};
// A person with one of these has paid access (or a running trial). Matches BidBison's ACTIVE_SUBSCRIPTION_STATUSES.
const hasAccess = (status) => status === 'trialing' || status === 'active' || status === 'canceling';
// Stripe statuses from which a plan can still be changed or cancelled (BidBison's LIVE_SUBSCRIPTION_STATUSES).
const LIVE_STRIPE_STATUSES = ['trialing', 'active', 'past_due', 'paused'];
// A new Checkout is refused while one of these exists (BidBison's double-subscription guard).
const BLOCKS_NEW_CHECKOUT = ['trialing', 'active', 'past_due', 'paused'];
// The small `status` the account page's subscription card understands (app_subscriptions.status).
const mirrorStatus = (status) => (status === 'trialing' ? 'trial' : status === 'canceling' ? 'active' : status);
const formatMoney = (cents, currency) => {
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
    }
    catch {
        return `${(cents / 100).toFixed(2)} ${currency}`;
    }
};

module.exports = { BILLING_APP, BILLING_APPS, isBillingApp, PLAN_KEYS, isPlanKey, isInterval, TIERS, priceIdFor, planForPriceId, trialDaysFor, appPaymentStatus, hasAccess, LIVE_STRIPE_STATUSES, BLOCKS_NEW_CHECKOUT, mirrorStatus, formatMoney };
