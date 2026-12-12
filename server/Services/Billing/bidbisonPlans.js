/**
 * BidBison's packages and payment-status rules, as BidBison itself charges (its backend:
 * lib/stripe-plans.ts and services/subscription.service.ts). Pure data and functions.
 *
 * Prices are Stripe price ids from the environment: BIDBISON_STRIPE_<PLAN>_PRICE_ID (monthly) and
 * BIDBISON_STRIPE_<PLAN>_YEARLY_PRICE_ID (yearly, optional).
 */
const BILLING_APP = 'bidbison';
const PLAN_KEYS = ['starter', 'growth', 'scale', 'unlimited'];
const isPlanKey = (value) => typeof value === 'string' && PLAN_KEYS.includes(value);
const isInterval = (value) => value === 'month' || value === 'year';

// Every tier gets the full product; they differ only in how many Amazon marketplaces can be connected (-1 = unlimited).
const TIERS = [
    { key: 'starter', name: 'Starter', tag: 'Self-serve · 1 marketplace', description: 'The complete platform for one Amazon marketplace.', marketplaces: 1, fallbackMonthly: 49 },
    { key: 'growth', name: 'Growth', tag: 'Self-serve · 2 marketplaces', description: 'Run the platform across two Amazon marketplaces.', marketplaces: 2, fallbackMonthly: 79 },
    { key: 'scale', name: 'Scale', tag: 'Self-serve · 3 marketplaces', description: 'Manage three Amazon marketplaces on one plan.', marketplaces: 3, fallbackMonthly: 129 },
    { key: 'unlimited', name: 'Unlimited', tag: 'Self-serve · Unlimited marketplaces', description: 'Every marketplace you sell in, on one plan.', marketplaces: -1, fallbackMonthly: 179 },
];

/** The Stripe price ids, read from the environment on each call (so a restart with new settings is seen). */
const pricesFromEnv = () => Object.fromEntries(PLAN_KEYS.map((plan) => {
    const key = plan.toUpperCase();
    return [plan, { month: process.env[`BIDBISON_STRIPE_${key}_PRICE_ID`] || '', year: process.env[`BIDBISON_STRIPE_${key}_YEARLY_PRICE_ID`] || '' }];
}));

const priceIdFor = (prices, plan, interval) => prices[plan]?.[interval] || '';
const planForPriceId = (prices, priceId) => {
    if (!priceId) return undefined;
    for (const plan of PLAN_KEYS) {
        if (prices[plan]?.month === priceId) return { plan, interval: 'month' };
        if (prices[plan]?.year === priceId) return { plan, interval: 'year' };
    }
    return undefined;
};

// The free trial, decided here and never taken from the browser. A card is always saved first.
const trialDaysFor = (interval) => (interval === 'year' ? 60 : 14);

// Same rules as BidBison's mapUserStripeStatus.
const appPaymentStatus = (sub) => {
    if (sub.cancelAtPeriodEnd && (sub.status === 'active' || sub.status === 'trialing')) return 'canceling';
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
// Paid access (or a running trial). Matches BidBison's ACTIVE_SUBSCRIPTION_STATUSES.
const hasAccess = (status) => status === 'trialing' || status === 'active' || status === 'canceling';
// Stripe statuses from which a plan can still be changed or cancelled (BidBison's LIVE_SUBSCRIPTION_STATUSES).
const LIVE_STRIPE_STATUSES = ['trialing', 'active', 'past_due', 'paused'];
// A new plan is refused while one of these exists (BidBison's double-subscription guard).
const BLOCKS_NEW_PLAN = ['trialing', 'active', 'past_due', 'paused'];

const formatMoney = (cents, currency) => {
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
    } catch (_) {
        return `${(cents / 100).toFixed(2)} ${currency}`;
    }
};

/** Why a plan was refused to someone still billed by BidBison directly. */
const selfServeMessage = (check) => {
    const date = check.renewalDate ? new Date(check.renewalDate * 1000).toISOString().slice(0, 10) : null;
    const ending = check.status === 'canceling' && date ? ` It ends on ${date}.` : '';
    return `You still have a BidBison subscription billed by BidBison directly.${ending} Manage or cancel it in BidBison (or contact support), `
        + 'then start your eStore Factory plan once it has ended, so you are never charged twice.';
};

module.exports = {
    BILLING_APP, PLAN_KEYS, isPlanKey, isInterval, TIERS, pricesFromEnv, priceIdFor, planForPriceId, trialDaysFor,
    appPaymentStatus, hasAccess, LIVE_STRIPE_STATUSES, BLOCKS_NEW_PLAN, formatMoney, selfServeMessage,
};
