require('dotenv').config()
const express=require('express')
const app=express();

// Production runs behind nginx on the same host, so without this `req.ip` is
// nginx's socket address and every client looks like one caller — which silently
// collapsed all rate limiting into a single shared bucket, and made the
// anonymous IP search quota global. `1` trusts exactly that one hop; `true`
// would let a client spoof X-Forwarded-For to evade both.
app.set('trust proxy', 1);

// eStore Factory: a page visit on an old dashboard address (ESF_LEGACY_DASHBOARD_HOSTS) moves to the dashboard.
app.use(require('../middlewares/legacyDashboardRedirect.js').legacyDashboardRedirect);

const path=require('path')
const fs=require('fs')
const _dirname=path.resolve()
 
const cors = require('cors')
const cookieParser=require('cookie-parser')
const helmet = require('helmet')


const userRoute=require('../routes/user.routes.js')
const tokenRoute=require('../routes/spi.tokens.routes.js')
const spapiroute=require('../routes/spi.routes.js');
const analysingRoute=require('../routes/analysing.routes.js')
const testRoute=require('../routes/testRoutes.js')
const accountHistoryRoute=require('../routes/AccountHistory.routes.js')
const cacheRoute=require('../routes/cache.routes.js')
const backgroundJobsRoute=require('../routes/backgroundJobs.routes.js')
const jobStatusRoute=require('../routes/jobStatus.routes.js')
const profileRoute=require('../routes/profile.routes.js')
const stripeRoute=require('../routes/stripe.routes.js')
const razorpayRoute=require('../routes/razorpay.routes.js')
const supportTicketRoute=require('../routes/supportTicket.routes.js')
const adminRoute=require('../routes/admin.routes.js')
const esfRoute=require('../routes/esf.routes.js')
const esfPageGuard=require('../middlewares/Auth/esfPageGuard.js')
// Same idea for members of a seller account ("Add member" page access).
const memberPageGuard=require('../middlewares/Auth/memberPageGuard.js')
const userDetailsRoute=require('../routes/userDetails.routes.js')
const userLocationRoute=require('../routes/userLocation.routes.js')
const onboardingRoute=require('../routes/onboarding.routes.js')
const activityRoute=require('../routes/activity.routes.js')
const reimbursementRoute=require('../routes/reimbursement.routes.js')
const mcpRoute=require('../routes/mcp.routes.js')
const pageWiseDataRoute=require('../routes/pageWiseData.routes.js')
const exportsRoute=require('../routes/exports.routes.js')
const totalSalesFilterRoute=require('../routes/totalSalesFilter.routes.js')
const buyboxTestRoute=require('../routes/buyboxTest.routes.js')
const mcpEconomicsTestRoute=require('../routes/mcpEconomicsTest.routes.js')
const mcpSalesOnlyTestRoute=require('../routes/mcpSalesOnlyTest.routes.js')
const inventoryReportsTestRoute=require('../routes/inventoryReportsTest.routes.js')
const searchTermsTestRoute=require('../routes/searchTermsTest.routes.js')
const restockInventoryTestRoute=require('../routes/restockInventoryTest.routes.js')
const reimbursementTestRoute=require('../routes/reimbursementTest.routes.js')
const shipmentTestRoute=require('../routes/shipmentTest.routes.js')
const inactiveSKUIssuesTestRoute=require('../routes/inactiveSKUIssuesTest.routes.js')
const activeProductsTestRoute=require('../routes/activeProductsTest.routes.js')
const merchantListingsTestRoute=require('../routes/merchantListingsTest.routes.js')
const updateProductContentTestRoute=require('../routes/updateProductContentTest.routes.js')
const updateProductContentRoute=require('../routes/updateProductContent.routes.js')
const sixMonthUserMaintenanceTestRoute=require('../routes/sixMonthUserMaintenanceTest.routes.js')
const cogsRoute=require('../routes/cogs.routes.js')
const removalReceiptsRoute=require('../routes/removalReceipts.routes.js')
const authorizedResellersRoute=require('../routes/authorizedResellers.routes.js')
const expensesRoute=require('../routes/expenses.routes.js')
const fbaInventoryRoute=require('../routes/fbaInventory.routes.js')
const asinWiseSalesRoute=require('../routes/asinWiseSales.routes.js')
const profitabilityRoute=require('../routes/profitability.routes.js')
const financeDashboardRoute=require('../routes/financeDashboard.routes.js')
const integrationRoute=require('../routes/integration.routes.js')
const zohoRoute=require('../routes/zoho.routes.js')
const gmailRoute=require('../routes/gmail.routes.js')
const gdriveRoute=require('../routes/gdrive.routes.js')
const alertsRoute=require('../routes/alerts.routes.js')
const qmateRoute=require('../routes/qmate.routes.js')
const amazonActionsRoute=require('../routes/amazonActions.routes.js')
const whatsappRoute=require('../routes/whatsapp.routes.js')
const reviewRoute=require('../routes/review.routes.js')
const rankingContentAIRoute=require('../routes/rankingContentAI.routes.js')
const demoRoute=require('../routes/demo.routes.js')
const membersRoute=require('../routes/members.routes.js')
const dbConnect=require('../config/dbConn.js')
const logger=require('../utils/Logger.js')
const {connectRedis} = require('../config/redisConn.js')
const { jobScheduler } = require('../Services/BackgroundJobs/JobScheduler.js')
const { initializeEmailReminderJob } = require('../Services/BackgroundJobs/sendEmailAfter48Hrs.js')
const { setupDailyUpdateCron } = require('../Services/BackgroundJobs/cronProducer.js')
const config = require('../config/config.js')
const { globalErrorHandler } = require('../middlewares/errorHandler.js')
// Global rate limiter disabled - only authentication rate limiters are active
// const { globalRateLimiter } = require('../middlewares/rateLimiting.js')

// ============================================================================
// Test routes gating
// ============================================================================
// By default: enabled in non-production, disabled in production.
// Override: set ENABLE_TEST_ROUTES=true to force-enable (useful for staging).
const testRoutesEnabled =
    process.env.ENABLE_TEST_ROUTES === 'true' ||
    (process.env.NODE_ENV && process.env.NODE_ENV !== 'production') ||
    !process.env.NODE_ENV;


// No allowedHeaders list, so the browser's requested headers (incl. the per-page X-Marketplace)
// are reflected back. A custom header makes every API call preflighted; maxAge lets the browser
// cache that preflight for 10 minutes instead of sending one before each request.
// SellerQI's front-end, the eStore Factory pages, and the products that read the shared sign-in (config/estorefactory.js).
const { estorefactory } = require('../config/estorefactory.js')
const corsOrigins = estorefactory().allowedOrigins
app.use(cors({origin:corsOrigins.length ? corsOrigins : process.env.CORS_ORIGIN_DOMAIN,credentials:true,maxAge:600}))
app.use(cookieParser());

// Helmet security headers - configured to work with existing setup
// Applied early in middleware chain, before routes
app.use(helmet({
    // Content Security Policy - configured to allow your frontend and APIs
    contentSecurityPolicy: {
        useDefaults: false, // Disable defaults to have full control
        directives: {
            defaultSrc: ["'self'"], // Base policy - allow same origin
            styleSrc: ["'self'", "'unsafe-inline'", "https:"], // Allow inline styles and external stylesheets
            scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://www.googletagmanager.com", "https://static.hotjar.com", "https://connect.facebook.net", "https://analytics.ahrefs.com", "https://www.clarity.ms", "https://*.clarity.ms", "https://mediaassets-in.blr1.cdn.digitaloceanspaces.com", "https:"], // Allow inline scripts, eval, and external analytics
            scriptSrcElem: ["'self'", "'unsafe-inline'", "https://www.googletagmanager.com", "https://static.hotjar.com", "https://connect.facebook.net", "https://analytics.ahrefs.com", "https://www.clarity.ms", "https://*.clarity.ms", "https://mediaassets-in.blr1.cdn.digitaloceanspaces.com", "https:"], // Allow script elements (like dynamically loaded scripts)
            scriptSrcAttr: ["'unsafe-inline'"], // Allow inline event handlers (onclick, etc.)
            imgSrc: ["'self'", "data:", "https:"], // Allow images from any HTTPS source
            connectSrc: ["'self'", process.env.CORS_ORIGIN_DOMAIN, "https://www.google-analytics.com", "https://www.googletagmanager.com", "https://static.hotjar.com", "https://api.hotjar.com", "wss://ws.hotjar.com", "https://www.facebook.com", "https://*.clarity.ms", "https://mpc-prod-16-s6uit34pua-uk.a.run.app", "https://demo-1.conversionsapigateway.com", "https://www.google.com", "https://www.googleadservices.com", "https:", "wss:"].filter(Boolean), // Allow API connections and WebSockets from any HTTPS/WSS source
            fontSrc: ["'self'", "data:", "https://members.sellerqi.com", "https://*.sellerqi.com", "https:"], // Allow fonts from members.sellerqi.com, all sellerqi.com subdomains, and any HTTPS source
            objectSrc: ["'none'"],
            mediaSrc: ["'self'", "https:"],
            frameSrc: ["'self'", "https://www.facebook.com", "https://www.googletagmanager.com", "https:"], // Allow iframes from same origin, Facebook, Google Tag Manager, and any HTTPS source
            workerSrc: ["'self'", "blob:"], // Allow web workers
            childSrc: ["'self'", "blob:"], // Allow child contexts
            baseUri: ["'self'"], // Allow base URI from same origin
            formAction: ["'self'"], // Allow form submissions to same origin
            upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null, // Only in production
        },
    },
    // Cross-Origin policies - configured to work with CORS and cookies
    crossOriginEmbedderPolicy: false, // Disabled to avoid breaking frontend
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" }, // Allows popups for OAuth/payments
    crossOriginResourcePolicy: { policy: "cross-origin" }, // Allows cross-origin resources (needed for CORS)
    // HSTS - only in production with HTTPS
    hsts: {
        maxAge: 31536000, // 1 year
        includeSubDomains: true,
        preload: true
    },
    // X-Frame-Options - allow same origin framing (for iframes if needed)
    frameguard: { action: 'sameorigin' },
    // X-Content-Type-Options - prevent MIME type sniffing
    noSniff: true,
    // X-XSS-Protection - legacy browser protection
    xssFilter: true,
    // Referrer Policy
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    // Permissions Policy (formerly Feature Policy)
    permissionsPolicy: {
        features: {
            geolocation: ["'self'"],
            microphone: ["'none'"],
            camera: ["'none'"],
        },
    },
}));
 
// Stripe webhook route MUST come before express.json() middleware
// because Stripe requires raw body for signature verification
app.use('/app/stripe/webhook', express.raw({type: 'application/json'}));

// WhatsApp (Meta Cloud API) webhook needs the raw body for X-Hub-Signature-256
// verification — must come before express.json(), same as Stripe. The GET
// verification handshake has no body, so this is a no-op for it.
app.use('/api/whatsapp/webhook', express.raw({type: 'application/json'}));

// Costs (COGS) uploads carry up to a thousand rows per request (read from the template in the browser).
app.use('/api/cogs', express.json({limit:"1mb"}));

// Large-export requests carry the page's own header rows (up to ~200 KB), more than the global limit.
app.use('/api/exports', express.json({limit:"256kb"}));

// Apply JSON parsing for all other routes
app.use(express.json({limit:"16kb"}));
app.use(express.urlencoded({extended:true,limit:"16kb",}))

// Global rate limiting disabled - only authentication rate limiters are active
// Webhooks are automatically skipped (handled in rateLimiting.js)
// Static files are excluded (handled by express.static before this)
// app.use(globalRateLimiter);


app.use('/app/demo',demoRoute)
app.use('/app',userRoute)
app.use('/app/token',tokenRoute)
app.use('/app/info',spapiroute)
app.use('/app/analyse',analysingRoute)
if (testRoutesEnabled) {
    app.use('/app/test', testRoute);
}
app.use('/app/accountHistory',accountHistoryRoute)
app.use('/app/cache',cacheRoute)
app.use('/app/jobs',backgroundJobsRoute)
app.use('/app/job-status',jobStatusRoute)
app.use('/app/profile',profileRoute)
app.use('/app/stripe',stripeRoute)
app.use('/app/razorpay',razorpayRoute)
app.use('/app/support',supportTicketRoute)
app.use('/app/auth',adminRoute)
app.use('/app/esf',esfRoute)
// eStore Factory's shared sign-in, for BidBison and Refunzo (keys, refresh, logout).
app.use('/app/platform',require('../routes/platform.routes.js'))
app.use('/app/billing',require('../routes/billing.routes.js'))
// eStore Factory's services page opening BidBison, Refunzo and the dashboard.
app.use('/app/apps',require('../routes/apps.routes.js'))
// Members of a seller account ("Add member" in the seller sidebar).
app.use('/app/members',membersRoute)
app.use('/app/getUserDetails',userDetailsRoute)
app.use('/app/user-location',userLocationRoute)
app.use('/app/onboarding',onboardingRoute)
app.use('/app/activity',activityRoute)
app.use('/app/reimbursements',reimbursementRoute)
app.use('/app/mcp',mcpRoute)
// Enforces ESF per-member page access before any client data is served.
// No-ops unless an ESF staff session is viewing an ESF client.
app.use('/api/pagewise',esfPageGuard,memberPageGuard,pageWiseDataRoute)
// Large exports (built in the background, kept one hour). Guarded by the page each export belongs to.
app.use('/api/exports',esfPageGuard,memberPageGuard,exportsRoute)
app.use('/api/total-sales',totalSalesFilterRoute)
if (testRoutesEnabled) {
    app.use('/api/test', testRoute);
    app.use('/api/test/buybox', buyboxTestRoute);
    app.use('/api/test/mcp-economics', mcpEconomicsTestRoute);
    app.use('/api/test/mcp-sales-only', mcpSalesOnlyTestRoute);
    app.use('/api/test/inventory', inventoryReportsTestRoute);
    app.use('/api/test/search-terms', searchTermsTestRoute);
    app.use('/api/test/restock-inventory', restockInventoryTestRoute);
    app.use('/api/test/reimbursement', reimbursementTestRoute);
    app.use('/api/test/shipment', shipmentTestRoute);
    app.use('/api/test/inactive-sku-issues', inactiveSKUIssuesTestRoute);
    app.use('/api/test/active-products', activeProductsTestRoute);
    app.use('/api/test/merchant-listings', merchantListingsTestRoute);
    app.use('/api/test/update-product-content', updateProductContentTestRoute);
    app.use('/api/test/six-month-maintenance', sixMonthUserMaintenanceTestRoute);
} else {
    logger.info('Test routes are disabled (production-safe). Set ENABLE_TEST_ROUTES=true to enable.');
}
app.use('/api/listings',esfPageGuard,memberPageGuard,updateProductContentRoute)
app.use('/api/actions',esfPageGuard,memberPageGuard,amazonActionsRoute)
app.use('/api/cogs',cogsRoute)
app.use('/api/removal-receipts',removalReceiptsRoute)
app.use('/api/authorized-resellers',authorizedResellersRoute)
app.use('/api/expenses',expensesRoute)
app.use('/api/fba-inventory',fbaInventoryRoute)
app.use('/api/asin-wise-sales',asinWiseSalesRoute)
app.use('/api/profitability',profitabilityRoute)
app.use('/api/finance-dashboard',financeDashboardRoute)
app.use('/api/integration',integrationRoute)
app.use('/api/zoho',zohoRoute)
app.use('/api/gmail',gmailRoute)
app.use('/api/gdrive',gdriveRoute)
app.use('/api/alerts',alertsRoute)
app.use('/api/qmate',esfPageGuard,memberPageGuard,qmateRoute)
app.use('/api/whatsapp',whatsappRoute)
app.use('/api/ai',rankingContentAIRoute)
app.use('/api/review',reviewRoute)

// Amazon's return address (registered with Amazon): the backend saves the approval, then redirects to the next screen.
app.get('/auth/callback',require('../controllers/user-auth/AmazonConnectController.js').amazonCallback)

// The dashboard's built files. Those under /assets/ carry a content hash in their name (Vite), so the browser keeps
// them for a year and never downloads the 5 MB bundle again until a deploy changes its name. Everything else
// (index.html, which names the current bundle) is checked with the server on every visit.
const DASHBOARD_ASSET_CACHE = 'public, max-age=31536000, immutable'
app.use(express.static(path.join(_dirname,'/client/dist'), {
    setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(filePath) ? DASHBOARD_ASSET_CACHE : 'no-cache')
    }
}))
 
app.get('*',(req,res,next)=>{
    // Skip API routes - they should be handled by their respective routers
    if (req.path.startsWith('/app/') || req.path.startsWith('/api/')) {
        return next();
    }
    
    const indexPath = path.resolve(_dirname,'client/dist/index.html');
    
    // Check if file exists before trying to send it
    if (!fs.existsSync(indexPath)) {
        logger.error('index.html file not found:', {
            path: indexPath,
            url: req.url,
            dirname: _dirname
        });
        return res.status(500).json({ 
            error: 'Frontend build not found. Please build the client application.',
            path: indexPath
        });
    }
    
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexPath, (err) => {
        if (err) {
            logger.error('Error serving index.html:', {
                error: err.message,
                stack: err.stack,
                path: indexPath,
                url: req.url,
                code: err.code
            });
            // If file doesn't exist or there's an error, send a 404 or 500
            if (err.code === 'ENOENT') {
                res.status(404).json({ error: 'Page not found' });
            } else {
                res.status(500).json({ error: 'Internal server error', details: err.message });
            }
        }
    });
})

// Global error handler: catches next(err) from any route, returns JSON (no stack in production)
app.use(globalErrorHandler);

// Initialize all services in proper order
const initializeServices = async () => {
    try {
        // Step 1: Connect to MongoDB first
        await dbConnect();
        logger.info('Connection to database established');
        
        // Step 2: Wait a moment to ensure MongoDB connection is fully ready
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // Step 3: Connect to Redis
        try {
            await connectRedis();
            logger.info('Redis initialized successfully');
        } catch (error) {
            logger.error('Failed to initialize redis:', error);
            process.exit(1);
        }
        
        // Step 4: Initialize background jobs (after DB is connected)
        await initializeBackgroundJobs();

        // Step 5: eStore Factory's background work (messages to BidBison and Refunzo, Refunzo's commission), when it is on.
        // ESF_RUN_WORKER=false on API processes that should not run it.
        if (require('../config/estorefactory.js').estorefactory().enabled && process.env.ESF_RUN_WORKER !== 'false') {
            await require('../Services/Platform/PlatformWorker.js').startPlatformWorker()
                .catch((error) => logger.error(`eStore Factory worker could not start (is the queue Redis up?): ${error.message}`));
        }
        
    } catch (err) {
        logger.error(`Error in connecting to database: ${err}`);
        // Don't exit - let the app continue, but background jobs won't work
    }
};

const redisConnection = async () => {
    try {
        // Connect to Redis once when app starts
        await connectRedis();
        logger.info('Redis initialized successfully');
       
    } catch (error) {
        logger.error('Failed to initalize redis:', error);
        process.exit(1);
    }
};
 
// Background jobs initialization
//
// Cron ownership is controlled by env flag `CRON_PRODUCER_STANDALONE`:
//   - false / unset  → API server runs all crons in-process (original behavior, backward-compatible)
//   - true           → API server is HTTP-only; crons run in the dedicated
//                      `cron-producer` PM2 process (see cronProducerStandalone.js)
//
// Rationale: decoupling cron from HTTP lets us safely scale API to multiple
// instances and survive API restarts without missing job production windows.
// Default unchanged so the existing single-instance deploy keeps working.
const initializeBackgroundJobs = async () => {
    // Check if background jobs are disabled via config file
    const backgroundJobsEnabled = config.backgroundJobs?.enabled !== false;
    
    if (!backgroundJobsEnabled) {
        logger.warn('⚠️  Background jobs are DISABLED (config.backgroundJobs.enabled = false)');
        logger.warn('⚠️  Automatic data fetching is inactive - manual testing mode');
        return;
    }

    // When the dedicated cron-producer PM2 process is responsible for crons,
    // the API server must NOT register any cron schedulers. Doing so would
    // cause duplicate enqueueing every hour (one tick per API instance + one
    // tick from cron-producer).
    if (process.env.CRON_PRODUCER_STANDALONE === 'true') {
        logger.info('🟢 CRON_PRODUCER_STANDALONE=true — API server is HTTP-only; all crons run in the cron-producer process.');
        return;
    }

    try {
        // NEW: Initialize queue-based cron producer (replaces old batch processing)
        // This ONLY enqueues user IDs - actual processing is done by separate worker processes
        if (config.backgroundJobs?.jobs?.dailyUpdates !== false) {
            setupDailyUpdateCron({ enabled: true });
            logger.info('✅ Queue-based daily update cron producer initialized (enqueues users only)');
        } else {
            logger.warn('⚠️  Daily updates cron is disabled in config');
        }

        // Keep other background jobs (cache cleanup, health check, etc.)
        // Initialize background job scheduler for non-daily-update jobs
        // Check if MongoDB is connected before initializing
        const mongoose = require('mongoose');
        if (mongoose.connection.readyState !== 1) {
            logger.warn('MongoDB not ready, waiting before initializing job scheduler...');
            await new Promise((resolve) => {
                if (mongoose.connection.readyState === 1) {
                    resolve();
                } else {
                    mongoose.connection.once('connected', resolve);
                    // Timeout after 10 seconds
                    setTimeout(() => {
                        logger.warn('MongoDB connection timeout, proceeding anyway...');
                        resolve();
                    }, 10000);
                }
            });
        }
        
        await jobScheduler.initialize();
        logger.info('Background job scheduler initialized successfully');
       
        // Initialize email reminder cron job
        const emailJobInitialized = initializeEmailReminderJob();
        if (emailJobInitialized) {
            logger.info('Email reminder job initialized successfully');
        } else {
            logger.error('Failed to initialize email reminder job');
        }
       
    } catch (error) {
        logger.error('Failed to initialize background job scheduler:', error);
        // Don't exit process for job scheduler failure, just log it
    }
};
 
// Initialize all services in proper order
initializeServices();

// Log status based on config
if (config.backgroundJobs?.enabled !== false) {
    logger.info('✅ Background jobs enabled - automatic data fetching active');
} else {
    logger.info('⏸️  Background jobs disabled - manual testing mode');
}


module.exports=app

