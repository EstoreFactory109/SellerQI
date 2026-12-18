// eStore Factory settings, read from the environment. SellerQI's backend is eStore Factory's backend: the pages
// (access.estorefactory.com, a static site) call it on this same address, and BidBison and Refunzo read its sign-in.
const trimSlash = (value) => String(value || '').trim().replace(/\/+$/, '');
const originOf = (value) => {
    try {
        return new URL(trimSlash(value)).origin;
    } catch {
        return trimSlash(value);
    }
};
const list = (value) => String(value || '').split(',').map((v) => v.trim()).filter(Boolean);

// The products that read the shared sign-in. SellerQI is this backend itself.
const APP_DEFAULTS = {
    bidbison: { url: 'https://advertising.estorefactory.com', adminUrl: 'https://advertising.estorefactory.com/manage-user' },
    refunzo: { url: 'https://refunzo.estorefactory.com/app', adminUrl: 'https://refunzo.estorefactory.com/admin/?esf=1' },
};
const appConfig = (id) => {
    const key = id.toUpperCase();
    const customUrl = trimSlash(process.env[`APP_${key}_URL`]);
    const url = customUrl || APP_DEFAULTS[id].url;
    return {
        id,
        url,
        // A custom address that is just the default keeps the default admin page (Bid Bison's is /manage-user, not /admin).
        // Refunzo's back office is /admin/ at the site root (its app is under /app), opened with ?esf=1 so it signs the admin in.
        adminUrl: process.env[`APP_${key}_ADMIN_URL`] || (customUrl && customUrl !== APP_DEFAULTS[id].url
            ? (id === 'refunzo' ? `${originOf(customUrl)}/admin/?esf=1` : `${customUrl}/admin`)
            : APP_DEFAULTS[id].adminUrl),
        // The app reads the shared sign-in cookie (esf_at). Until then it can't be launched.
        sharedLogin: process.env[`APP_${key}_SHARED_LOGIN`] === 'true',
        // Base URL of the app's internal API that account and billing changes are pushed to. Unset = they wait.
        internalUrl: trimSlash(process.env[`APP_${key}_INTERNAL_URL`]),
    };
};

/** Read on each call, so tests (and a restart with new settings) see the current environment. */
const estorefactory = () => {
    // The eStore Factory pages. Setting it is what switches the eStore Factory part on.
    const pagesOrigin = process.env.ESF_PAGES_ORIGIN ? originOf(process.env.ESF_PAGES_ORIGIN) : '';
    const dashboardUrl = trimSlash(process.env.ESF_DASHBOARD_URL || process.env.CLIENT_BASE_URL || 'http://localhost:5173');
    const apps = { bidbison: appConfig('bidbison'), refunzo: appConfig('refunzo') };
    const legacyDashboardHosts = list(process.env.ESF_LEGACY_DASHBOARD_HOSTS).map((host) => host.toLowerCase());
    return {
        enabled: Boolean(pagesOrigin),
        pagesOrigin,
        dashboardUrl,
        // Where an admin's "open SellerQI admin" goes.
        dashboardAdminUrl: trimSlash(process.env.ESF_DASHBOARD_ADMIN_URL || `${dashboardUrl}/manage-accounts`),
        // Old dashboard addresses (e.g. members.sellerqi.com): a page visit there moves to the dashboard, same path.
        legacyDashboardHosts,
        apps,
        // A page on the eStore Factory site.
        page: (path = '/') => `${pagesOrigin || 'http://localhost:5500'}${path}`,
        // Browsers allowed to call this backend with cookies: SellerQI's own front-end (CORS_ORIGIN_DOMAIN, comma-separated),
        // the eStore Factory pages, and the products that read the shared sign-in (they renew it at /app/platform/auth/refresh).
        // With eStore Factory on, also the dashboard itself and the old dashboard addresses: a tab still open on
        // members.sellerqi.com (or a bundle cached there) calls the API on the dashboard address, and without these the
        // browser blocks every call (no Access-Control-Allow-Origin), so the admin and the dashboard load nothing.
        allowedOrigins: [...new Set([
            ...list(process.env.CORS_ORIGIN_DOMAIN).map(originOf),
            ...(pagesOrigin ? [pagesOrigin, originOf(dashboardUrl)] : []),
            ...(pagesOrigin ? legacyDashboardHosts.map((host) => (host.includes('://') ? originOf(host) : `https://${host}`)) : []),
            ...Object.values(apps).filter((app) => app.sharedLogin).map((app) => originOf(app.url)),
            ...list(process.env.ESF_CORS_ORIGINS).map(originOf),
        ])],
    };
};

module.exports = { estorefactory, originOf, trimSlash };
