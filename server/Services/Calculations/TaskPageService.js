/**
 * The Tasks page, served a page at a time.
 *
 * The page used to download every task of the marketplace and filter, bucket and sum them in
 * the browser: 92k tasks, 43 MB and 34 s on the biggest account, to show 6 + 6 + 10 rows. Now
 * MongoDB does the filtering, sorting and summing, on keys stored on each task (TaskSortFields):
 *
 *  - overview: counts, the issue-type groups, the headline totals, the High impact and Quick
 *    wins rows, and how many tasks "Everything else" holds;
 *  - list: the next page of "Everything else" (or any filtered slice, for other pages);
 *  - export: the filtered tasks as CSV, streamed.
 *
 * Each figure reproduces what the page computed from the full list (client utils taskBuckets,
 * taskUrgency, feesAtRiskTasks; server buildGroupsFromTasks); the parity tests pin that.
 */
const mongoose = require('mongoose');
const TaskItem = require('../../models/MCP/TaskItemModel.js');
const logger = require('../../utils/Logger.js');
const { taskSortFields, TASK_PAGE_SORT, SORT_FIELDS_VERSION } = require('./TaskSortFields.js');
const { getGroupCopy, compareByImpact: compareGroupsByImpact, CONFIDENCE, MAX_EXAMPLES_PER_GROUP } = require('./TaskOpportunityGroupsService.js');
const { IMPACT_WEIGHT } = require('./TaskPrioritizationService.js');
const { MONEY_KIND, moneyKindOf } = require('./TaskMoneyKind.js');

const OPEN = TaskItem.OPEN_STATUSES; // ['pending', 'in_progress']
const DONE = ['completed', 'resolved'];
const CATEGORIES = ['ranking', 'conversion', 'inventory', 'profitability', 'sponsoredAds', 'account'];

// client/src/utils/taskBuckets.js
const MAX_PER_HIGHLIGHT_BUCKET = 6;
const MAX_PER_ERROR_TYPE = 2;
// client/src/utils/taskUrgency.js
const ACCOUNT_RISK_MIN_WEIGHT = 68;
// The biggest Fix it package (client Components/Tasks/FixItPackagesModal.jsx).
const TOP_AMOUNTS = 60;

const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;
const FILL_BATCH = 1000;

const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function scopeOf(userId, country, region) {
    const id = mongoose.Types.ObjectId.isValid(String(userId)) ? new mongoose.Types.ObjectId(String(userId)) : userId;
    return { userId: id, country, region };
}

// ── Stored sort keys ────────────────────────────────────────────────────────────────────────

const fillsRunning = new Map();
// Marketplaces known to be filled. Every write path sets the keys (bulkInsertTasks, the reconcile
// planner), so once a marketplace is filled it stays filled; the check (unindexed: it reads every
// task of the marketplace, ~0.6 s on 92k tasks) then runs at most once per process per hour.
const filledAt = new Map();
const FILLED_TTL_MS = 60 * 60 * 1000;

/**
 * Make sure every task of the marketplace carries the current sort keys. Tasks written before
 * TaskSortFields existed have none; the backfill script fills them all, and this fills one
 * marketplace on its first visit if the script has not reached it yet. One fill per marketplace
 * at a time.
 * @returns {Promise<number>} tasks filled
 */
function ensureSortFields(userId, country, region) {
    const key = `${userId}:${country}:${region}`;
    if (Date.now() - (filledAt.get(key) || 0) < FILLED_TTL_MS) return Promise.resolve(0);
    if (fillsRunning.has(key)) return fillsRunning.get(key);
    const run = fillSortFields(scopeOf(userId, country, region))
        .then((n) => { filledAt.set(key, Date.now()); return n; })
        .finally(() => fillsRunning.delete(key));
    fillsRunning.set(key, run);
    return run;
}

const needsFill = (scope) => ({
    ...scope,
    $or: [{ sortFieldsVersion: { $exists: false } }, { sortFieldsVersion: { $lt: SORT_FIELDS_VERSION } }],
});

async function fillSortFields(scope) {
    // A task without keys has no priorityRank (null in the order index, whose first fields are
    // userId, country, region, priorityRank): one index lookup. The version check ($or on a
    // missing field) read every task of the marketplace, 3 s on a 92k-task account.
    if (!(await TaskItem.exists({ ...scope, priorityRank: null }))) return 0;
    const started = Date.now();
    let filled = 0;
    // Batches: each pass re-reads the tasks still missing the keys, so a pass never skips one.
    for (;;) {
        const batch = await TaskItem.find(needsFill(scope))
            .select('_id taskId errorCategory errorType renderData amount productName asin error')
            .limit(FILL_BATCH)
            .lean();
        if (batch.length === 0) break;
        await TaskItem.bulkWrite(
            batch.map((t) => ({ updateOne: { filter: { _id: t._id }, update: { $set: taskSortFields(t) } } })),
            { ordered: false }
        );
        filled += batch.length;
        if (batch.length < FILL_BATCH) break;
    }
    logger.info(`[TaskPage] filled sort keys on ${filled} tasks in ${Date.now() - started} ms`, { country: scope.country, region: scope.region });
    return filled;
}

// ── Filters ─────────────────────────────────────────────────────────────────────────────────

/**
 * The page's filters, normalised. status: 'all' | 'pending' | 'completed' (completed includes
 * auto-resolved, as on the page).
 */
function parseFilters(query = {}) {
    const status = ['pending', 'completed'].includes(query.status) ? query.status : 'all';
    const categoryRaw = String(query.category || '').trim();
    const category = CATEGORIES.find((c) => c.toLowerCase() === categoryRaw.toLowerCase()) || null;
    const type = String(query.type || '').trim() || null;
    const asin = String(query.asin || '').trim() || null;
    const q = String(query.q || '').trim().toLowerCase().slice(0, 200) || null;
    const highlightFees = query.highlight === 'fees';
    // strict: filters apply as given, even when they match nothing (a product page asking for
    // its own tasks must not get the whole list back). The Tasks page's deep links degrade.
    const strict = query.strict === '1' || query.strict === true;
    return { status, category, type, asin, q, highlightFees, strict };
}

function statusClause(status) {
    if (status === 'pending') return { status: { $in: OPEN } };
    if (status === 'completed') return { status: { $in: DONE } };
    return {};
}

const typeClause = (type) => ({ groupKey: { $regex: `:${escapeRegex(type)}$` } });

/** The open tasks behind the Dashboard's Fees at Risk figure (client feesAtRiskTasks.js). */
function feesClause(fees) {
    const norm = (v) => String(v ?? '').trim().toUpperCase();
    const aged = (fees?.agedSurcharge?.items || []).map((i) => norm(i.asin)).filter(Boolean);
    const lowFee = (fees?.lowInventoryFee?.asins || []).map(norm).filter(Boolean);
    const storage = Number(fees?.storageUtilization?.amount) || 0;
    const or = [];
    if (aged.length) or.push({ errorType: 'long_term_storage_fees', asin: { $in: aged } });
    if (storage > 0) or.push({ errorType: 'storage_utilization_risk' });
    if (lowFee.length) or.push({ errorType: 'low_inventory_fee_risk', asin: { $in: lowFee } });
    return or.length ? { status: { $in: OPEN }, $or: or } : null;
}

async function loadFeesAtRisk(userId, country, region) {
    const Planning = require('../../models/inventory/GET_FBA_INVENTORY_PLANNING_DATA_Model.js');
    const { feesAtRiskFromPlanning } = require('./FeesAtRisk.js');
    const doc = await Planning.findOne({ User: userId, country, region })
        .sort({ createdAt: -1 }).select('createdAt data.asin data.estimated_ais_total data.low_inventory_level_fee_applied data.low_inventory_level_fee_exempt').lean();
    const signals = await require('../../models/products/WeeklySignalsModel.js')
        .findOne({ User: userId, country, region, storageUtilization: { $ne: null }, createdAt: { $gte: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) } })
        .sort({ createdAt: -1 }).select('storageUtilization').lean().catch(() => null);
    return feesAtRiskFromPlanning(doc, new Date(), signals?.storageUtilization);
}

/**
 * The MongoDB filter the page's filters mean, with the page's "degrade, don't strand" rule: a
 * deep-link type, ASIN or fees filter that matches nothing in the current view is dropped
 * instead of leaving the seller on an empty page.
 */
async function resolveFilter(scope, filters, { fees = null } = {}) {
    const and = [scope, statusClause(filters.status)];
    if (filters.q) and.push({ searchText: { $regex: escapeRegex(filters.q) } });
    if (filters.category) and.push({ errorCategory: filters.category });
    const applied = { status: filters.status, q: filters.q, category: filters.category, type: null, asin: null, highlightFees: false };

    const tryNarrow = async (clause) => {
        if (filters.strict) {
            and.push(clause);
            return true;
        }
        const candidate = { $and: [...and, clause] };
        if (await TaskItem.exists(candidate)) {
            and.push(clause);
            return true;
        }
        return false;
    };
    if (filters.type && await tryNarrow(typeClause(filters.type))) applied.type = filters.type;
    if (filters.asin && await tryNarrow({ asin: filters.asin })) applied.asin = filters.asin;
    if (filters.highlightFees) {
        const clause = feesClause(fees);
        if (clause && await tryNarrow(clause)) applied.highlightFees = true;
    }
    return { filter: { $and: and }, applied };
}

// ── Buckets (client taskBuckets.js selectBuckets) ──────────────────────────────────────────

const PRIORITY_RANK_DEFAULT = 2;

/** compareByPriority on the stored keys. */
function compareRows(a, b) {
    const level = (a.priorityRank ?? PRIORITY_RANK_DEFAULT) - (b.priorityRank ?? PRIORITY_RANK_DEFAULT);
    if (level !== 0) return level;
    const aMoney = a.sortAmount > 0;
    const bMoney = b.sortAmount > 0;
    if (aMoney !== bMoney) return aMoney ? -1 : 1;
    if (aMoney && bMoney && b.sortAmount !== a.sortAmount) return b.sortAmount - a.sortAmount;
    const aw = a.impactWeight || 0;
    const bw = b.impactWeight || 0;
    if (bw !== aw) return bw - aw;
    const ae = a.effortMinutes ?? Number.MAX_SAFE_INTEGER;
    const be = b.effortMinutes ?? Number.MAX_SAFE_INTEGER;
    if (ae !== be) return ae - be;
    return String(a.taskId) < String(b.taskId) ? -1 : (String(a.taskId) > String(b.taskId) ? 1 : 0);
}

/** Up to `limit` rows in order, at most MAX_PER_ERROR_TYPE per issue type. Pure. */
function pickWithDiversity(sortedRows, limit = MAX_PER_HIGHLIGHT_BUCKET, exclude = new Set()) {
    const picked = [];
    const perType = new Map();
    for (const row of sortedRows) {
        if (picked.length >= limit) break;
        if (exclude.has(row.taskId)) continue;
        const used = perType.get(row.groupKey) || 0;
        if (used >= MAX_PER_ERROR_TYPE) continue;
        perType.set(row.groupKey, used + 1);
        picked.push(row);
    }
    return picked;
}

const BUCKET_KEYS = { taskId: '$taskId', groupKey: '$groupKey', priorityRank: '$priorityRank', sortAmount: '$sortAmount', impactWeight: '$impactWeight', effortMinutes: '$effortMinutes', isQuickWin: '$isQuickWin' };

/**
 * The best few actionable tasks of each issue type. Picking 6 with at most 2 per type only ever
 * needs a type's top rows (top 2 for High impact; Quick wins skips up to 2 High impact rows of a
 * type, so its top 4), so one $group pass replaces sorting every task.
 */
async function topRowsPerType(match, perType) {
    const rows = await TaskItem.aggregate([
        { $match: match },
        { $group: { _id: '$groupKey', top: { $topN: { n: perType, sortBy: TASK_PAGE_SORT, output: BUCKET_KEYS } } } },
    ]).allowDiskUse(true);
    return rows.flatMap((r) => r.top).sort(compareRows);
}

/** High impact and Quick wins for a filter (only open tasks can hold a highlighted slot). */
async function pickHighlightBuckets(filter) {
    const actionable = { $and: [filter, { status: { $in: OPEN } }] };
    const [best, bestQuick] = await Promise.all([
        topRowsPerType(actionable, MAX_PER_ERROR_TYPE),
        topRowsPerType({ $and: [actionable, { isQuickWin: true }] }, MAX_PER_ERROR_TYPE * 2),
    ]);
    const highImpact = pickWithDiversity(best);
    const quickWins = pickWithDiversity(bestQuick, MAX_PER_HIGHLIGHT_BUCKET, new Set(highImpact.map((r) => r.taskId)));
    return { highImpact, quickWins };
}

// ── Groups (buildGroupsFromTasks) ───────────────────────────────────────────────────────────

/** Rows of the $group pass over open tasks → the groups buildGroupsFromTasks returns. Pure. */
function groupsFromAggregate(rows) {
    const groups = (rows || []).map((r) => {
        const [category, ...rest] = String(r._id).split(':');
        const issueType = rest.join(':');
        const copy = getGroupCopy(category, issueType);
        return {
            id: r._id,
            category,
            issueType,
            title: copy.title,
            action: copy.action,
            isGrowthOpportunity: !!copy.isGrowthOpportunity,
            impactWeight: IMPACT_WEIGHT[r._id] ?? r.impactWeight,
            count: r.count,
            totalAmount: cents(r.totalAmount),
            confidence: r.anyEstimated ? CONFIDENCE.ESTIMATED : CONFIDENCE.MEASURED,
            topExamples: (r.examples || []).map((e) => ({ label: e.label, amount: cents(e.amount) })),
        };
    });
    return groups.sort(compareGroupsByImpact);
}

async function aggregateTaskGroups(scope) {
    const rows = await TaskItem.aggregate([
        // buildGroupsFromTasks skips a task without a category or type.
        { $match: { ...scope, status: { $in: OPEN }, errorCategory: { $nin: [null, ''] }, errorType: { $nin: [null, ''] } } },
        {
            $group: {
                _id: '$groupKey',
                count: { $sum: 1 },
                totalAmount: { $sum: { $ifNull: ['$amount', 0] } },
                anyEstimated: { $max: { $and: [{ $eq: ['$amountIsEstimated', true] }, { $gt: ['$amount', 0] }] } },
                impactWeight: { $first: '$impactWeight' },
                // Leaks (summarizeUrgency): money-carrying tasks only.
                moneyAmount: { $sum: { $cond: [{ $gt: ['$amount', 0] }, '$amount', 0] } },
                moneyCount: { $sum: { $cond: [{ $gt: ['$amount', 0] }, 1, 0] } },
                examples: {
                    $topN: {
                        n: MAX_EXAMPLES_PER_GROUP,
                        sortBy: { amount: -1, taskId: 1 },
                        output: { label: { $ifNull: ['$productName', '$asin'] }, amount: { $ifNull: ['$amount', 0] } },
                    },
                },
            },
        },
    ]).allowDiskUse(true);
    return { rows, groups: groupsFromAggregate(rows) };
}

// ── Headline totals (client taskUrgency.js summarizeUrgency) ───────────────────────────────

const leaksOf = (groupRows) => (groupRows || [])
    .filter((r) => r.moneyCount > 0)
    .map((r) => ({ key: r._id, amount: cents(r.moneyAmount), count: r.moneyCount }));

async function aggregateUrgencyTotals(scope, groupRows) {
    const pos = (field) => ({ $max: [0, { $ifNull: [field, 0] }] });
    const [totals] = await TaskItem.aggregate([
        { $match: { ...scope, status: { $in: OPEN } } },
        {
            $group: {
                _id: null,
                openCount: { $sum: 1 },
                taskTotal: { $sum: pos('$amount') },
                lostSales: { $sum: { $cond: [{ $eq: ['$moneyKind', MONEY_KIND.REVENUE] }, pos('$amount'), 0] } },
                oneTime: { $sum: { $cond: [{ $eq: ['$moneyKind', MONEY_KIND.ONE_TIME] }, pos('$amount'), 0] } },
                profitTotal: { $sum: { $cond: [{ $in: ['$moneyKind', [MONEY_KIND.REVENUE, MONEY_KIND.ONE_TIME]] }, 0, pos('$amount')] } },
                estimatedProfit: {
                    $sum: {
                        $cond: [
                            { $and: [{ $not: [{ $in: ['$moneyKind', [MONEY_KIND.REVENUE, MONEY_KIND.ONE_TIME]] }] }, { $eq: ['$amountIsEstimated', true] }] },
                            pos('$amount'), 0,
                        ],
                    },
                },
                capital: { $sum: pos('$capitalAmount') },
                pricedProfitCount: {
                    $sum: { $cond: [{ $and: [{ $not: [{ $in: ['$moneyKind', [MONEY_KIND.REVENUE, MONEY_KIND.ONE_TIME]] }] }, { $gt: ['$amount', 0] }] }, 1, 0] },
                },
            },
        },
    ]);
    // The biggest amounts: $topN in one grouped pass (a find with a sort that no index serves
    // fetched and sorted every open task: 4 s on a 92k-task account, 0.2 s this way).
    const topAmountsOf = async (extra) => {
        const [row] = await TaskItem.aggregate([
            { $match: { ...scope, status: { $in: OPEN }, ...extra } },
            { $group: { _id: null, top: { $topN: { n: TOP_AMOUNTS, sortBy: { sortAmount: -1, taskId: 1 }, output: '$amount' } } } },
        ]).allowDiskUse(true);
        return (row?.top || []).map((a) => Number(a) || 0);
    };
    const [risks, topAmounts, topProfitAmounts] = await Promise.all([
        TaskItem.find({ ...scope, status: { $in: OPEN }, errorCategory: 'account', impactWeight: { $gte: ACCOUNT_RISK_MIN_WEIGHT } })
            .select('taskId errorType impactWeight').lean(),
        topAmountsOf({}),
        // The Fix it card values its trial on recurring-profit tasks only.
        topAmountsOf({ moneyKind: { $nin: [MONEY_KIND.REVENUE, MONEY_KIND.ONE_TIME] } }),
    ]);
    return {
        openCount: totals?.openCount || 0,
        taskTotal: cents(totals?.taskTotal),
        profitTotal: cents(totals?.profitTotal),
        lostSales: cents(totals?.lostSales),
        oneTime: cents(totals?.oneTime),
        estimatedProfit: cents(totals?.estimatedProfit),
        capital: cents(totals?.capital),
        accountRisks: risks.map((t) => ({ taskId: t.taskId, errorType: t.errorType, impactWeight: Number(t.impactWeight) || 0 })),
        leaks: leaksOf(groupRows),
        topAmounts,
        topProfitAmounts,
        pricedProfitCount: totals?.pricedProfitCount || 0,
    };
}

// ── Rows ────────────────────────────────────────────────────────────────────────────────────

async function loadRows(userId, scope, taskIds) {
    if (!taskIds.length) return { tasks: [], texts: [] };
    const CreateTasksService = require('./CreateTasksService.js');
    const docs = await TaskItem.find({ ...scope, taskId: { $in: taskIds } }).select(CreateTasksService.TASK_LIST_EXCLUDE).lean();
    const byId = new Map(docs.map((d) => [d.taskId, d]));
    const ordered = taskIds.map((id) => byId.get(id)).filter(Boolean);
    const { wireTasks, texts } = await CreateTasksService.buildTaskRows(userId, ordered);
    return { tasks: wireTasks, texts };
}

// ── Endpoints ───────────────────────────────────────────────────────────────────────────────

async function getOverview(userId, country, region, query = {}) {
    const scope = scopeOf(userId, country, region);
    const filters = parseFilters(query);
    await ensureSortFields(userId, country, region);

    const fees = filters.highlightFees ? await loadFeesAtRisk(userId, country, region).catch(() => null) : null;
    const { filter, applied } = await resolveFilter(scope, filters, { fees });

    const [statusCategoryRows, groupResult, [matched], buckets, typeMatched, asinMatched, hasReplenishTasks, urgencyBase] = await Promise.all([
        TaskItem.aggregate([{ $match: scope }, { $group: { _id: { status: '$status', category: '$errorCategory' }, n: { $sum: 1 } } }]),
        aggregateTaskGroups(scope),
        // What the bucket headers show for the filtered set: how many, how many still open, and
        // the summed task amounts (the page summed every row's amount, any status).
        TaskItem.aggregate([
            { $match: filter },
            { $group: { _id: null, n: { $sum: 1 }, open: { $sum: { $cond: [{ $in: ['$status', OPEN] }, 1, 0] } }, amount: { $sum: { $ifNull: ['$amount', 0] } } } },
        ]),
        pickHighlightBuckets(filter),
        filters.type ? TaskItem.exists({ ...scope, ...typeClause(filters.type) }).then(Boolean) : Promise.resolve(false),
        filters.asin ? TaskItem.exists({ ...scope, asin: filters.asin }).then(Boolean) : Promise.resolve(false),
        TaskItem.exists({ ...scope, groupKey: 'inventory:replenishment_needed' }).then(Boolean),
        aggregateUrgencyTotals(scope, null),
    ]);
    const urgencyTotals = { ...urgencyBase, leaks: leaksOf(groupResult.rows) };

    const highIds = buckets.highImpact.map((r) => r.taskId);
    const quickIds = buckets.quickWins.map((r) => r.taskId);
    const rows = await loadRows(userId, scope, [...highIds, ...quickIds]);
    const rowById = new Map(rows.tasks.map((t) => [t.taskId, t]));

    const byStatus = {};
    const byCategory = {};
    const openByCategory = {};
    for (const { _id: { status, category }, n } of statusCategoryRows) {
        byStatus[status] = (byStatus[status] || 0) + n;
        if (!category) continue;
        byCategory[category] = (byCategory[category] || 0) + n;
        if (OPEN.includes(status)) openByCategory[category] = (openByCategory[category] || 0) + n;
    }
    const counts = {
        open: OPEN.reduce((n, s) => n + (byStatus[s] || 0), 0),
        completed: byStatus.completed || 0,
        resolved: byStatus.resolved || 0,
        total: Object.values(byStatus).reduce((a, n) => a + n, 0),
        // every task, any status: the category pills
        byCategory,
        // open tasks only: the sidebar badges and the Fix it card
        openByCategory,
    };
    const matchedCount = matched?.n || 0;

    let feesSummary = null;
    if (filters.highlightFees && fees) {
        const clause = feesClause(fees);
        const matched = clause ? await TaskItem.find({ ...scope, ...clause }).select('taskId errorType asin').lean() : [];
        feesSummary = summariseFeeMatches(matched, fees);
    }

    return {
        counts,
        filters: applied,
        typeMatched,
        asinMatched,
        groups: groupResult.groups,
        urgencyTotals,
        buckets: {
            highImpact: highIds.map((id) => rowById.get(id)).filter(Boolean),
            quickWins: quickIds.map((id) => rowById.get(id)).filter(Boolean),
            everythingElseCount: Math.max(0, matchedCount - highIds.length - quickIds.length),
            matchedCount,
            // Highlighted rows are always open: Everything else holds the rest of the open ones.
            everythingElseOpenCount: Math.max(0, (matched?.open || 0) - highIds.length - quickIds.length),
            matchedAmount: cents(matched?.amount),
        },
        texts: rows.texts,
        fees: feesSummary,
        hasReplenishTasks,
    };
}

/** client feesAtRiskTasks.js, over the matched open tasks. Pure. */
function summariseFeeMatches(tasks, fees) {
    const norm = (v) => String(v ?? '').trim().toUpperCase();
    const agedByAsin = new Map((fees?.agedSurcharge?.items || []).map((i) => [norm(i.asin), Number(i.amount) || 0]));
    const lowFeeAsins = new Set((fees?.lowInventoryFee?.asins || []).map(norm));
    const storageAmount = Number(fees?.storageUtilization?.amount) || 0;
    const matches = {};
    let taskAmount = 0;
    for (const t of tasks || []) {
        if (t.errorType === 'long_term_storage_fees' && agedByAsin.has(norm(t.asin))) {
            const amount = agedByAsin.get(norm(t.asin));
            matches[t.taskId] = { kind: 'aged', amount };
            taskAmount += amount;
        } else if (t.errorType === 'storage_utilization_risk' && storageAmount > 0) {
            matches[t.taskId] = { kind: 'storage', amount: storageAmount };
            taskAmount += storageAmount;
        } else if (t.errorType === 'low_inventory_fee_risk' && lowFeeAsins.has(norm(t.asin))) {
            matches[t.taskId] = { kind: 'lowFee', amount: 0 };
        }
    }
    const total = (Number(fees?.agedSurcharge?.amount) || 0) + storageAmount;
    return { matches, matchedCount: Object.keys(matches).length, taskAmount: cents(taskAmount), noTaskAmount: cents(Math.max(0, total - taskAmount)), total: cents(total) };
}

/**
 * One page of tasks in the page's order. `exclude`: the highlighted rows the overview already
 * showed (Everything else never repeats them).
 */
async function getList(userId, country, region, query = {}) {
    const scope = scopeOf(userId, country, region);
    const filters = parseFilters(query);
    await ensureSortFields(userId, country, region);
    const fees = filters.highlightFees ? await loadFeesAtRisk(userId, country, region).catch(() => null) : null;
    const { filter } = await resolveFilter(scope, filters, { fees });

    const exclude = String(query.exclude || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
    const limit = Math.min(MAX_PAGE, Math.max(1, parseInt(query.limit, 10) || DEFAULT_PAGE));
    const offset = Math.max(0, parseInt(query.offset, 10) || 0);
    const match = exclude.length ? { $and: [filter, { taskId: { $nin: exclude } }] } : filter;

    const CreateTasksService = require('./CreateTasksService.js');
    const docs = await TaskItem.find(match)
        .select(CreateTasksService.TASK_LIST_EXCLUDE)
        .sort(TASK_PAGE_SORT)
        .skip(offset)
        .limit(limit + 1)
        .allowDiskUse(true)
        .lean();
    const hasMore = docs.length > limit;
    const { wireTasks, texts } = await CreateTasksService.buildTaskRows(userId, docs.slice(0, limit));
    return { tasks: wireTasks, texts, hasMore, nextOffset: offset + Math.min(limit, docs.length) };
}

// ── CSV export ──────────────────────────────────────────────────────────────────────────────

const csvCell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function statusLabel(task) {
    if (task.status === 'resolved') return 'Resolved automatically';
    if (task.status === 'completed') return 'Completed';
    if (task.stillDetected) return 'Still detected';
    return 'Pending';
}

function moneyKindLabel(kind) {
    if (kind === MONEY_KIND.REVENUE) return 'lost sales';
    if (kind === MONEY_KIND.ONE_TIME) return 'one-time claim';
    return 'task impact';
}

const CSV_HEADERS = ['Product', 'ASIN', 'Error Category', 'Error', 'How To Solve', 'Task Impact', 'Impact Type', 'Estimated', 'Status'];

/**
 * Write the filtered tasks to `out` (a writable stream) as CSV, in the page's order, a batch at
 * a time: the export never holds the whole list in memory.
 */
async function writeCsv(userId, country, region, query, out) {
    const scope = scopeOf(userId, country, region);
    const filters = parseFilters(query);
    await ensureSortFields(userId, country, region);
    const fees = filters.highlightFees ? await loadFeesAtRisk(userId, country, region).catch(() => null) : null;
    const { filter } = await resolveFilter(scope, filters, { fees });

    const CreateTasksService = require('./CreateTasksService.js');
    const { getProductCatalog } = require('./ProductCatalogService.js');
    const { getCurrencyCode } = require('../../utils/marketplaceCurrency.js');
    const currency = getCurrencyCode(country);
    const money = (n) => {
        try {
            return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);
        } catch (_) {
            return `${currency} ${Number(n).toFixed(2)}`;
        }
    };

    out.write(`${CSV_HEADERS.join(',')}\n`);
    const cursor = TaskItem.find(filter).select(CreateTasksService.TASK_LIST_EXCLUDE).sort(TASK_PAGE_SORT).allowDiskUse(true).lean().cursor({ batchSize: 500 });
    let batch = [];
    const flush = async () => {
        if (!batch.length) return;
        // The page shows a product's catalogue name where the task only has "Product <ASIN>".
        const unnamed = [...new Set(batch.filter((t) => t.asin && (!t.productName || t.productName.startsWith('Product '))).map((t) => t.asin))];
        const names = unnamed.length ? new Map((await getProductCatalog(userId, country, region, { asins: unnamed })).map((p) => [p.asin, p.itemName])) : new Map();
        const lines = batch.map((raw) => {
            const t = CreateTasksService.renderTaskIfNeeded(raw);
            const product = (t.asin && names.get(t.asin)) || t.productName || (t.asin ? `Product ${t.asin}` : '');
            const amount = Number(t.amount) || 0;
            return [
                product, t.asin || '', t.errorCategory || '', t.error || '', t.solution || '',
                amount > 0 ? money(amount) : '',
                amount > 0 ? moneyKindLabel(moneyKindOf(t)) : '',
                amount > 0 && t.amountIsEstimated ? 'Yes' : '',
                statusLabel(t),
            ].map(csvCell).join(',');
        });
        const ok = out.write(`${lines.join('\n')}\n`);
        if (!ok) await new Promise((resolve) => out.once('drain', resolve));
        batch = [];
    };
    for await (const doc of cursor) {
        batch.push(doc);
        if (batch.length >= 500) await flush();
    }
    await flush();
}

module.exports = {
    getOverview,
    getList,
    writeCsv,
    ensureSortFields,
    fillSortFields,
    // pure parts, for tests and the parity script
    parseFilters,
    compareRows,
    pickWithDiversity,
    groupsFromAggregate,
    summariseFeeMatches,
    statusLabel,
    CSV_HEADERS,
    MAX_PER_HIGHLIGHT_BUCKET,
    MAX_PER_ERROR_TYPE,
};
