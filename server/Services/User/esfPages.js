/**
 * Per-member page access for ESF clients.
 *
 * The owner (and admins) can restrict which pages a staff member may open when
 * they are working inside an ESF client's account. This applies to ESF clients
 * ONLY — agency clients and self-serve sellers are untouched.
 *
 * Stored as a BLOCKLIST (`esfDeniedPages`) rather than an allow-list, so:
 *   - an empty/absent list means full access, matching "everything until restricted"
 *   - a new page added later is visible to everyone by default instead of
 *     silently disappearing for every existing member
 *
 * The page key is the route segment under /seller-central-checker/, so the
 * client can derive a key straight from a nav link instead of maintaining a
 * second mapping that would drift out of sync.
 */

/** Pages the owner can switch on/off, grouped for the permissions UI. */
const ESF_CLIENT_PAGES = [
    // "Overview" here is the label shown in the client's own nav (renamed from
    // "Client Dashboard"); the key is unchanged so any already-persisted
    // esfDeniedPages entry for it keeps working.
    { key: 'client-dashboard', label: 'Overview', group: 'Estore Factory' },
    { key: 'status', label: 'Status', group: 'Estore Factory' },
    { key: 'untapped', label: 'Untapped', group: 'Estore Factory' },
    { key: 'reports', label: 'Reports', group: 'Estore Factory' },
    { key: 'report-history', label: 'Report History', group: 'Estore Factory' },
    { key: 'messages', label: 'Messages', group: 'Estore Factory' },
    { key: 'billing', label: 'Billing', group: 'Estore Factory' },

    { key: 'dashboard', label: 'Dashboard', group: 'Overview' },
    { key: 'qmate', label: 'Amazon Copilot', group: 'Overview' },

    { key: 'your-products', label: 'Your Products', group: 'Optimize' },
    { key: 'pre-analysis', label: 'Listing Analyzer', group: 'Optimize' },
    { key: 'ppc-dashboard', label: 'Campaign Audit', group: 'Optimize' },
    { key: 'keyword-analysis', label: 'Keyword Analysis', group: 'Optimize' },
    { key: 'tasks', label: 'Tasks', group: 'Optimize' },

    { key: 'profitibility-dashboard', label: 'Profitability', group: 'Money' },
    { key: 'reimbursement-dashboard', label: 'Reimbursement', group: 'Money' },

    { key: 'issues', label: 'Issues', group: 'Health' },
    { key: 'review-request', label: 'Review Requests', group: 'Health' },
    { key: 'fbm-orders', label: 'Orders to Ship', group: 'Health' },
    { key: 'shipments', label: 'Shipments to Amazon', group: 'Optimize' },
    { key: 'account-history', label: 'Account History', group: 'Health' },
    { key: 'user-logging', label: 'User Logging', group: 'Health' },

    { key: 'ecommerce-calendar', label: 'Ecommerce Calendar', group: 'Tools' },
    { key: 'settings', label: 'Client Settings', group: 'Tools' },
    // Not a page: permission to approve changes SellerQI makes on Amazon (Approve
    // buttons, Fix It, the PPC page's pause/negative buttons). Viewing a page and
    // changing the account are separate decisions.
    { key: 'amazon-changes', label: 'Make changes on Amazon', group: 'Tools' },
];

const ESF_PAGE_KEYS = ESF_CLIENT_PAGES.map((p) => p.key);

/** Keep only keys we recognise, so a stale or hand-edited list cannot lock people out of nothing. */
const sanitizeDeniedPages = (keys) =>
    Array.isArray(keys) ? [...new Set(keys.filter((k) => ESF_PAGE_KEYS.includes(k)))] : [];

/**
 * API path matcher -> page key.
 *
 * A matcher is either a STRING PREFIX or a RegExp. Longest prefix wins, so
 * '/api/pagewise/esf/' resolves to the ESF dashboard rather than being swallowed
 * by a shorter prefix. Anything not listed is unrestricted — shared endpoints
 * (navbar, profile, location) must keep working whatever the member can see, or
 * the whole app breaks rather than one page.
 *
 * ── WHY REGEXPS ARE ALLOWED HERE AT ALL ──
 * Prefixes cannot express a route whose variable segment sits in the MIDDLE.
 * '/esf/reports/:reportKey/history' is the Report History page, but every string
 * prefix that matches it also matches '/esf/reports' — so with prefixes alone,
 * denying 'report-history' while allowing 'reports' is unexpressible, and the
 * history endpoint stays open. A RegExp says exactly what it means, and because
 * it is strictly more specific than any prefix it wins outright rather than
 * competing on length. Reach for one only when a prefix genuinely cannot do it.
 */
const API_PATH_TO_PAGE = [
    ['/api/pagewise/esf/client-dashboard', 'client-dashboard'],
    ['/api/pagewise/esf/project-status', 'status'],
    // Covers the invoice PDF route too — matching is by longest prefix, so
    // /esf/billing/invoices/:number/pdf resolves to this same entry.
    ['/api/pagewise/esf/billing', 'billing'],
    // Without this the endpoint is unguarded BY CONSTRUCTION: 'messages' is in
    // ESF_CLIENT_PAGES, so a staff member can be blocked from the page while still
    // reading every conversation through the API. That exact gap existed for
    // 'billing' until it was found.
    ['/api/pagewise/esf/messages', 'messages'],
    ['/api/pagewise/esf/untapped', 'untapped'],
    /**
     * ...and it existed a THIRD time, for Reports, until this line.
     *
     * Order matters only for the reader: the RegExp below wins over the prefix
     * regardless of position, because '/esf/reports/:key/history' would otherwise
     * resolve to 'reports' and a member denied only Report History would still be
     * served every archived report through the API.
     */
    [/^\/api\/pagewise\/esf\/reports\/[^/]+\/history(?:[/?]|$)/, 'report-history'],
    ['/api/pagewise/esf/reports', 'reports'],

    ['/api/pagewise/dashboard', 'dashboard'],
    ['/api/pagewise/product-checker', 'dashboard'],
    ['/api/pagewise/top4-products', 'dashboard'],
    ['/api/pagewise/top-priority-products', 'dashboard'],
    ['/api/pagewise/top-opportunities', 'dashboard'],
    ['/api/pagewise/top-products', 'dashboard'],

    ['/api/pagewise/your-products', 'your-products'],
    ['/api/pagewise/inventory', 'your-products'],

    ['/api/pagewise/ppc', 'ppc-dashboard'],
    ['/api/pagewise/ads', 'ppc-dashboard'],
    ['/api/pagewise/keyword-analysis', 'keyword-analysis'],

    ['/api/pagewise/profitability', 'profitibility-dashboard'],
    ['/api/pagewise/asin-wise-sales', 'profitibility-dashboard'],
    ['/api/pagewise/reimbursement', 'reimbursement-dashboard'],

    ['/api/pagewise/issues', 'issues'],
    ['/api/pagewise/account-history', 'account-history'],
    ['/api/pagewise/tasks', 'tasks'],

    // Large exports: starting one needs the page it is built from (reading/downloading your own is ungated).
    ['/api/exports/your-products', 'your-products'],
    ['/api/exports/tasks', 'tasks'],

    ['/api/qmate', 'qmate'],

    // Changes on Amazon (api/app.js mounts both behind the guards). Preparing a change
    // needs the page it is made from; sending it needs "amazon-changes".
    ['/api/actions/ads', 'ppc-dashboard'],
    ['/api/actions/feeds', 'your-products'],
    ['/api/actions/listings', 'your-products'],
    ['/api/actions/orders', 'fbm-orders'],
    ['/api/actions/inbound', 'shipments'],
    ['/api/actions/messaging', 'fbm-orders'],
    [/^\/api\/actions\/[^/]+\/(?:[0-9a-fA-F]{24}\/approve|approve-many)(?:[/?]|$)/, 'amazon-changes'],
    [/^\/api\/pagewise\/tasks\/approve-actions(?:[/?]|$)/, 'amazon-changes'],
    ['/api/listings', 'amazon-changes'],
];

/**
 * Pages with no endpoint of their own beneath a GUARDED prefix.
 *
 * The guards run on '/api/pagewise' and '/api/qmate' only (api/app.js), so this
 * list is what stops the coverage test below from being satisfied by silence: a
 * page is either mapped, or it is named here with a reason someone can check.
 *
 * `review-request` is deliberately NOT on this list even though it is unmapped,
 * because it is not a mapping gap — it is served from '/api/review', which no
 * guard is mounted on at all. Adding a mapping for it would change nothing.
 * Recorded in the test so the distinction cannot be quietly lost.
 */
const PAGES_WITHOUT_GUARDED_API = {
    'pre-analysis': 'Listing Analyzer has no endpoint of its own; its Fix It writes go to /api/listings, guarded as amazon-changes.',
    'user-logging': 'Super-admin only; never offered in the member catalogue.',
    'ecommerce-calendar': 'Static reference data held in the client bundle.',
    settings: 'Account settings are served from the shared /app routes, not /api/pagewise.',
    'review-request': 'Served from /api/review, which carries no page guard — see the test.',
};

/**
 * Which page does this API path belong to? Returns null when the path is shared
 * infrastructure and must never be blocked.
 *
 * A RegExp entry beats every prefix entry: it can only have been written because
 * no prefix expressed the route, so it is by construction the more specific rule.
 * Among prefixes, the longest wins.
 */
const pageKeyForApiPath = (path) => {
    if (typeof path !== 'string') return null;
    // Strip the query string before matching.
    const clean = path.split('?')[0];

    let prefixMatch = null;
    for (const [matcher, key] of API_PATH_TO_PAGE) {
        if (matcher instanceof RegExp) {
            if (matcher.test(clean)) return key;
            continue;
        }
        if (clean.startsWith(matcher) && (!prefixMatch || matcher.length > prefixMatch[0].length)) {
            prefixMatch = [matcher, key];
        }
    }
    return prefixMatch ? prefixMatch[1] : null;
};

/**
 * Is this staff member blocked from the given page?
 *
 * The owner is never restricted. Everyone else is checked against their
 * blocklist — admins included, since the owner can restrict them too.
 */
const isPageDeniedFor = (staffUser, pageKey, { isOwner = false } = {}) => {
    if (!pageKey || isOwner || !staffUser) return false;
    const denied = sanitizeDeniedPages(staffUser.esfDeniedPages);
    return denied.includes(pageKey);
};

/**
 * The same pages, for members of a seller account ("Add member"). Same keys and
 * the same API mapping, so one blocklist format and one guard shape serve both.
 *
 * The Estore Factory group only exists inside an ESF client's account, so it is
 * offered only there; User Logging is a super-admin page and never offered.
 */
const memberPageCatalogue = ({ includeEsfPages = false } = {}) =>
    ESF_CLIENT_PAGES
        .filter((page) => page.key !== 'user-logging')
        .filter((page) => includeEsfPages || page.group !== 'Estore Factory')
        .map((page) => (page.key === 'settings' ? { ...page, label: 'Settings' } : page));

module.exports = {
    memberPageCatalogue,
    ESF_CLIENT_PAGES,
    ESF_PAGE_KEYS,
    API_PATH_TO_PAGE,
    PAGES_WITHOUT_GUARDED_API,
    sanitizeDeniedPages,
    pageKeyForApiPath,
    isPageDeniedFor,
};
