// The eStore Factory part of this backend: the API behind the eStore Factory pages (sign-up, onboarding, services, billing,
// profile), the common login every product reads, the JWKS and service tokens, and the Stripe webhook for its billing.
//
// mountEsf(app) is called first thing in server/api/app.js. Everything here answers only on the portal host (ESF_PORTAL_HOST,
// e.g. app.estorefactory.com); every other host falls straight through to SellerQI as before. With ESF_PORTAL_HOST unset
// nothing is mounted at all.
const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const { env, isProduction } = require('./config/env.js');
const { ensureIndexes } = require('./db/indexes.js');
const { errorMiddleware } = require('./middleware/errorMiddleware.js');
const { originCheck } = require('./middleware/originCheck.js');
const { requestLogger } = require('./middleware/requestLogger.js');
const { BillingController } = require('./controllers/billingController.js');
const { asyncHandler } = require('./utils/asyncHandler.js');
const { currentRequestId, logger } = require('./utils/logger.js');
const hostOf = (req) => String(req.hostname || '').toLowerCase();
// The connect page's forms post to /onboarding/*/start, which redirects to Amazon's consent pages: the browser checks
// form-action against those too.
const { ADS_OAUTH_BASE_BY_REGION, MARKETPLACES } = require('./onboarding/marketplaces.js');
const AMAZON_CONSENT_ORIGINS = [...new Set([...MARKETPLACES.map((m) => m.sellerCentralUrl), ...Object.values(ADS_OAUTH_BASE_BY_REGION)])];
// What the browser may load and where forms may post, on the eStore Factory pages. `extra` lets later parts add the Amazon
// consent pages the onboarding forms post to.
const securityHeaders = (formAction = []) => helmet({
    contentSecurityPolicy: {
        directives: {
            'form-action': ["'self'", ...formAction],
            'script-src': ["'self'", 'https://js.stripe.com'],
            'frame-src': ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'],
            'connect-src': ["'self'", 'https://api.stripe.com'],
            'img-src': ["'self'", 'data:', 'https://*.stripe.com'],
            'upgrade-insecure-requests': isProduction() ? [] : null
        }
    }
});
// The router for the portal host. `parts` are added by the later pieces (sign-in, onboarding, pages); each is
// { path, router } mounted after the shared middleware.
const buildRouter = ({ parts = [], formAction = [], pages } = {}) => {
    const router = express.Router();
    router.use(requestLogger);
    router.use(securityHeaders([...AMAZON_CONSENT_ORIGINS, ...formAction]));
    // Same-origin for the pages; BidBison's and Refunzo's origins call /auth/refresh and /auth/logout with credentials.
    router.use(cors({ origin: env.corsOrigins, credentials: true, exposedHeaders: ['X-Request-Id'] }));
    router.use(cookieParser());
    // Stripe signs the raw body, so this comes before the JSON parser.
    router.post('/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }), asyncHandler(new BillingController().webhook));
    router.use(express.json({ limit: '50kb' }));
    router.use(express.urlencoded({ extended: true, limit: '50kb' }));
    router.use(originCheck);
    router.get('/health', (_req, res) => res.status(200).json({ ok: true }));
    router.use('/auth', require('./routes/authRoutes.js'));
    router.use('/account', require('./routes/accountRoutes.js'));
    router.use('/onboarding', require('./routes/onboardingRoutes.js'));
    router.use('/billing', require('./routes/billingRoutes.js'));
    router.use('/oauth', require('./routes/oauthRoutes.js'));
    router.use('/internal/v1', require('./routes/internalRoutes.js'));
    router.get('/.well-known/jwks.json', require('./routes/oauthRoutes.js').jwksHandler);
    for (const part of parts)
        router.use(part.path, part.router);
    if (pages)
        router.use(pages);
    router.use((_req, res) => {
        res.locals.logReason = 'no route matches this path';
        const requestId = currentRequestId();
        res.status(404).json({ error: 'Not found', ...(requestId ? { requestId } : {}) });
    });
    router.use(errorMiddleware);
    return router;
};
// Once the database is connected (SellerQI connects it in initializeServices): create the esf_* indexes, then start the worker in
// this process unless ESF_RUN_WORKER=false (run `npm run esf:worker` somewhere else then).
const startWhenConnected = (runWorker) => {
    const mongoose = require('mongoose');
    const run = async () => {
        await ensureIndexes()
            .then(() => logger.info('eStore Factory indexes in place'))
            .catch((error) => logger.error('Could not create the esf_* indexes (run npm run esf:indexes)', error));
        if (runWorker) {
            await require('./workers/index.js').startEsfWorker()
                .catch((error) => logger.error('The eStore Factory worker could not start (is the queue Redis up?)', error));
        }
    };
    if (mongoose.connection.readyState === 1)
        void run();
    else
        mongoose.connection.once('connected', () => void run());
};
// A page visit on an old dashboard host moves to the dashboard with the same path. Only a browser GET for a page: API calls,
// and the Stripe, Razorpay and Amazon notifications still sent there (webhooks do not follow redirects), are served as before.
const NOT_PAGES = /^\/(app|api|internal|webhooks?)(\/|$)/;
const legacyDashboardRedirect = (req, res, next) => {
    if (!env.legacyDashboardHosts.includes(hostOf(req)) || !['GET', 'HEAD'].includes(req.method) || NOT_PAGES.test(req.path) || !req.accepts('html'))
        return next();
    res.redirect(301, `${env.dashboardUrl}${req.originalUrl}`);
};
// The eStore Factory pages (sign-up to the services page, billing, profile): plain HTML in esf-web/, served on the portal host
// after the API routes. Pages are revalidated on every visit so a release shows at once; assets are cached for an hour.
const ESF_WEB = path.resolve(__dirname, '../../esf-web');
// The only pages search engines may list. Everything else (OTP, onboarding, services, billing, profile) is private and
// carries noindex in its own head.
const PUBLIC_PAGES = ['/sign-up/', '/sign-in/', '/forgot-password/'];
const robotsTxt = () => {
    // Outside production (staging, a laptop) nothing may be listed, so a test site never shows up in search.
    if (!isProduction())
        return 'User-agent: *\nDisallow: /\n';
    return ['User-agent: *', ...PUBLIC_PAGES.map((p) => `Allow: ${p}`), 'Disallow: /', '',
        `Sitemap: ${env.portalOrigin}/sitemap.xml`, ''].join('\n');
};
const sitemapXml = () => ['<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...PUBLIC_PAGES.map((p) => `  <url><loc>${env.portalOrigin}${p}</loc></url>`),
    '</urlset>', ''].join('\n');
const pagesRouter = (root = ESF_WEB) => {
    const pages = express.Router();
    pages.get('/', (_req, res) => res.redirect(302, '/sign-in/'));
    pages.get('/robots.txt', (_req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt()));
    pages.get('/sitemap.xml', (_req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml()));
    pages.use(express.static(root, {
        index: 'index.html',
        redirect: true,
        dotfiles: 'ignore',
        maxAge: isProduction() ? '1h' : 0,
        setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); }
    }));
    return pages;
};
const mountEsf = (app, options = {}) => {
    if (!env.portalHost)
        return false;
    if (env.legacyDashboardHosts.length)
        app.use(legacyDashboardRedirect);
    const router = buildRouter({ pages: pagesRouter(), ...options });
    app.use((req, res, next) => (hostOf(req) === env.portalHost ? router(req, res, next) : next()));
    if (options.background !== false)
        startWhenConnected(process.env.ESF_RUN_WORKER !== 'false');
    logger.info('eStore Factory mounted', { host: env.portalHost, dashboard: env.dashboardUrl });
    return true;
};

module.exports = { mountEsf, buildRouter, hostOf, legacyDashboardRedirect, pagesRouter, robotsTxt, sitemapXml, PUBLIC_PAGES, ESF_WEB };
