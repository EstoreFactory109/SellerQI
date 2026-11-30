/**
 * Which "Fix it" packages a seller can still buy for one marketplace. Every connected
 * marketplace has its own set:
 *
 *   trial                  — once per marketplace, ever (a fully refunded one frees the slot).
 *   standard / accelerated — not while a subscription to that package is live in that
 *                            marketplace; again once it has ended. Both may run side by side.
 *
 * Used by checkout (the rule) and GET /fix-it/availability (the modal), so the two agree.
 */
const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
const FixItSubscription = require('../../models/system/FixItSubscriptionModel.js');
const { FIX_IT_PACKAGES } = require('./fixItPackages.js');

const marketplaceLabel = (country, region) => (country ? (region ? `${country} (${region})` : country) : 'this marketplace');

/**
 * @returns {Promise<Record<string, { available: boolean, reason: null|'purchased'|'active', purchasedAt?: Date, subscriptionId?: string }>>}
 */
const availabilityFor = async (userId, country, region) => {
    const packages = Object.fromEntries(FIX_IT_PACKAGES.map((pkg) => [pkg.id, { available: true, reason: null }]));
    if (!userId || !country || !region) return packages;

    const [trial, live] = await Promise.all([
        FixItPurchase.findOne({ userId, country, region, packageId: 'trial', status: 'paid' })
            .sort({ paidAt: 1 }).select('paidAt').lean(),
        FixItSubscription.find({ userId, country, region, status: { $in: FixItSubscription.LIVE_STATUSES } })
            .select('packageId').lean(),
    ]);
    if (trial && packages.trial) packages.trial = { available: false, reason: 'purchased', purchasedAt: trial.paidAt || null };
    for (const sub of live) {
        if (packages[sub.packageId]) packages[sub.packageId] = { available: false, reason: 'active', subscriptionId: String(sub._id) };
    }
    return packages;
};

/** Why a package cannot be bought, as the seller should read it; null when it can. */
const refusalMessage = (pkg, state, country, region) => {
    if (!state || state.available) return null;
    const where = marketplaceLabel(country, region);
    return state.reason === 'purchased'
        ? `You've already used the Fix it ${pkg.name} for the ${where} marketplace. It can be bought once per marketplace.`
        : `You already have the Fix it ${pkg.name} subscription for the ${where} marketplace. You can manage or cancel it at the top of the Tasks page.`;
};

module.exports = { availabilityFor, refusalMessage, marketplaceLabel };
