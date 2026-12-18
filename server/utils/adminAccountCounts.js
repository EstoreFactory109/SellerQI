/**
 * Admin > Accounts: who is counted, and which country each account is put under.
 *
 * The page shows one user total in three places (the Total chip, "Showing all N users" under the chips, and the
 * Users by Country chart). All three count the same accounts: the ones the default list shows. ESF staff are not
 * customers; agencies are browsed from the Agency chip, and their clients sit under the agency's row.
 */
const LISTED_ACCOUNTS_MATCH = Object.freeze({
    accessType: { $ne: 'esfUser' },
    packageType: { $ne: 'AGENCY' },
    isAgencyClient: { $ne: true },
});

// Amazon names the British marketplace "UK"; card networks and Stripe use the ISO code "GB". One country.
const COUNTRY_ALIASES = { UK: 'GB' };

/** An upper-case ISO country code, or null. */
const normalizeCountry = (value) => {
    const code = String(value || '').trim().toUpperCase();
    if (!code) return null;
    return COUNTRY_ALIASES[code] || code;
};

/**
 * The country of one account, the same on every load. `subscriptions` are that account's payment records, newest
 * first; `cardCountryOf(sub)` is the card-issuer country found for a Stripe record (null if none or not found).
 * Order: the newest Stripe card with a country, then Razorpay (India only), then the Amazon marketplace.
 */
const pickCountry = (subscriptions, cardCountryOf, sellerCountry) => {
    for (const sub of subscriptions) {
        if (String(sub.paymentGateway || '').toLowerCase() !== 'stripe') continue;
        const country = normalizeCountry(cardCountryOf(sub));
        if (country) return country;
    }
    if (subscriptions.some((sub) => String(sub.paymentGateway || '').toLowerCase() === 'razorpay')) return 'IN';
    return normalizeCountry(sellerCountry);
};

/** Runs `fn` over `items`, at most `limit` at a time (hundreds of Stripe calls at once get rate-limited). */
const mapLimit = async (items, limit, fn) => {
    const results = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await fn(items[index], index);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
};

module.exports = { LISTED_ACCOUNTS_MATCH, normalizeCountry, pickCountry, mapLimit };
