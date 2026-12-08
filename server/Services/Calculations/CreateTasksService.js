/**
 * Create Tasks Service
 * 
 * This service handles creating tasks from error data received from the calculation service.
 * It accepts all error categories: ranking, conversion, inventory, profitability, sponsoredAds, and account.
 * 
 * Each error (including sub-errors) is created as an individual task with detailed error
 * descriptions and solutions matching the Issues by Category page format.
 * 
 * OPTIMIZED: Tasks are now stored in a separate TaskItem collection (one document per task)
 * to avoid the 16MB MongoDB document limit. The Task model only stores metadata (taskRenewalDate).
 */

const { isAsinSearchTerm } = require('./AdsSignals.js');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Task = require('../../models/MCP/TaskModel.js');
const TaskItem = require('../../models/MCP/TaskItemModel.js');
const logger = require('../../utils/Logger.js');
const { getTaskPriorityMeta } = require('./TaskPrioritizationService.js');
const { buildGroupsFromTasks } = require('./TaskOpportunityGroupsService.js');
const { planReconcile } = require('./TaskReconcilePlanner.js');
const { taskReconcileModeFor, MODES: RECONCILE_MODES } = require('../../utils/taskReconcileGate.js');
const { acquireLock } = require('../../utils/mongoLock.js');
const { identityKeyOf, collapseByIdentity } = require('./TaskIdentity.js');

// Chunk size for bulk insert operations
const TASK_INSERT_CHUNK_SIZE = 500;

// Long enough for the largest account's reconcile (one read + one bulkWrite), short
// enough that a crashed holder does not block the next scheduled run.
const RECONCILE_LOCK_TTL_MS = 15 * 60 * 1000;

// Callers outside the scheduled pipeline (page loads, QMate, the issue services)
// reconcile only when the last reconcile is older than this. They stay writers so an
// account whose scheduled cycle never finishes still gets fresh tasks, without every
// page view re-reading and re-writing a 25k-task list.
const RECONCILE_MIN_INTERVAL_HOURS = 6;

// Minimum age of the AI views before a material (non-first) task change regenerates
// them. The first build always regenerates.
const AI_REFRESH_MIN_HOURS_ON_CHANGE = 24;

// Fields reconcile needs from stored tasks. Text and renderData are included because
// they are compared, so a stale baked-in error/solution gets replaced.
/** Fix it work orders mirror this marketplace's tasks into Zoho: sync them after a change. */
const fixItSyncSoon = (userId, country, region) => {
    if (!country || !region) return;
    const FixItZohoSync = require('../Stripe/FixItZohoSync.js');
    FixItZohoSync.syncInBackground(() => FixItZohoSync.syncForMarketplace(userId, country, region), `tasks ${userId} ${country}-${region}`);
};

// Fields the Tasks page list never reads (getUserTasks strips them before sending).
const TASK_LIST_EXCLUDE = '-identityKey -firstSeenAt -lastSeenAt -createdAt -updatedAt -__v -userId -searchText -sortFieldsVersion -sortAmount -groupKey -moneyKind -priorityRank';
const RECONCILE_FIELDS = '_id taskId identityKey asin errorCategory errorType status completedBy productName error solution renderData amount amountIsEstimated capitalAmount firstSeenAt lastSeenAt completedAt resolvedAt createdAt updatedAt';

/**
 * Deterministic task id: the same issue in the same marketplace always gets the
 * same id, so links to a task survive every rebuild. Random ids (generateTaskId)
 * changed weekly at renewal.
 */
// Dry-run logging, throttled per process the same way non-forced reconciles are,
// so page loads don't flood the log with identical plans.
const lastDryRunAt = new Map();
const dryRunDue = (userId, country, region, now = Date.now()) => {
    const key = `${userId}|${country}|${region}`;
    const last = lastDryRunAt.get(key) || 0;
    if (now - last < RECONCILE_MIN_INTERVAL_HOURS * 60 * 60 * 1000) return false;
    lastDryRunAt.set(key, now);
    return true;
};

/**
 * From the task's IDENTITY (TaskIdentity), not its label: a problem whose errorType moves
 * with its state keeps one id. Stored rows keep whatever id they were created with — the
 * planner never rewrites taskId, because TaskActionLog and client actions point at it.
 */
const stableTaskId = (userId, country, region, task) =>
    'task_' + crypto
        .createHash('sha1')
        .update([String(userId), country || '', region || '', task.identityKey || identityKeyOf(task)].join('|'))
        .digest('hex')
        .slice(0, 24);

/**
 * Generate a unique ID for tasks (alternative to uuid)
 * Uses timestamp + random string for uniqueness
 * @returns {string} Unique ID
 */
const generateTaskId = () => {
    const timestamp = Date.now().toString(36);
    const randomStr = Math.random().toString(36).substring(2, 15);
    return `task_${timestamp}_${randomStr}`;
};

// Task status constants
const TaskStatus = {
    PENDING: 'pending',
    COMPLETED: 'completed',
    IN_PROGRESS: 'in_progress'
};

// Keeps a search-term/keyword identifier from becoming unbounded in the dedup key.
const MAX_ENTITY_ID_LENGTH = 100;

/**
 * The entity a sponsored-ads issue is actually ABOUT, used as the task's dedup
 * identity (the `asin` slot, which participates in the
 * userId+asin+errorCategory+errorType unique index).
 *
 * This must match the issue's granularity. It previously read
 * `asin || campaignId || keywordId`, which for keyword-level issues fell through
 * to campaignId — so every wasted keyword in one campaign collided and only the
 * first survived. On one real account that silently discarded 72 of 93 wasted
 * keywords and 7 of 11 auto-campaign terms, taking their recoverable dollars
 * with them and making the Tasks page structurally unable to agree with the
 * dashboard's totals.
 *
 * @param {Object} error - a sponsored-ads error record
 * @returns {string}
 */
const getSponsoredAdsEntityId = (error) => {
    let id;
    switch (error.errorType) {
        case 'wasted_spend_keyword':
        case 'keyword_no_sales':
            // Keyword-level: one task per keyword.
            id = error.keywordId || error.keyword;
            break;
        case 'search_term_zero_sales':
        case 'auto_campaign_migration_needed':
            // Search-term-level: one task per term. The same term across two auto
            // campaigns is deliberately one task, because it's one action.
            id = error.searchTerm;
            break;
        case 'high_acos':
        case 'high_acos_campaign':
        case 'extreme_high_acos':
        case 'marginal_profit':
        case 'no_sales_high_spend':
        case 'low_ctr':
            // Campaign/target-level.
            id = error.campaignId || error.asin;
            break;
        default:
            id = error.asin || error.campaignId || error.keywordId;
    }
    return String(id ?? 'N/A').substring(0, MAX_ENTITY_ID_LENGTH) || 'N/A';
};

/**
 * Renders profitability error/solution text from renderData. Pure function so
 * it can run at read time (see getUserTasks) instead of being baked into the
 * stored task at creation time.
 * @param {string} errorType - 'negative_profit' | 'low_margin' | anything else
 * @param {Object} renderData - { netProfit, sales, profitMargin, message }
 * @returns {{error: string, solution: string}}
 */
const renderProfitabilityTaskText = (errorType, renderData = {}) => {
    const netProfit = typeof renderData.netProfit === 'number' ? renderData.netProfit : 0;
    const sales = typeof renderData.sales === 'number' ? renderData.sales : 0;
    const profitMargin = typeof renderData.profitMargin === 'number' ? renderData.profitMargin : 0;

    if (errorType === 'negative_profit' && typeof renderData.units === 'number' && renderData.units > 0) {
        // tasks-logics.xlsx "Loss-making product" (rows judged after COGS on 10+ units).
        const perUnit = Math.abs(netProfit) / renderData.units;
        return {
            error: `Profitability | Loss-Making Product: This product lost about $${perUnit.toFixed(2)} per unit last month after all costs (${renderData.units} units, net -$${Math.abs(netProfit).toFixed(2)} on $${sales.toFixed(2)} of sales).`,
            solution: 'We will review price, ad spend and fees with you to make it profitable or decide whether to keep it.'
        };
    }
    if (errorType === 'negative_profit') {
        const totalCosts = sales - netProfit;
        return {
            error: `Profitability | Negative Profit: This product is losing money with a net profit of -$${Math.abs(netProfit).toFixed(2)}. Revenue: $${sales.toFixed(2)}, Total Costs: $${totalCosts.toFixed(2)}. Immediate action required to prevent ongoing losses.`,
            solution: `Review and optimize your cost structure immediately: 1) Analyze your pricing strategy - consider increasing price if market allows. 2) Review fulfillment costs - consider FBA vs FBM options. 3) Reduce advertising spend or optimize for better ROAS. 4) Negotiate with suppliers for better COGS. 5) Consider discontinuing this product if profitability cannot be achieved.`
        };
    }
    if (errorType === 'ad_spend_no_sales') {
        const ads = typeof renderData.ads === 'number' ? renderData.ads : Math.abs(netProfit);
        return {
            error: `Profitability | Ad Spend With No Sales: This product spent $${ads.toFixed(2)} on ads in the last 30 days with no sales recorded. Every dollar of that spend is currently lost.`,
            solution: `Stop the spend first, then fix the cause: 1) Pause or cut bids on the campaigns advertising this product. 2) Check the listing is live, in stock and Buy Box-eligible — ads on an unbuyable listing cannot convert. 3) Review price against competitors. 4) Check the search terms the ads matched for relevance. 5) Restart ads only once the listing converts organically.`
        };
    }
    if (errorType === 'low_margin') {
        return {
            error: `Profitability | Low Margin: This product has a profit margin of only ${profitMargin.toFixed(1)}% (Net Profit: $${netProfit.toFixed(2)}). Low margins leave little room for market fluctuations or unexpected costs.`,
            solution: `Improve profit margins through: 1) Strategic price optimization - test higher price points. 2) Cost reduction through supplier negotiations or alternative sourcing. 3) Optimize advertising efficiency - reduce ACOS while maintaining sales. 4) Consider bundling with higher-margin products. 5) Review fulfillment method for cost savings.`
        };
    }
    return {
        error: `Profitability | Issue: ${renderData.message || 'This product has profitability concerns that require attention.'}`,
        solution: 'Review your pricing strategy, costs, and advertising spend to improve profitability. Analyze all cost components including FBA fees, referral fees, and advertising costs.'
    };
};

/**
 * Renders sponsored-ads error/solution text from renderData. Pure function,
 * same wording as before, just parameterized for read-time rendering.
 * @param {string} errorType - normalized errorType (see generateSponsoredAdsTasks)
 * @param {Object} renderData - { acos, spend, sales, clicks, impressions, keyword, searchTerm, campaignName }
 * @returns {{error: string, solution: string}}
 */
const renderSponsoredAdsTaskText = (errorType, renderData = {}) => {
    const acos = typeof renderData.acos === 'number' ? renderData.acos.toFixed(1) : '0.0';
    const spend = typeof renderData.spend === 'number' ? renderData.spend.toFixed(2) : '0.00';
    const sales = typeof renderData.sales === 'number' ? renderData.sales.toFixed(2) : '0.00';
    const clicks = renderData.clicks || 0;
    const campaignName = renderData.campaignName;
    const keyword = renderData.keyword;
    const searchTerm = renderData.searchTerm;

    switch (errorType) {
        case 'high_acos':
        case 'high_acos_campaign': {
            const campaignContext = campaignName ? `Campaign "${campaignName}"` : 'This target';
            return {
                error: `PPC | High ACOS: ${campaignContext} has an ACOS of ${acos}% (Spend: $${spend}, Sales: $${sales}). Your advertising cost is eating into your profit margins significantly.`,
                solution: `Reduce ACOS by: 1) Lowering bids on underperforming keywords. 2) Adding negative keywords to filter irrelevant traffic. 3) Improving product listing conversion rate. 4) Focusing budget on proven, profitable keywords. 5) Consider pausing this campaign if ACOS remains high after optimization.`
            };
        }
        case 'wasted_spend_keyword': {
            const keywordName = keyword || 'Unknown';
            return {
                error: `PPC | Wasted Spend Keyword: The keyword "${keywordName}" has spent $${spend} with ${clicks} clicks but no sales (Sales: $${sales}). This suggests either poor keyword-product match or listing conversion issues.`,
                solution: `Optimize or remove: 1) Add as negative keyword if not relevant to your product. 2) If relevant, lower bid and continue monitoring. 3) Review search term report to understand what queries are triggering this keyword. 4) Improve product listing if the keyword is relevant but not converting.`
            };
        }
        case 'search_term_zero_sales': {
            const searchTermName = searchTerm || 'Unknown';
            // Product-page matches report the ASIN as the "search term". A negative
            // keyword cannot block it; it needs a negative product target.
            if (isAsinSearchTerm(searchTermName)) {
                return {
                    error: `PPC | Product Target with Zero Sales: Ads shown on the product page of ${searchTermName} have generated ${clicks} clicks and spent $${spend} but no sales.`,
                    solution: `Stop showing on ${searchTermName}: 1) Add ${searchTermName} as a negative product target in this campaign or ad group. 2) If the product is a close competitor you do want to win against, review your price, reviews and main image against it before re-targeting it.`
                };
            }
            return {
                error: `PPC | Search Term with Zero Sales: The search term "${searchTermName}" has generated ${clicks} clicks and spent $${spend} but no sales. Consider adding this as a negative keyword.`,
                solution: `Address zero-sale search term: 1) Add "${searchTermName}" as a negative keyword to prevent future wasted spend. 2) Review if the search term is relevant to your product - if not, definitely add as negative. 3) If relevant, check your product listing for conversion issues. 4) Analyze competitor listings for this search term.`
            };
        }
        case 'auto_campaign_migration_needed': {
            const autoSearchTerm = searchTerm || 'Unknown';
            if (isAsinSearchTerm(autoSearchTerm)) {
                return {
                    error: `PPC | Auto Campaign Migration: Ads shown on the product page of ${autoSearchTerm} in auto campaign "${campaignName || 'Unknown'}" have generated $${sales} in sales. Consider targeting this product directly in a manual campaign.`,
                    solution: `Target the product directly: 1) Create or use a manual product-targeting campaign. 2) Add ${autoSearchTerm} as a product (ASIN) target. 3) Set a bid based on current performance. 4) Monitor it, and add it as a negative product target in the auto campaign once the manual target performs.`
                };
            }
            return {
                error: `PPC | Auto Campaign Migration: The search term "${autoSearchTerm}" in auto campaign "${campaignName || 'Unknown'}" has generated $${sales} in sales. Consider migrating this to a manual campaign for better control.`,
                solution: `Migrate to manual campaign: 1) Create a new manual campaign or add to existing manual campaign. 2) Add "${autoSearchTerm}" as an exact match keyword. 3) Set an appropriate bid based on current performance. 4) Monitor performance in the manual campaign. 5) Consider pausing the auto campaign if manual campaign performs better.`
            };
        }
        default:
            return {
                error: `PPC | Optimization Needed: This advertising target requires optimization (ACOS: ${acos}%, Spend: $${spend}, Sales: $${sales}).`,
                solution: 'Review this campaign target and optimize based on performance data. Consider adjusting bids, adding negative keywords, or improving product listing conversion rate.'
            };
    }
};

/**
 * Renders Buy-Box error/solution text from renderData. Pure function, same
 * wording as before, just parameterized for read-time rendering.
 * @param {Object} renderData - { buyBoxPercentage, pageViews, sessions, message, solution }
 * @returns {{error: string, solution: string}}
 */
const renderBuyBoxTaskText = (renderData = {}) => {
    const buyBoxPercentage = renderData.buyBoxPercentage;
    const pageViews = renderData.pageViews || 0;
    const sessions = renderData.sessions || 0;

    // Upstream flags a session-weighted share under 80% (classifyBuyBoxLoss);
    // 80%+ or a missing share falls through to the generic message below.
    // tasks-logics.xlsx: held the Buy Box on under 80% of visits over 7 days.
    if (typeof buyBoxPercentage === 'number' && buyBoxPercentage > 0 && buyBoxPercentage < 80) {
        return {
            error: `Buy Box | Losing Visits: This product held the Buy Box on only ${buyBoxPercentage}% of visits in the last 7 days, so many shoppers bought from another seller or saw no Add to Cart button.`,
            solution: 'Check whether another seller is winning the offer, whether your price is above the featured offer price, and whether stock or account health is affecting your eligibility.'
        };
    }
    if (buyBoxPercentage === 0) {
        return {
            error: `Buy Box | No Ownership: This product has 0% Buy Box ownership. With ${pageViews} page views and ${sessions} sessions, you're losing potential sales to competitors who own the Buy Box.`,
            solution: 'Review your pricing strategy and ensure it\'s competitive. Check for pricing errors, verify your seller metrics (shipping time, order defect rate), and consider using repricing tools. Ensure your product is Prime eligible if possible.'
        };
    }
    return {
        error: renderData.message || 'Buy Box | Issue: You are not winning the Buy Box for this product.',
        solution: renderData.solution || 'Optimize pricing, improve seller metrics, and ensure fast shipping to win the Buy Box more frequently.'
    };
};

/**
 * CreateTaskService class handles task creation and management
 */
class CreateTaskService {
    /**
     * Every task the detected issues produce, without ids or writes. Shared by
     * createTasksFromErrors and previews (analyseData with persistTasks: false).
     * @param {Object} data - the same error arrays createTasksFromErrors takes
     * @returns {Array} task records
     */
    generateAllTasks(data) {
        const productNameMap = new Map();
        if (Array.isArray(data.TotalProducts)) {
            data.TotalProducts.forEach(product => {
                if (product.asin) {
                    const name = product.itemName || product.title || product.productName || product.name || null;
                    if (name) {
                        productNameMap.set(product.asin, name);
                    }
                }
            });
        }
        
        const tasks = [];
        
        if (data.rankingProductWiseErrors) {
            tasks.push(...this.generateRankingTasks(data.rankingProductWiseErrors));
        }
        
        if (data.conversionProductWiseErrors) {
            tasks.push(...this.generateConversionTasks(data.conversionProductWiseErrors));
        }
        
        if (data.inventoryProductWiseErrors) {
            tasks.push(...this.generateInventoryTasks(data.inventoryProductWiseErrors));
        }
        
        if (data.profitabilityErrorDetails) {
            tasks.push(...this.generateProfitabilityTasks(data.profitabilityErrorDetails, productNameMap));
        }
        
        if (data.sponsoredAdsErrorDetails) {
            tasks.push(...this.generateSponsoredAdsTasks(data.sponsoredAdsErrorDetails, productNameMap));
        }
        
        if (data.AccountErrors) {
            tasks.push(...this.generateAccountTasks(data.AccountErrors));
        }

        // tasks-logics.xlsx detectors (kpi/): already task-shaped, with their own text.
        if (Array.isArray(data.kpiTasks)) {
            tasks.push(...data.kpiTasks.map(task => ({ status: TaskStatus.PENDING, ...task })));
        }
        // The account-level "new negative feedback" task and the per-order feedback tasks describe
        // the same thing. Where the per-order check ran (its source is covered, even with no
        // feedback found), only it is raised.
        if (data.coverage && data.coverage['kpi.sellerFeedback'] === true) {
            for (let i = tasks.length - 1; i >= 0; i--) {
                if (tasks[i].errorCategory === 'account' && tasks[i].errorType === 'negativeFeedbacks') tasks.splice(i, 1);
            }
        }
        // One task per problem (TaskIdentity). Where two states of one problem were both
        // raised, the worse wins: an empty shelf's out-of-stock task (with its lost sales)
        // stands in for the product's restock task, which Amazon's alert also raises for
        // out-of-stock SKUs; and of one search term in several ad groups, the costliest.
        return collapseByIdentity(tasks);
    }

    /**
     * Main method to create tasks from all error categories
     * 
     * OPTIMIZED: Tasks are now stored in the TaskItem collection (one document per task)
     * instead of embedding in the Task document. This avoids the 16MB BSON limit.
     * 
     * @param {Object} data - Object containing userId and error arrays
     * @returns {Object} Result containing task counts and metadata
     */
    async createTasksFromErrors(data) {
        try {
            // country/region scope everything below. Without them a seller's
            // marketplaces shared one task pool, so each marketplace's view was
            // built from the others' products.
            const { userId, country = null, region = null } = data;
            const scope = country && region ? ` [${country}-${region}]` : '';

            const tasks = this.generateAllTasks(data);
            for (const task of tasks) {
                task.taskId = stableTaskId(userId, country, region, task);
            }

            // Reconcile needs a marketplace: user-wide it would resolve one
            // marketplace's tasks because another marketplace didn't detect them.
            const mode = country && region ? taskReconcileModeFor(userId) : RECONCILE_MODES.OFF;
            if (mode === RECONCILE_MODES.ON) {
                return await this.reconcileTasks({
                    userId, country, region, tasks, coverage: data.coverage, force: data.forceReconcile === true
                });
            }
            if (mode === RECONCILE_MODES.DRY_RUN && (data.forceReconcile === true || dryRunDue(userId, country, region))) {
                await this.logReconcilePlan({ userId, country, region, tasks, coverage: data.coverage });
            }
            
            // Check if user metadata document exists
            const metaFilter = { userId };
            if (country) metaFilter.country = country;
            if (region) metaFilter.region = region;
            let userTaskDocument = await Task.findOne(metaFilter);

            // Whether this run replaced the whole task set, as opposed to only
            // inserting newly-appeared tasks. Callers use it to decide when the
            // derived AI views need regenerating: within the renewal period an
            // existing task's amount/type is never rewritten (the unique index
            // rejects it), so nothing they summarise has changed.
            let tasksRebuilt = false;

            if (userTaskDocument) {
                const currentDate = new Date();
                const renewalDate = new Date(userTaskDocument.taskRenewalDate);
                
                if (currentDate >= renewalDate) {
                    logger.info(`Renewal period reached for user ${userId}. Clearing all tasks and creating fresh set.`);
                    
                    // Delete ALL tasks from TaskItem collection (not just completed)
                    // Scoped: an unscoped delete here wiped the seller's OTHER
                    // marketplaces every time one of them renewed.
                    const deleteResult = await TaskItem.deleteByUserId(userId, country, region);
                    logger.info(`Deleted ${deleteResult.deletedCount} tasks for user ${userId}${scope}`);

                    // Insert new tasks in chunks (duplicates handled by unique index)
                    const insertResult = await TaskItem.bulkInsertTasks(userId, tasks, TASK_INSERT_CHUNK_SIZE, country, region);
                    
                    // Update renewal date
                    const newRenewalDate = new Date();
                    newRenewalDate.setDate(newRenewalDate.getDate() + 7);
                    userTaskDocument.taskRenewalDate = newRenewalDate;
                    userTaskDocument.tasks = []; // Clear legacy embedded tasks
                    await userTaskDocument.save();
                    
                    tasksRebuilt = true;
                    fixItSyncSoon(userId, country, region);
                    logger.info(`Renewed tasks for user ${userId}. Inserted ${insertResult.insertedCount} fresh tasks.`);
                } else {
                    logger.info(`Within renewal period for user ${userId}${scope}. Adding new unique tasks.`);

                    // Insert new tasks in chunks (duplicates handled by unique index)
                    const insertResult = await TaskItem.bulkInsertTasks(userId, tasks, TASK_INSERT_CHUNK_SIZE, country, region);
                    
                    // Clear legacy embedded tasks if present
                    if (userTaskDocument.tasks && userTaskDocument.tasks.length > 0) {
                        userTaskDocument.tasks = [];
                        await userTaskDocument.save();
                    }
                    
                    logger.info(`Added ${insertResult.insertedCount} new unique tasks for user ${userId}`);
                    if (insertResult.insertedCount > 0) fixItSyncSoon(userId, country, region);
                }
            } else {
                // Create new metadata document
                const renewalDate = new Date();
                renewalDate.setDate(renewalDate.getDate() + 7);
                
                userTaskDocument = new Task({
                    userId,
                    country,
                    region,
                    tasks: [], // No longer store tasks here
                    taskRenewalDate: renewalDate
                });
                await userTaskDocument.save();

                // Insert tasks into TaskItem collection
                const insertResult = await TaskItem.bulkInsertTasks(userId, tasks, TASK_INSERT_CHUNK_SIZE, country, region);
                // A brand-new account's first task set is a full build, not an increment.
                tasksRebuilt = true;
                logger.info(`Created new task metadata for user ${userId}, inserted ${insertResult.insertedCount} tasks`);
            }

            // Return task counts for compatibility (this marketplace only)
            const taskCounts = await TaskItem.countByStatus(userId, country, region);

            return {
                userId,
                tasksRebuilt,
                aiRefreshMinIntervalHours: 0,
                taskRenewalDate: userTaskDocument.taskRenewalDate,
                taskCount: taskCounts.total,
                pendingCount: taskCounts.pending,
                completedCount: taskCounts.completed,
                inProgressCount: taskCounts.in_progress
            };
        } catch (error) {
            logger.error('Error creating tasks:', error);
            throw new Error('Failed to create tasks from error data');
        }
    }
    
    /**
     * Bring one marketplace's stored tasks in line with what was just detected.
     * See TaskReconcilePlanner for the rules. Runs under a per-marketplace lock;
     * a run that loses the lock skips, and the next run reconciles.
     *
     * @param {Object} params
     * @param {string} params.userId
     * @param {string} params.country
     * @param {string} params.region
     * @param {Array} params.tasks - generated tasks, with stable taskIds
     * @param {Object} [params.coverage] - { [source]: boolean }; absent = nothing resolves
     * @param {Date} [params.now]
     */
    async reconcileTasks({ userId, country, region, tasks, coverage = {}, force = false, now = new Date() }) {
        const scope = ` [${country}-${region}]`;

        if (!force) {
            const recent = await Task.findOne({ userId, country, region }).select('lastReconciledAt').lean();
            const ageMs = recent?.lastReconciledAt ? now - new Date(recent.lastReconciledAt) : Infinity;
            if (ageMs < RECONCILE_MIN_INTERVAL_HOURS * 60 * 60 * 1000) {
                return this.skippedReconcileResult(userId, country, region, 'recently reconciled');
            }
        }

        const release = await acquireLock(`tasks:${userId}:${country}:${region}`, RECONCILE_LOCK_TTL_MS, 'task-reconcile');
        if (!release) {
            logger.info(`Task reconcile skipped for user ${userId}${scope}: another run holds the lock`);
            return this.skippedReconcileResult(userId, country, region, 'locked');
        }

        try {
            let meta = await Task.findOne({ userId, country, region });
            const firstBuild = !meta;

            const existing = await TaskItem.find(TaskItem.scopeFilter(userId, country, region))
                .select(RECONCILE_FIELDS)
                .lean();

            const { ops, summary, railTrips } = planReconcile({
                existing,
                desired: tasks,
                coverage: coverage || {},
                priorRailTrips: meta?.resolveRailTrips || {},
                scope: {
                    userId: typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId,
                    country,
                    region
                },
                now
            });

            const write = await TaskItem.reconcileWrite(ops);
            // A Fix it buyer's tasks are mirrored as Zoho subtasks: pass the changes on.
            if (summary.changed) fixItSyncSoon(userId, country, region);

            if (!meta) {
                const renewalDate = new Date(now);
                renewalDate.setDate(renewalDate.getDate() + 7);
                meta = new Task({ userId, country, region, tasks: [], taskRenewalDate: renewalDate });
            }
            meta.lastReconciledAt = now;
            meta.resolveRailTrips = railTrips;
            if (meta.tasks && meta.tasks.length > 0) meta.tasks = [];
            await meta.save();

            const logPayload = { userId, country, region, firstBuild, ...summary, write };
            if (summary.uncoveredSources.length > 0 || Object.keys(summary.railHeld).length > 0) {
                logger.warn('[TaskReconcile] Some resolutions were held back', logPayload);
            } else {
                logger.info('[TaskReconcile] Reconciled tasks', logPayload);
            }

            const counts = await TaskItem.countByStatus(userId, country, region);
            return {
                userId,
                // Callers key the AI-view refresh off this; reconcile reports only
                // material change so a one-keyword drift doesn't buy an LLM call.
                tasksRebuilt: firstBuild || summary.material,
                aiRefreshMinIntervalHours: firstBuild ? 0 : AI_REFRESH_MIN_HOURS_ON_CHANGE,
                reconcile: summary,
                taskRenewalDate: meta.taskRenewalDate,
                taskCount: counts.total,
                pendingCount: counts.pending,
                completedCount: counts.completed,
                inProgressCount: counts.in_progress,
                resolvedCount: counts.resolved
            };
        } finally {
            await release();
        }
    }

    async skippedReconcileResult(userId, country, region, reason) {
        const counts = await TaskItem.countByStatus(userId, country, region);
        return {
            userId,
            skipped: reason,
            tasksRebuilt: false,
            taskCount: counts.total,
            pendingCount: counts.pending,
            completedCount: counts.completed,
            inProgressCount: counts.in_progress,
            resolvedCount: counts.resolved
        };
    }

    /**
     * Dry-run mode: compute and log what reconcile WOULD do, write nothing.
     * Never throws; a dry run must not affect the legacy path it rides along with.
     */
    async logReconcilePlan({ userId, country, region, tasks, coverage = {}, now = new Date() }) {
        try {
            const meta = await Task.findOne({ userId, country, region }).lean();
            const existing = await TaskItem.find(TaskItem.scopeFilter(userId, country, region))
                .select(RECONCILE_FIELDS)
                .lean();
            const { ops, summary } = planReconcile({
                existing,
                desired: tasks,
                coverage: coverage || {},
                priorRailTrips: meta?.resolveRailTrips || {},
                scope: { userId, country, region },
                now
            });

            // A few concrete resolutions, so a reader can check them against the
            // seller's account rather than trusting the counts.
            const byId = new Map(existing.map(t => [String(t._id), t]));
            const sampleResolved = ops
                .filter(op => op.updateOne?.update?.$set?.status === 'resolved')
                .slice(0, 5)
                .map(op => {
                    const t = byId.get(String(op.updateOne.filter._id));
                    return t ? `${t.errorCategory}:${t.errorType}:${t.asin}` : null;
                })
                .filter(Boolean);

            logger.info('[TaskReconcile] DRY RUN plan (nothing written)', {
                userId, country, region, ops: ops.length, ...summary, sampleResolved
            });
        } catch (error) {
            logger.warn('[TaskReconcile] DRY RUN failed', { userId, country, region, error: error.message });
        }
    }

    /**
     * Generate tasks from ranking errors
     * Each sub-error (Title | Restricted Words, Bullet Points | Special Characters, etc.) 
     * is created as a separate task with the actual error message and solution from the source data.
     * @param {Array} rankingErrors - Array of ranking errors
     * @returns {Array} Array of task items
     */
    generateRankingTasks(rankingErrors) {
        const tasks = [];
        
        // Section labels for display
        const sectionLabels = {
            TitleResult: 'Title',
            BulletPoints: 'Bullet Points',
            Description: 'Description',
            charLim: 'Backend Keywords'
        };
        
        // Issue labels, error-type slugs, and fallback solutions per check.
        // wordRepetition and capitalization only appear on Title (Amazon's title
        // requirements); the first three are shared by every section.
        const issueChecks = [
            {
                key: 'RestictedWords',
                label: 'Restricted Words',
                errorType: 'restricted_words',
                fallbackMessage: 'Restricted words detected in listing content.',
                fallbackSolution: 'Review your listing and remove any restricted or banned words according to Amazon\'s guidelines.'
            },
            {
                key: 'checkSpecialCharacters',
                label: 'Special Characters',
                errorType: 'special_characters',
                fallbackMessage: 'Special characters detected in listing content.',
                fallbackSolution: 'Remove special characters from your listing content to improve search visibility.'
            },
            {
                key: 'charLim',
                label: 'Character Limit',
                errorType: 'char_limit',
                fallbackMessage: 'Character limit issue detected.',
                fallbackSolution: 'Optimize your content length to meet Amazon\'s character requirements.'
            },
            {
                key: 'wordRepetition',
                label: 'Word Repetition',
                errorType: 'word_repetition',
                fallbackMessage: 'The same word is repeated more than twice.',
                fallbackSolution: 'Rewrite so that no word appears more than twice. Prepositions, articles, and conjunctions are exempt; brand names are not.'
            },
            {
                key: 'capitalization',
                label: 'Capitalization',
                errorType: 'capitalization',
                fallbackMessage: 'Capitalization does not follow Amazon\'s requirements.',
                fallbackSolution: 'Capitalize the first letter of each word, except prepositions, conjunctions, and articles. Do not use all caps or all lowercase.'
            }
        ];

        rankingErrors.forEach(error => {
            if (!error.data || error.data.TotalErrors === 0) return;
            
            const productName = error.data.Title?.substring(0, 100) || 'Unknown Product';
            const asin = error.asin;
            
            // Process TitleResult, BulletPoints, Description sections
            const sections = ['TitleResult', 'BulletPoints', 'Description'];
            
            sections.forEach(sectionKey => {
                const section = error.data[sectionKey];
                if (!section) return;
                
                issueChecks.forEach(({ key, label, errorType, fallbackMessage, fallbackSolution }) => {
                    const check = section[key];
                    if (check?.status !== 'Error') return;

                    // A short title is the low-priority side of the length check.
                    const type = key === 'charLim' && check.kind === 'short' ? 'too_short' : errorType;
                    tasks.push({
                        taskId: generateTaskId(),
                        productName,
                        asin,
                        errorCategory: 'ranking',
                        errorType: `${sectionKey.toLowerCase()}_${type}`,
                        error: `${sectionLabels[sectionKey]} | ${label}: ${check.Message || fallbackMessage}`,
                        solution: check.HowTOSolve || fallbackSolution,
                        status: TaskStatus.PENDING
                    });
                });
            });
            
            // Process Backend Keywords (charLim at root level)
            if (error.data.charLim?.status === 'Error') {
                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'ranking',
                    // Using too few bytes is low priority; going over the limit is not.
                    errorType: error.data.charLim.kind === 'underused' ? 'backend_keywords_underused' : 'backend_keywords_char_limit',
                    error: `${sectionLabels.charLim}: ${error.data.charLim.Message || 'Backend keywords exceed Amazon\'s byte limit.'}`,
                    solution: error.data.charLim.HowTOSolve || 'Reduce your backend search terms to stay within Amazon\'s 249-byte limit.',
                    status: TaskStatus.PENDING
                });
            }
            
            // Duplicate words in the backend search terms (dublicateWords sits at
            // the root, beside the backend charLim; title repetition is the
            // TitleResult wordRepetition check above). This compared the check
            // object to the string 'Error', so it never fired, and its label said
            // "Title". The errorType is new because no 'duplicate_words' task was
            // ever created under the old one.
            // Backend words the title already has (tasks-logics.xlsx).
            if (error.data.titleOverlap?.status === 'Error') {
                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'ranking',
                    errorType: 'backend_keywords_title_overlap',
                    error: `${sectionLabels.charLim} | Words Already in Title: ${error.data.titleOverlap.Message}`,
                    solution: error.data.titleOverlap.HowTOSolve,
                    status: TaskStatus.PENDING
                });
            }

            if (error.data.dublicateWords?.status === 'Error') {
                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'ranking',
                    errorType: 'backend_keywords_duplicate_words',
                    error: `${sectionLabels.charLim} | Duplicate Words: ${error.data.dublicateWords.Message || 'Your backend keywords repeat words, wasting part of the 250-byte limit.'}`,
                    solution: error.data.dublicateWords.HowTOSolve || 'Remove repeated words from your backend search terms; Amazon indexes each word once, so repeats only use up bytes.',
                    status: TaskStatus.PENDING
                });
            }
        });
        
        return tasks;
    }
    
    /**
     * Generate tasks from conversion errors
     * Each error type (Images, Videos, Reviews, Rating, Buy Box, A+ Content) uses the actual
     * Message and HowToSolve from the source error data.
     * @param {Array} conversionErrors - Array of conversion errors
     * @returns {Array} Array of task items
     */
    generateConversionTasks(conversionErrors) {
        const tasks = [];

        // The text-carrying checks, in the order their tasks are emitted. Each uses
        // the source's own Message/HowToSolve, falling back to the copy here.
        // Upstream only populates a key for products whose status is 'Error', so
        // presence alone is the condition.
        const textChecks = [
            {
                key: 'aplusErrorData',
                errorType: 'missing_aplus_content',
                label: 'A+ Content | Missing',
                fallbackMessage: 'Your product listing lacks A+ Content. Not utilizing A+ Content leads to missed opportunities for enhanced visual storytelling and detailed product explanations.',
                fallbackSolution: 'Create A+ Content for your product listing to provide a richer buying experience. Include detailed descriptions, high-quality images, comparison charts, and more to effectively showcase your product. Consider hiring agencies like eStore Factory for professional A+ page creation.'
            },
            {
                // Was counted on the Issues pages (RecommendationService,
                // IssuesPaginationService) but generated no task, so the seller saw the
                // issue in one place and had nothing to act on in another.
                key: 'brandStoryErrorData',
                errorType: 'missing_brand_story',
                label: 'Brand Story | Missing',
                fallbackMessage: 'Your product listing has no Brand Story module. Without it you lose a prime placement for brand narrative and cross-selling your other products.',
                fallbackSolution: 'Add a Brand Story module to your A+ Content. Use it to tell your brand\'s story, build trust, and cross-sell your catalogue — it appears above the A+ description on every enrolled listing and is available to Brand Registered sellers at no cost.'
            },
            {
                key: 'imageResultErrorData',
                errorType: 'insufficient_images',
                label: 'Images | Insufficient',
                fallbackMessage: 'Your product listing has fewer than the recommended 5 images, limiting buyers\' ability to fully evaluate the product.',
                fallbackSolution: 'Increase the number of images to at least 5, covering all angles and important features of your product. Include high-quality images that showcase the product in use, important details, variations, and packaging.'
            },
            {
                key: 'videoResultErrorData',
                errorType: 'missing_video',
                label: 'Video | Missing',
                fallbackMessage: 'Your product listing does not include a video, missing an opportunity to demonstrate product features and benefits.',
                fallbackSolution: 'Add a professional product demonstration video to your listing. Videos help customers understand your product better and can significantly improve conversion rates.'
            },
            {
                key: 'productStarRatingResultErrorData',
                errorType: 'low_star_rating',
                label: 'Rating | Low',
                fallbackMessage: 'Your product\'s star rating is below the optimal threshold, which can deter potential buyers.',
                fallbackSolution: 'Focus on improving product quality and addressing common customer complaints. Respond promptly to negative reviews and consider product improvements based on feedback.'
            }
        ];

        conversionErrors.forEach(error => {
            const productName = error.Title?.substring(0, 100) || 'Unknown Product';
            const asin = error.asin;

            textChecks.forEach(({ key, errorType, label, fallbackMessage, fallbackSolution }) => {
                const errorData = error[key];
                if (!errorData) return;
                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'conversion',
                    errorType,
                    error: `${label}: ${errorData.Message || fallbackMessage}`,
                    solution: errorData.HowToSolve || errorData.HowTOSolve || fallbackSolution,
                    // Read by TaskPriorityLevels (A+ is P3 only for top sellers).
                    ...(typeof errorData.topSeller === 'boolean' ? { renderData: { topSeller: errorData.topSeller } } : {}),
                    status: TaskStatus.PENDING
                });
            });

            // Buy Box error - store the raw numbers, render text on read (see renderBuyBoxTaskText)
            if (error.productsWithOutBuyboxErrorData) {
                const errorData = error.productsWithOutBuyboxErrorData;

                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'conversion',
                    errorType: 'no_buybox',
                    renderData: {
                        buyBoxPercentage: errorData.buyBoxPercentage,
                        pageViews: errorData.pageViews,
                        sessions: errorData.sessions,
                        message: errorData.Message,
                        solution: errorData.HowToSolve || errorData.HowTOSolve
                    },
                    amount: errorData.amount || 0,
                    amountIsEstimated: !!errorData.amountIsEstimated,
                    status: TaskStatus.PENDING
                });
            }
        });
        
        return tasks;
    }
    
    /**
     * Generate tasks from inventory errors
     * Each sub-error type (Long-Term Storage, Unfulfillable, Stranded, Inbound Non-Compliance, 
     * Replenishment) is created as a separate task with actual Message and HowToSolve from source data.
     * @param {Array} inventoryErrors - Array of inventory errors
     * @returns {Array} Array of task items
     */
    generateInventoryTasks(inventoryErrors) {
        const tasks = [];
        
        inventoryErrors.forEach(error => {
            const productName = error.Title?.substring(0, 100) || 'Unknown Product';
            const asin = error.asin;
            
            // Process inventory planning errors (contains sub-errors)
            if (error.inventoryPlanningErrorData) {
                const planningData = error.inventoryPlanningErrorData;
                
                // Long-Term Storage Fees error
                if (planningData.longTermStorageFees?.status === 'Error') {
                    const ltsf = planningData.longTermStorageFees;
                    tasks.push({
                        taskId: generateTaskId(),
                        productName,
                        asin,
                        errorCategory: 'inventory',
                        errorType: 'long_term_storage_fees',
                        error: `Inventory Planning | Long-Term Storage Fees: ${ltsf.Message || 'Your inventory has been stored in FBA for a long period, making it eligible for Long-Term Storage Fees (LTSF).'}`,
                        solution: ltsf.HowToSolve || ltsf.HowTOSolve || 'Review your inventory levels and sales velocity to identify slow-moving stock. Consider running promotions or lowering prices to increase sales. Alternatively, remove excess inventory from FBA to avoid additional fees.',
                        amount: ltsf.amount || 0,
                        status: TaskStatus.PENDING
                    });
                }

                // Unfulfillable inventory error
                if (planningData.unfulfillable?.status === 'Error') {
                    const unfulfillable = planningData.unfulfillable;
                    tasks.push({
                        taskId: generateTaskId(),
                        productName,
                        asin,
                        errorCategory: 'inventory',
                        errorType: 'unfulfillable_inventory',
                        error: `Inventory Planning | Unfulfillable Inventory: ${unfulfillable.Message || 'You have unfulfillable inventory in FBA which cannot be sold in its current condition.'}`,
                        solution: unfulfillable.HowToSolve || unfulfillable.HowTOSolve || 'Review the details of your unfulfillable inventory in Seller Central. Decide whether to have items returned for assessment, refurbishing, or disposal. Implement strategies to reduce future occurrences.',
                        // Capital, not profit — see TaskItemModel.capitalAmount.
                        capitalAmount: unfulfillable.capitalAmount || 0,
                        status: TaskStatus.PENDING
                    });
                }
            }

            // Stranded inventory error
            if (error.strandedInventoryErrorData) {
                const strandedData = error.strandedInventoryErrorData;
                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'inventory',
                    errorType: 'stranded_inventory',
                    error: `Stranded Inventory | Product Not Listed: ${strandedData.Message || 'Some of your inventory is stranded, meaning it is in Amazon\'s fulfillment centers but not actively listed for sale.'}`,
                    solution: strandedData.HowToSolve || strandedData.HowTOSolve || 'Check the Stranded Inventory Report in Seller Central > Inventory > Manage Inventory to identify affected SKUs. Resolve listing errors, pricing rules, or account suspensions causing the issue.',
                    capitalAmount: strandedData.capitalAmount || 0,
                    amountIsEstimated: !!strandedData.amountIsEstimated,
                    status: TaskStatus.PENDING
                });
            }
            
            // Inbound non-compliance error
            if (error.inboundNonComplianceErrorData) {
                const complianceData = error.inboundNonComplianceErrorData;
                tasks.push({
                    taskId: generateTaskId(),
                    productName,
                    asin,
                    errorCategory: 'inventory',
                    errorType: 'inbound_non_compliance',
                    error: `Inbound Non-Compliance | Shipment Issue: ${complianceData.Message || 'There is an issue with a product in your incoming shipment that may cause delays.'}`,
                    solution: complianceData.HowToSolve || complianceData.HowTOSolve || 'Check the Shipment Status in Seller Central > Inventory > Manage FBA Shipments. Resolve issues with labeling, quantity discrepancies, or carrier delays. Contact Amazon Seller Support if needed.',
                    status: TaskStatus.PENDING
                });
            }
            
            // Replenishment/restock: ONE task per product, listing every SKU that needs
            // restocking. Per-SKU tasks could never be the same task as the product's
            // out-of-stock task (TaskIdentity "stock"), so running out used to close the
            // seller's restock task and open a new one; and SKUs sharing their first 20
            // characters (the old errorType suffix) silently collapsed into one.
            if (error.replenishmentErrorData) {
                const rows = (Array.isArray(error.replenishmentErrorData) ? error.replenishmentErrorData : [error.replenishmentErrorData])
                    .filter((rep) => rep && rep.status === 'Error');
                if (rows.length > 0) {
                    const skus = rows.map((rep) => ({
                        sku: rep.sku || '',
                        available: Number(rep.available) || 0,
                        recommended: Number(rep.recommendedReplenishmentQty || rep.data) || 0,
                        message: rep.Message || null,
                    }));
                    const line = (r) => `${r.available} units available, Amazon recommends replenishing ${r.recommended} units`;
                    const error_ = rows.length === 1
                        ? `Replenishment | Low Inventory${skus[0].sku ? ` (SKU: ${skus[0].sku})` : ''}: ${rows[0].Message || `Product requires restocking. ${line(skus[0])}.`}`
                        : `Replenishment | Low Inventory: ${rows.length} SKUs of this product need restocking — ${skus.map((r) => `${r.sku || 'unknown SKU'}: ${line(r)}`).join('; ')}.`;
                    tasks.push({
                        taskId: generateTaskId(),
                        productName,
                        asin,
                        errorCategory: 'inventory',
                        errorType: 'replenishment_needed',
                        error: error_,
                        solution: rows[0].HowToSolve || rows[0].HowTOSolve || 'Create an FBA shipment immediately with the recommended quantity. Analyze your sales data to forecast demand more accurately. Consider setting up automatic restocking alerts in Seller Central.',
                        renderData: { skus },
                        status: TaskStatus.PENDING
                    });
                }
            }
        });
        
        return tasks;
    }
    
    /**
     * Generate tasks from profitability errors
     * Provides detailed, actionable error messages and solutions.
     * @param {Array} profitabilityErrors - Array of profitability errors
     * @param {Map} productNameMap - Map of ASIN to product name for lookup
     * @returns {Array} Array of task items
     */
    generateProfitabilityTasks(profitabilityErrors, productNameMap = new Map()) {
        const tasks = [];
        
        profitabilityErrors.forEach(error => {
            // Try to get product name from error, then from map, then use ASIN as last resort
            let productName = error.productName;
            if (!productName && error.asin) {
                productName = productNameMap.get(error.asin);
            }
            // Final fallback - just use ASIN but make it clear
            productName = productName ? productName.substring(0, 100) : error.asin;
            
            const errorType = ['negative_profit', 'low_margin', 'ad_spend_no_sales'].includes(error.errorType)
                ? error.errorType
                : 'profitability_issue';

            tasks.push({
                taskId: generateTaskId(),
                productName,
                asin: error.asin,
                errorCategory: 'profitability',
                errorType,
                renderData: {
                    netProfit: error.netProfit,
                    sales: error.sales,
                    ads: error.ads,
                    profitMargin: error.profitMargin,
                    units: error.units,
                    message: error.message
                },
                amount: error.amount || 0,
                status: TaskStatus.PENDING
            });
        });
        
        return tasks;
    }
    
    /**
     * Generate tasks from sponsored ads errors
     * Each error type gets detailed, actionable descriptions and solutions.
     * @param {Array} sponsoredAdsErrors - Array of sponsored ads errors
     * @param {Map} productNameMap - Map of ASIN to product name for lookup
     * @returns {Array} Array of task items
     */
    generateSponsoredAdsTasks(sponsoredAdsErrors, productNameMap = new Map()) {
        const tasks = [];
        
        sponsoredAdsErrors.forEach(error => {
            let productName;
            
            // Try to get product name from error first
            if (error.productName) {
                productName = error.productName.substring(0, 100);
            } 
            // Then try the product name map lookup
            else if (error.asin && productNameMap.get(error.asin)) {
                productName = productNameMap.get(error.asin).substring(0, 100);
            }
            // For keyword-only errors, use keyword
            else if (error.keyword) {
                productName = `Keyword: ${error.keyword.substring(0, 50)}`;
            }
            // For search term errors, use search term
            else if (error.searchTerm) {
                productName = `Search Term: ${error.searchTerm.substring(0, 50)}`;
            }
            // For campaign errors, use campaign name
            else if (error.campaignName) {
                productName = `Campaign: ${error.campaignName.substring(0, 50)}`;
            }
            // If we have ASIN but no name, just use the ASIN
            else if (error.asin) {
                productName = error.asin;
            }
            // Last resort
            else {
                productName = 'Campaign Target';
            }
            
            // Only the four errorTypes below are ever produced upstream (see
            // calculateSponsoredAdsErrors in DashboardCalculation.js). Anything
            // else normalizes to 'ppc_optimization', which is exactly the case
            // renderSponsoredAdsTaskText falls back to — so a stored errorType
            // and its rendered text can never disagree.
            let errorType;
            switch (error.errorType) {
                case 'high_acos':
                case 'high_acos_campaign':
                    errorType = 'high_acos';
                    break;
                case 'wasted_spend_keyword':
                    errorType = 'wasted_spend_keyword';
                    break;
                case 'search_term_zero_sales':
                    errorType = 'search_term_zero_sales';
                    break;
                case 'auto_campaign_migration_needed':
                    errorType = 'auto_campaign_migration_needed';
                    break;
                default:
                    errorType = 'ppc_optimization';
            }

            tasks.push({
                taskId: generateTaskId(),
                productName,
                asin: getSponsoredAdsEntityId(error),
                errorCategory: 'sponsoredAds',
                errorType,
                renderData: {
                    acos: error.acos,
                    spend: error.spend,
                    sales: error.sales,
                    clicks: error.clicks,
                    impressions: error.impressions,
                    keyword: error.keyword,
                    searchTerm: error.searchTerm,
                    campaignName: error.campaignName,
                    // Not rendered — carried so ad waste can be attributed back to the
                    // products a campaign advertises (see AdsProductAttributionService).
                    // Keyword/search-term records have no ASIN of their own, so the
                    // campaign is the only link to a product.
                    campaignId: error.campaignId ? String(error.campaignId) : undefined,
                    // Needed to make the fix on Amazon once the seller approves it
                    // (TaskActionService): the negative goes in this ad group, and
                    // the keyword is paused by its ID.
                    adGroupId: error.adGroupId ? String(error.adGroupId) : undefined,
                    keywordId: error.keywordId ? String(error.keywordId) : undefined
                },
                amount: error.amount || 0,
                status: TaskStatus.PENDING
            });
        });
        
        return tasks;
    }
    
    /**
     * Generate tasks from account health errors
     * Each account health issue is created as a task with the actual Message and HowTOSolve from source data.
     * @param {Object} accountErrors - Object containing account health errors
     * @returns {Array} Array of task items
     */
    generateAccountTasks(accountErrors) {
        const tasks = [];
        
        if (!accountErrors || typeof accountErrors !== 'object') return tasks;
        
        // Map of error keys to readable names
        const errorLabels = {
            accountStatus: 'Account Status',
            PolicyViolations: 'Policy Violations',
            validTrackingRateStatus: 'Valid Tracking Rate',
            orderWithDefectsStatus: 'Order Defect Rate',
            lateShipmentRateStatus: 'Late Shipment Rate',
            CancellationRate: 'Cancellation Rate',
            onTimeDeliveryRateStatus: 'On-Time Delivery Rate',
            negativeFeedbacks: 'Negative Feedback',
            NCX: 'Negative Customer Experience',
            a_z_claims: 'A-to-Z Claims',
            responseUnder24HoursCount: 'Response Time'
        };
        
        Object.keys(accountErrors).forEach(key => {
            // Skip TotalErrors counter and empty objects
            if (key === 'TotalErrors') return;
            const errorData = accountErrors[key];
            if (!errorData || !errorData.status || errorData.status !== 'Error') return;
            
            const baseLabel = errorLabels[key] || key;
            // A status Amazon keeps flipping (checkAccountHealth level 'warning') is a
            // different, lower-priority task from a sustained problem: its own type,
            // so it never inherits the sustained problem's weight or wording.
            const unstable = errorData.level === 'warning';
            const errorLabel = unstable ? `${baseLabel} (unstable)` : baseLabel;
            
            tasks.push({
                taskId: generateTaskId(),
                productName: 'Account Health',
                asin: 'ACCOUNT',
                errorCategory: 'account',
                errorType: unstable ? `${key}_unstable` : key,
                error: `Account | ${errorLabel}: ${errorData.Message || `Your ${baseLabel.toLowerCase()} requires attention.`}`,
                solution: errorData.HowTOSolve || errorData.HowToSolve || `Check your Account Health Dashboard in Seller Central to address this ${errorLabel.toLowerCase()} issue.`,
                status: TaskStatus.PENDING
            });
        });
        
        return tasks;
    }

    /**
     * Create tasks from calculate service data
     * @param {string} userId - User ID
     * @param {Object} dashboardData - Dashboard data containing error arrays
     * @returns {Object} Result containing task counts and metadata
     */
    async createTasksFromCalculateServiceData(userId, dashboardData, country = null, region = null) {
        return this.createTasksFromErrors({
            userId,
            // Explicit arguments win over anything of the same name that happens
            // to be on dashboardData.
            ...dashboardData,
            country: country || dashboardData.country || null,
            region: region || dashboardData.region || null
        });
    }
    
    /**
     * Renders `error`/`solution` on the fly for a task stored as `renderData`
     * (profitability, sponsoredAds, Buy Box). Legacy tasks that already have
     * `error`/`solution` baked in pass through unchanged.
     * @param {Object} task - lean TaskItem document
     * @returns {Object} task with `error`/`solution` populated
     */
    renderTaskIfNeeded(task) {
        if (task.error != null && task.solution != null) {
            return task;
        }

        let rendered;
        if (task.renderData) {
            if (task.errorCategory === 'profitability') {
                rendered = renderProfitabilityTaskText(task.errorType, task.renderData);
            } else if (task.errorCategory === 'sponsoredAds') {
                rendered = renderSponsoredAdsTaskText(task.errorType, task.renderData);
            } else if (task.errorCategory === 'conversion' && task.errorType === 'no_buybox') {
                rendered = renderBuyBoxTaskText(task.renderData);
            }
        }
        if (!rendered) {
            rendered = {
                error: 'This task requires attention. Details are unavailable.',
                solution: 'Please refresh or contact support if this issue persists.'
            };
        }

        return { ...task, error: rendered.error, solution: rendered.solution };
    }

    /**
     * The rows the Tasks page shows, for the given TaskItem documents only: text rendered,
     * priority meta, the change SellerQI can make once approved, the Fix it state, and the
     * text dictionary for the wire. Shared by the full list (getUserTasks) and the paged
     * endpoints (TaskPageService), so a row is built the same way everywhere.
     *
     * @param {string} userId
     * @param {Array} rawTasks - lean TaskItem documents
     * @returns {Promise<{rendered: Array, wireTasks: Array, texts: string[]}>}
     */
    async buildTaskRows(userId, rawTasks) {
        // Each fix SellerQI can make on Amazon once the seller approves it
        // (TaskActionService) rides along as proposedAction.
        const tasks = await require('./TaskActionService.js').annotateProposedActions(userId, (rawTasks || []).map(task => ({
            ...this.renderTaskIfNeeded(task),
            ...getTaskPriorityMeta(task)
        })));
        // Fix it buyers: which tasks the ESF team has (mirrored as Zoho subtasks), and
        // which they finished. One query, only rows that have a mapping.
        const fixIt = tasks.length === 0 ? [] : await require('../../models/system/FixItSubtaskModel.js')
            .find({ userId, taskId: { $in: tasks.map((t) => t.taskId) }, state: { $in: ['open', 'closed'] } })
            .select('taskId state closedBy').lean()
            .catch(() => []);
        if (fixIt.length) {
            const byTask = new Map(fixIt.map((m) => [m.taskId, m]));
            for (const t of tasks) {
                const m = byTask.get(t.taskId);
                if (m) t.fixIt = { state: m.state === 'open' ? 'with_team' : (m.closedBy === 'zoho' ? 'done_by_team' : 'closed') };
            }
        }
        // Completed by the team in Zoho (Fix it, or a closed Zoho task matched by
        // ZohoCloseSync for a staff-added ESF client).
        for (const t of tasks) {
            if (t.completedBy === 'esf_team' && t.status === 'completed' && !t.fixIt) t.fixIt = { state: 'done_by_team' };
        }

        // Intern the rendered text before it goes over the wire.
        //
        // `error` and `solution` are ~62% of this response, and `solution` is
        // massively repeated: on a 25,455-task account there were 73 distinct
        // solution strings sent 25,455 times — 7.0 MB of payload for 23 KB of
        // unique content (319x). Sending a dictionary plus an index per task
        // cuts the response roughly 5x with no change to what the client
        // displays or to bucketing (which never reads either field).
        //
        // Deduped by string identity, NOT by errorType: some solutions embed
        // per-task specifics such as a search term, so the same type can carry
        // several distinct strings (46 type keys vs 73 strings on that account).
        const texts = [];
        const textIndex = new Map();
        const intern = (s) => {
            if (typeof s !== 'string' || s === '') return undefined;
            let i = textIndex.get(s);
            if (i === undefined) {
                i = texts.length;
                texts.push(s);
                textIndex.set(s, i);
            }
            return i;
        };
        // productName is interned for the same reason: one product owns many
        // tasks, so a 100-character title was repeated once per task (1.9 MB on
        // the account above, for ~80 distinct titles). The stored sort/search keys
        // are the server's business, not the page's.
        const wireTasks = tasks.map((t) => {
            const {
                error, solution, productName, userId: _uid, _id, __v, createdAt, updatedAt,
                sortAmount: _sa, groupKey: _gk, moneyKind: _mk, searchText: _st, sortFieldsVersion: _sv, priorityRank: _pr,
                ...rest
            } = t;
            return {
                ...rest,
                errorIdx: intern(error),
                solutionIdx: intern(solution),
                productNameIdx: intern(productName)
            };
        });

        return { rendered: tasks, wireTasks, texts };
    }

    /**
     * Get all tasks for a user
     *
     * OPTIMIZED: Now queries TaskItem collection instead of embedded array.
     *
     * @param {string} userId - User ID
     * @param {Object} options - Query options (limit, skip, status, sort)
     * @returns {Object} Task data with metadata and tasks array
     */
    async getUserTasks(userId, options = {}) {
        try {
            // Marketplace scope. Omitted => every marketplace, which is the old
            // behaviour and what a caller without a marketplace still gets.
            const { country = null, region = null } = options;
            const metaFilter = { userId };
            if (country) metaFilter.country = country;
            if (region) metaFilter.region = region;

            // Get metadata from Task document
            const userTaskDocument = await Task.findOne(metaFilter).lean();

            // Get tasks from TaskItem collection. Each task is rendered (for the
            // lean renderData-backed types) and annotated with effort/impact so
            // the client can sort them into High impact / Quick wins / the rest.
            // Only what the page and the steps below use: the bookkeeping fields (identity key,
            // seen-at and timestamps) were 20% of each document and were stripped before
            // sending anyway. On a 92k-task account the read is 92 MB, so they cost seconds.
            const rawTasks = await TaskItem.findByUserId(userId, { select: TASK_LIST_EXCLUDE, ...options });
            const { rendered: tasks, wireTasks, texts } = await this.buildTaskRows(userId, rawTasks);
            const taskCounts = await TaskItem.countByStatus(userId, country, region);

            // The same issue-type groups the Dashboard's "Top things to fix" shows,
            // sent once rather than per task. Lets a task row state its standing
            // ("1 of 93 wasted keywords, $187.41 total") so a small per-item figure
            // reads as a slice of the dashboard's number, not a contradiction.
            // Open work only: a group total is "what is left to fix", so completed and
            // auto-resolved tasks must not count toward it.
            const { groups } = buildGroupsFromTasks(
                tasks.filter(t => TaskItem.OPEN_STATUSES.includes(t.status)),
                { maxGroups: Infinity }
            );

            return {
                userId,
                taskRenewalDate: userTaskDocument?.taskRenewalDate || null,
                // Set only for accounts on the daily reconcile path, which has no weekly
                // renewal: the page then shows when tasks were last checked instead.
                lastReconciledAt: userTaskDocument?.lastReconciledAt || null,
                tasks: wireTasks,
                // Dictionary for errorIdx / solutionIdx above.
                texts,
                groups,
                taskCount: taskCounts.total,
                pendingCount: taskCounts.pending,
                completedCount: taskCounts.completed,
                inProgressCount: taskCounts.in_progress,
                resolvedCount: taskCounts.resolved
            };
        } catch (error) {
            logger.error('Error fetching user tasks:', error);
            throw new Error('Failed to fetch user tasks');
        }
    }
    
    /**
     * Update task status
     * 
     * OPTIMIZED: Now updates TaskItem document directly.
     * 
     * @param {string} userId - User ID
     * @param {string} taskId - Task ID
     * @param {string} status - New status
     * @returns {Object} Updated task
     */
    async updateTaskStatus(userId, taskId, status) {
        try {
            // completedAt starts the grace period before a still-detected issue is
            // reopened (TaskReconcilePlanner); any seller action clears stillDetected.
            // The seller's own decision: no longer "done by the ESF team".
            const update = status === 'completed'
                ? { $set: { status, completedAt: new Date(), stillDetected: false }, $unset: { completedBy: '' } }
                : { $set: { status, stillDetected: false }, $unset: { completedAt: '', completedBy: '' } };
            const task = await TaskItem.findOneAndUpdate(
                { userId, taskId },
                update,
                { new: true }
            ).lean();
            
            if (!task) {
                throw new Error('Task not found');
            }

            // The saved "What to fix first" / "Top Products" copies no longer match the tasks.
            require('./TaskViewsFreshness.js').noteTaskViewsChanged(userId, task.country, task.region);

            // Un-ticking something the team's closed Zoho task had marked done: note it, so the
            // matching can be judged (ESF portal → Auto-closed tasks).
            if (status !== 'completed') {
                Promise.resolve()
                    .then(() => require('../Zoho/ZohoCloseSync.js').noteUndone(userId, taskId))
                    .catch((error) => logger.warn(`[updateTaskStatus] undo not noted for ${taskId}: ${error.message}`));
            }

            // Mirrored as a Fix it subtask? Close / reopen it in Zoho now, not at the next sweep.
            const FixItZohoSync = require('../Stripe/FixItZohoSync.js');
            FixItZohoSync.syncInBackground(() => FixItZohoSync.syncForTask(userId, taskId), `task ${taskId} status`);
            
            return task;
        } catch (error) {
            logger.error('Error updating task status:', error);
            throw new Error('Failed to update task status');
        }
    }
    
    /**
     * Delete all tasks for a user
     * @param {string} userId - User ID
     * @returns {Object} Deletion result
     */
    async deleteAllUserTasks(userId, country = null, region = null) {
        try {
            const result = await TaskItem.deleteByUserId(userId, country, region);
            logger.info(`Deleted ${result.deletedCount} tasks for user ${userId}`);
            return result;
        } catch (error) {
            logger.error('Error deleting user tasks:', error);
            throw new Error('Failed to delete user tasks');
        }
    }
}

const createTaskServiceInstance = new CreateTaskService();

// Exposed for unit testing the read-time renderers directly; existing consumers
// (PageWiseDataController.js, DashboardCalculation.js) keep using this same
// singleton instance exactly as before — nothing about the default export shape
// changes for them.
createTaskServiceInstance.renderProfitabilityTaskText = renderProfitabilityTaskText;
createTaskServiceInstance.renderSponsoredAdsTaskText = renderSponsoredAdsTaskText;
createTaskServiceInstance.renderBuyBoxTaskText = renderBuyBoxTaskText;
createTaskServiceInstance.TASK_LIST_EXCLUDE = TASK_LIST_EXCLUDE;

module.exports = createTaskServiceInstance;
