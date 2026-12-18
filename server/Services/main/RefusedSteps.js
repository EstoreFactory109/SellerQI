/**
 * Re-runs first-fetch steps Amazon refused for being busy.
 *
 * BidBison, Refunzo and SellerQI share one Amazon allowance per seller (same Amazon app), so a new customer's first fetch
 * can be answered "too many requests" (429, QuotaExceeded, "Duplicate request"). Before this, such a step simply stayed
 * empty until a later daily run happened to fetch it.
 *
 * How it works:
 *   - `note()` is called with a phase's failed steps. Refusals among the steps listed in STEPS are remembered per
 *     account and marketplace (RefusedStep), and ONE one-shot job (sched_refused_retry) is queued 30 minutes later.
 *   - The job (`run()`) takes the remembered steps, re-runs them one after the other with fresh tokens (one at a time,
 *     so the retry itself does not burst the allowance), and remembers again whatever Amazon still refuses.
 *   - At most MAX_ATTEMPTS tries per step, counted from the first refusal; after that it is left to the daily runs and
 *     sweepers, as before.
 * Only throttling is retried: any other failure (no access, bad data) would fail the same way again.
 * Never throws into the first fetch: remembering or queueing a retry must not fail the step that was refused.
 */
const mongoose = require('mongoose');
const logger = require('../../utils/Logger.js');

const RETRY_DELAY_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const PHASE = 'sched_refused_retry';

/** Amazon said "busy, try later" (not "no access" or bad data). */
const REFUSAL = /quotaexceeded|\b429\b|too many requests|throttl|rate ?limit|duplicate request/i;
const isRefusal = (message) => REFUSAL.test(String(message || ''));

const refusedStepSchema = new mongoose.Schema({
    User: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    country: { type: String, required: true },
    region: { type: String, required: true },
    // step name -> tries so far (1 = the refusal in the first fetch)
    steps: { type: Map, of: Number, default: {} },
    lastError: { type: String, default: null },
}, { timestamps: true });
refusedStepSchema.index({ User: 1, country: 1, region: 1 }, { unique: true });
const RefusedStep = mongoose.models.RefusedStep || mongoose.model('RefusedStep', refusedStepSchema);

const spReport = (path) => (ctx, tm) => tm.wrapSpApiFunction(require(path), ctx.userId, ctx.RefreshToken, ctx.AdsRefreshToken)
    (ctx.AccessToken, ctx.marketplaceIds, ctx.userId, ctx.Base_URI, ctx.Country, ctx.Region);
const adsReport = (path, name) => (ctx, tm) => tm.wrapAdsFunction(require(path)[name], ctx.userId, ctx.RefreshToken, ctx.AdsRefreshToken)
    (ctx.AdsAccessToken, ctx.ProfileId, ctx.userId, ctx.Country, ctx.Region, ctx.AdsRefreshToken);

/**
 * The steps that can be re-run on their own, by the name the first fetch logs them under (Services/main/Integration.js).
 * `needs`: which token the step needs. Each runner gets (ctx, tokenManager) and calls the step exactly as the first fetch does.
 */
const STEPS = {
    'V2 Seller Performance Report': { needs: 'sp', run: spReport('../Sp_API/V2_Seller_Performance_Report.js') },
    'V1 Seller Performance Report': { needs: 'sp', run: spReport('../Sp_API/GET_V1_SELLER_PERFORMANCE_REPORT.js') },
    'Restock Inventory': { needs: 'sp', run: spReport('../Sp_API/GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT.js') },
    'FBA Inventory Planning': { needs: 'sp', run: spReport('../Sp_API/GET_FBA_INVENTORY_PLANNING_DATA.js') },
    'Stranded Inventory': { needs: 'sp', run: spReport('../Sp_API/GET_STRANDED_INVENTORY_UI_DATA.js') },
    'Inbound Non-Compliance': { needs: 'sp', run: spReport('../Sp_API/GET_FBA_FULFILLMENT_INBOUND_NONCOMPLIANCE_DATA.js') },
    'Ledger Summary': { needs: 'sp', run: spReport('../Sp_API/GET_LEDGER_SUMMARY_VIEW_DATA.js') },
    'Ledger Detail': { needs: 'sp', run: spReport('../Sp_API/GET_LEDGER_DETAIL_VIEW_DATA.js') },
    'FBA Reimbursements': { needs: 'sp', run: spReport('../Sp_API/GET_FBA_REIMBURSEMENTS_DATA.js') },
    'A+ Content': { needs: 'sp', run: spReport('../Sp_API/GET_APLUS_CONTENT.js') },
    'Suppressed Listings': { needs: 'sp', run: spReport('../Sp_API/GET_MERCHANTS_LISTINGS_FYP_REPORT.js') },
    'Removal Orders': { needs: 'sp', run: spReport('../Sp_API/GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA.js') },
    'MCP SalesOnly Data': { needs: 'sp', run: (ctx) => require('../MCP/MCPSalesOnlyIntegration.js').fetchAndStoreSalesOnlyData(ctx.userId, ctx.RefreshToken, ctx.Region, ctx.Country) },
    'MCP BuyBox Data': { needs: 'sp', run: (ctx) => require('../MCP/MCPBuyBoxIntegration.js').fetchAndStoreBuyBoxData(ctx.userId, ctx.RefreshToken, ctx.Region, ctx.Country) },
    'Finance Sync': {
        needs: 'sp',
        run: (ctx) => require('../Sp_API/FinanceService.js').syncFinanceData({
            userId: ctx.userId, country: ctx.Country, regionModel: ctx.Region, refreshToken: ctx.RefreshToken, accessToken: ctx.AccessToken,
        }),
    },
    'PPC Spends by SKU': { needs: 'ads', run: adsReport('../AmazonAds/GetPPCProductWise.js', 'getPPCSpendsBySKU') },
    'Ads Keywords Performance': { needs: 'ads', run: adsReport('../AmazonAds/GetWastedSpendKeywords.js', 'getKeywordPerformanceReport') },
    'PPC Spends Date Wise': { needs: 'ads', run: adsReport('../AmazonAds/GetDateWiseSpendKeywords.js', 'getPPCSpendsDateWise') },
    'PPC Metrics': {
        needs: 'ads',
        run: (ctx) => require('../AmazonAds/GetPPCMetrics.js').getPPCMetrics(ctx.AdsAccessToken, ctx.ProfileId, ctx.userId, ctx.Country, ctx.Region, ctx.AdsRefreshToken, null, null, true),
    },
};

/** A step's outcome, judged as the first fetch judges it (Integration.processAndLogBatchResults). -> error message or null. */
const failureOf = (value) => {
    const failed = value === false || value === null || (value && typeof value === 'object' && value.success === false);
    return failed ? String(value?.message || value?.error || 'Function returned failure indicator') : null;
};

const jobIdOf = (userId, country, region) => `refused-retry-${userId}-${country}-${region}`;

const defaults = {
    store: RefusedStep,
    queue: () => require('../BackgroundJobs/queue.js').getQueue(),
    prepare: (userId, region, country) => require('../schedule/ScheduledIntegration.js')._prepareForBatchPhase(userId, region, country, {}),
    tokenManager: () => require('../../utils/TokenManager.js'),
    clearCache: (userId, country, region) => require('../../middlewares/redisCache.js').clearAnalyseCache(userId, country, region),
    now: () => Date.now(),
};

/**
 * Queues the one-shot retry job for an account and marketplace, unless one is already waiting. A retry that is RUNNING has
 * already read the steps it re-runs, so steps remembered now (refused again by that retry, or refused elsewhere meanwhile)
 * get a job of their own, run after it.
 */
async function queueRetry(userId, country, region, deps) {
    const queue = deps.queue();
    let jobId = jobIdOf(userId, country, region);
    const existing = await queue.getJob(jobId);
    if (existing) {
        const state = await existing.getState();
        if (['waiting', 'delayed', 'prioritized', 'waiting-children'].includes(state)) return false;
        if (state === 'active') jobId = `${jobId}-${deps.now()}`;
        else await existing.remove().catch(() => undefined);
    }
    await queue.add('process-user-data', {
        userId: String(userId), country, region, phase: PHASE, parentJobId: jobId,
        enqueuedAt: new Date(deps.now()).toISOString(), enqueuedBy: 'refused-steps', phaseData: {},
    }, { jobId, delay: RETRY_DELAY_MS, attempts: 1, priority: Math.max(1, parseInt(process.env.CATCHUP_JOB_PRIORITY || '10', 10) || 10), removeOnComplete: { age: 24 * 3600 }, removeOnFail: { age: 7 * 24 * 3600 } });
    return true;
}

/**
 * Remembers the refused steps among `failed` ([{ name, error }]) and queues their retry.
 * `tries` = how many times each was tried so far (1 in the first fetch). -> the step names remembered.
 */
async function note(userId, country, region, failed, options = {}) {
    const deps = { ...defaults, ...options.deps };
    const tries = options.tries || 1;
    try {
        const refused = (failed || []).filter((f) => f && STEPS[f.name] && isRefusal(f.error));
        if (!userId || !refused.length) return [];
        const set = {};
        for (const f of refused) set[`steps.${f.name}`] = tries;
        await deps.store.updateOne(
            { User: userId, country, region },
            { $set: { ...set, lastError: String(refused[refused.length - 1].error).slice(0, 300) } },
            { upsert: true }
        );
        await queueRetry(userId, country, region, deps);
        logger.info(`[RefusedSteps] Amazon was busy for ${refused.map((f) => f.name).join(', ')} (${userId} ${country}-${region}, try ${tries}): retrying in 30 minutes`);
        return refused.map((f) => f.name);
    } catch (error) {
        logger.warn(`[RefusedSteps] could not remember refused steps of ${userId} ${country}-${region}: ${error.message}`);
        return [];
    }
}

/**
 * The retry job: re-runs every remembered step once, one after the other. A step Amazon refuses again is remembered with
 * one more try (and a new job queued) until MAX_ATTEMPTS; one that fails for another reason, or succeeds, is dropped.
 * -> { retried, succeeded, refusedAgain, gaveUp, failed }
 */
async function run(userId, region, country, options = {}) {
    const deps = { ...defaults, ...options.deps };
    const summary = { retried: [], succeeded: [], refusedAgain: [], gaveUp: [], failed: [] };
    const doc = await deps.store.findOne({ User: userId, country, region }).lean();
    const steps = Object.entries((doc?.steps instanceof Map ? Object.fromEntries(doc.steps) : doc?.steps) || {}).filter(([name]) => STEPS[name]);
    if (!steps.length) return summary;

    // The steps stay remembered until the tokens are ready: a setup that fails counts as one more try, not as losing them.
    let ctx;
    try {
        ctx = { ...(await deps.prepare(userId, region, country)), userId, Region: region, Country: country };
    } catch (error) {
        const keep = steps.filter(([, tries]) => tries < MAX_ATTEMPTS);
        await deps.store.updateOne({ User: userId, country, region }, { $set: { steps: Object.fromEntries(keep.map(([n, t]) => [n, t + 1])) } }).catch(() => undefined);
        if (keep.length) await queueRetry(userId, country, region, deps).catch(() => undefined);
        summary.failed.push(...steps.map(([name]) => ({ name, error: `setup failed: ${error.message}` })));
        logger.warn(`[RefusedSteps] retry setup failed for ${userId} ${country}-${region} (${error.message}): ${keep.length ? 'trying again in 30 minutes' : 'given up'}`);
        return summary;
    }
    await deps.store.updateOne({ User: userId, country, region }, { $unset: Object.fromEntries(steps.map(([name]) => [`steps.${name}`, ''])) });
    const tm = deps.tokenManager();
    const again = [];
    for (const [name, tries] of steps) {
        const step = STEPS[name];
        if ((step.needs === 'sp' && !ctx.AccessToken) || (step.needs === 'ads' && !ctx.AdsAccessToken)) {
            summary.failed.push({ name, error: `no ${step.needs === 'sp' ? 'Seller Central' : 'Ads'} token` });
            continue;
        }
        summary.retried.push(name);
        let error = null;
        try {
            error = failureOf(await step.run(ctx, tm));
        } catch (e) {
            error = e?.message || String(e);
        }
        if (!error) { summary.succeeded.push(name); continue; }
        if (!isRefusal(error)) { summary.failed.push({ name, error }); continue; }
        // tries = 1 for the first fetch, so this run was retry number `tries`
        if (tries >= MAX_ATTEMPTS) { summary.gaveUp.push(name); continue; }
        summary.refusedAgain.push(name);
        again.push({ name, error, tries: tries + 1 });
    }
    // remembered again with their own try count (all equal in practice: they were refused together)
    for (const tries of [...new Set(again.map((a) => a.tries))]) {
        await note(userId, country, region, again.filter((a) => a.tries === tries), { tries, deps: options.deps });
    }
    // The pages cache their answers for up to an hour: show what the retry fetched on the next visit.
    if (summary.succeeded.length) {
        try { await deps.clearCache(userId, country, region); } catch (error) { logger.warn(`[RefusedSteps] could not clear cached pages: ${error.message}`); }
    }
    logger.info(`[RefusedSteps] retry for ${userId} ${country}-${region}: ${summary.succeeded.length} fetched, ${summary.refusedAgain.length} refused again, ${summary.gaveUp.length} given up, ${summary.failed.length} failed`);
    return summary;
}

module.exports = { note, run, isRefusal, STEPS, MAX_ATTEMPTS, RETRY_DELAY_MS, PHASE, RefusedStep, jobIdOf };
