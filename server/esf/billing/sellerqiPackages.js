// SellerQI's "Fix it" packages (bought from SellerQI's Tasks page, charged here): the eStore Factory team fixes N of the seller's
// tasks in ONE Amazon marketplace. Moved from SellerQI (server/Services/Stripe/fixItPackages.js); the lookup keys are the same, so
// the Stripe Prices SellerQI created (server/scripts/createFixItStripePrices.js) are used as they are. Keep the two lists in step.
//
//   trial        one-time  once per marketplace, ever (a fully refunded one frees the slot)
//   standard     monthly   not while one is live in that marketplace
//   accelerated  monthly   same; standard and accelerated may run side by side
const SELLERQI_APP = 'sellerqi';
const FIX_IT_PACKAGE_KEYS = ['trial', 'standard', 'accelerated'];
const FIX_IT_PACKAGES = [
    { key: 'trial', name: 'Trial', tasks: 2, priceUsd: 25, billing: 'one_time', lookupKey: 'sqi_fixit_trial' },
    { key: 'standard', name: 'Standard', tasks: 30, priceUsd: 299, billing: 'monthly', lookupKey: 'sqi_fixit_standard_monthly' },
    { key: 'accelerated', name: 'Accelerated', tasks: 60, priceUsd: 499, billing: 'monthly', lookupKey: 'sqi_fixit_accelerated_monthly' }
];
const fixItPackage = (key) => FIX_IT_PACKAGES.find((p) => p.key === key);
// What the receipt, the invoice and the account page call it.
const fixItDescription = (pkg) => pkg.billing === 'monthly' ? `SellerQI Fix it: ${pkg.name} (${pkg.tasks} tasks per month)` : `SellerQI Fix it: ${pkg.name} (${pkg.tasks} tasks)`;
// A Stripe Price is only used if it charges exactly what the package says (better no sale than a price nobody agreed to).
const priceMatches = (price, pkg) => price.active
    && price.amountCents === pkg.priceUsd * 100
    && price.currency.toLowerCase() === 'usd'
    && (pkg.billing === 'monthly' ? price.type === 'recurring' && price.interval === 'month' && price.intervalCount === 1 : price.type === 'one_time');
// Amazon marketplaces are named the way SellerQI names them: country code (US, UK, DE ...) and region (NA, EU, FE).
const COUNTRY_PATTERN = /^[A-Z]{2}$/;
const FIX_IT_REGIONS = ['NA', 'EU', 'FE'];
// Statuses in which a monthly package is live (a second one for the same marketplace is refused).
const LIVE_PACKAGE_STATUSES = ['active', 'trialing', 'past_due', 'unpaid'];

module.exports = { SELLERQI_APP, FIX_IT_PACKAGE_KEYS, FIX_IT_PACKAGES, fixItPackage, fixItDescription, priceMatches, COUNTRY_PATTERN, FIX_IT_REGIONS, LIVE_PACKAGE_STATUSES };
