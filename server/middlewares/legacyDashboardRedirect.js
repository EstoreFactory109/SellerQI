/**
 * Old dashboard addresses (ESF_LEGACY_DASHBOARD_HOSTS, e.g. members.sellerqi.com): a page visit there moves to the
 * dashboard (dashboard.estorefactory.com), same path. Only a browser GET for a page: API calls and the Stripe,
 * Razorpay and Amazon notifications still sent there (webhooks do not follow redirects) are served as before.
 */
const { estorefactory } = require('../config/estorefactory.js');

const NOT_PAGES = /^\/(app|api|internal|webhooks?)(\/|$)/;

const legacyDashboardRedirect = (req, res, next) => {
    const esf = estorefactory();
    if (!esf.enabled || !esf.legacyDashboardHosts.length) return next();
    const host = String(req.hostname || '').toLowerCase();
    if (!esf.legacyDashboardHosts.includes(host) || !['GET', 'HEAD'].includes(req.method) || NOT_PAGES.test(req.path) || !req.accepts('html')) return next();
    return res.redirect(301, `${esf.dashboardUrl}${req.originalUrl}`);
};

module.exports = { legacyDashboardRedirect };
