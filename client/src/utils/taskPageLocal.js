/**
 * The Tasks page's server responses (GET /tasks/overview and /tasks/list, server
 * TaskPageService), built in the browser from a full task list. The real page never does
 * this: it is for the demo (whose tasks are a small fixed set) and for tests, which seed
 * the page from a list of tasks. Same rules as the server, which the server's parity
 * checks hold to these same client functions.
 */
import { selectBuckets, groupKeyForTask, compareByPriority } from './taskBuckets.js';
import { openTasksOf, ACCOUNT_RISK_MIN_WEIGHT } from './taskUrgency.js';
import { MONEY_KIND, moneyKindOf } from './taskMoneyKind.js';
import { feesAtRiskTaskMatches } from './feesAtRiskTasks.js';

const DONE = new Set(['completed', 'resolved']);
const TOP_AMOUNTS = 60;
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pos = (n) => Math.max(0, Number(n) || 0);

/** The page's filters as the server reads them (TaskPageService.parseFilters). */
export function normaliseTaskFilters(query = {}) {
  const status = ['pending', 'completed'].includes(query.status) ? query.status : 'all';
  const category = query.category && query.category !== 'all' ? String(query.category) : null;
  return {
    status,
    category,
    type: query.type || null,
    asin: query.asin || null,
    q: String(query.q || '').trim().toLowerCase() || null,
    highlightFees: query.highlight === 'fees',
  };
}

function applyFilters(tasks, f, fees) {
  const done = (t) => DONE.has(t.status);
  let rows = tasks;
  if (f.status === 'pending') rows = rows.filter((t) => !done(t));
  else if (f.status === 'completed') rows = rows.filter(done);
  if (f.q) {
    rows = rows.filter((t) => [t.productName, t.asin, t.error, t.errorCategory]
      .some((v) => typeof v === 'string' && v.toLowerCase().includes(f.q)));
  }
  if (f.category) rows = rows.filter((t) => String(t.errorCategory).toLowerCase() === f.category.toLowerCase());
  const applied = { status: f.status, q: f.q, category: f.category, type: null, asin: null, highlightFees: false };
  if (f.type) {
    const ofType = rows.filter((t) => groupKeyForTask(t).endsWith(`:${f.type}`));
    if (ofType.length) { rows = ofType; applied.type = f.type; }
  }
  if (f.asin) {
    const ofAsin = rows.filter((t) => t.asin === f.asin);
    if (ofAsin.length) { rows = ofAsin; applied.asin = f.asin; }
  }
  let feeSummary = null;
  if (f.highlightFees && fees) {
    const completedIds = new Set(tasks.filter(done).map((t) => t.taskId));
    const b = feesAtRiskTaskMatches(tasks, completedIds, fees);
    const behind = rows.filter((t) => b.matches.has(t.taskId));
    if (behind.length) { rows = behind; applied.highlightFees = true; }
    feeSummary = { matches: Object.fromEntries(b.matches), matchedCount: b.matches.size, taskAmount: b.taskAmount, noTaskAmount: b.noTaskAmount, total: b.total };
  }
  return { rows, applied, feeSummary };
}

function urgencyTotalsOf(open) {
  const totals = { openCount: open.length, taskTotal: 0, profitTotal: 0, lostSales: 0, oneTime: 0, estimatedProfit: 0, capital: 0, pricedProfitCount: 0 };
  const leaks = new Map();
  for (const t of open) {
    const amount = pos(t.amount);
    const kind = moneyKindOf(t);
    totals.taskTotal += amount;
    if (kind === MONEY_KIND.REVENUE) totals.lostSales += amount;
    else if (kind === MONEY_KIND.ONE_TIME) totals.oneTime += amount;
    else {
      totals.profitTotal += amount;
      if (t.amountIsEstimated) totals.estimatedProfit += amount;
      if (amount > 0) totals.pricedProfitCount += 1;
    }
    totals.capital += pos(t.capitalAmount);
    if (amount > 0) {
      const k = groupKeyForTask(t);
      const g = leaks.get(k) || { key: k, amount: 0, count: 0 };
      g.amount += amount; g.count += 1;
      leaks.set(k, g);
    }
  }
  const byAmount = (list) => [...list].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, TOP_AMOUNTS).map((t) => Number(t.amount) || 0);
  for (const k of ['taskTotal', 'profitTotal', 'lostSales', 'oneTime', 'estimatedProfit', 'capital']) totals[k] = cents(totals[k]);
  return {
    ...totals,
    accountRisks: open
      .filter((t) => t.errorCategory === 'account' && (Number(t.impactWeight) || 0) >= ACCOUNT_RISK_MIN_WEIGHT)
      .map((t) => ({ taskId: t.taskId, errorType: t.errorType, impactWeight: Number(t.impactWeight) || 0 })),
    leaks: [...leaks.values()].map((g) => ({ ...g, amount: cents(g.amount) })),
    topAmounts: byAmount(open),
    topProfitAmounts: byAmount(open.filter((t) => moneyKindOf(t) === MONEY_KIND.PROFIT)),
  };
}

/**
 * GET /tasks/overview, from the full list.
 * @param {Array} tasks - every task of the marketplace (wire shape, text inline)
 * @param {Object} query - status, category, type, asin, q, highlight
 * @param {Object} [extras] - groups, financialSummary, accountHealth, taskRenewalDate,
 *   lastReconciledAt, fees (the /dashboard/fees-at-risk payload)
 */
export function buildTaskOverviewLocal(tasks = [], query = {}, extras = {}) {
  const all = Array.isArray(tasks) ? tasks : [];
  const f = normaliseTaskFilters(query);
  const { rows, applied, feeSummary } = applyFilters(all, f, extras.fees || null);
  const completedIds = new Set(all.filter((t) => DONE.has(t.status)).map((t) => t.taskId));
  const { highImpact, quickWins, everythingElse } = selectBuckets(rows, { completedTaskIds: completedIds });
  const open = openTasksOf(all, completedIds);

  const byStatus = {};
  const byCategory = {};
  const openByCategory = {};
  for (const t of all) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    if (!t.errorCategory) continue;
    byCategory[t.errorCategory] = (byCategory[t.errorCategory] || 0) + 1;
    if (!DONE.has(t.status)) openByCategory[t.errorCategory] = (openByCategory[t.errorCategory] || 0) + 1;
  }
  const highlighted = highImpact.length + quickWins.length;
  return {
    counts: {
      open: open.length,
      completed: byStatus.completed || 0,
      resolved: byStatus.resolved || 0,
      total: all.length,
      byCategory,
      openByCategory,
    },
    filters: applied,
    typeMatched: !!f.type && all.some((t) => groupKeyForTask(t).endsWith(`:${f.type}`)),
    asinMatched: !!f.asin && all.some((t) => t.asin === f.asin),
    groups: extras.groups || [],
    urgencyTotals: urgencyTotalsOf(open),
    buckets: {
      highImpact,
      quickWins,
      everythingElseCount: everythingElse.length,
      matchedCount: rows.length,
      everythingElseOpenCount: Math.max(0, rows.filter((t) => !DONE.has(t.status)).length - highlighted),
      matchedAmount: cents(rows.reduce((s, t) => s + (Number(t.amount) || 0), 0)),
    },
    texts: [],
    fees: feeSummary,
    hasReplenishTasks: all.some((t) => String(t.errorType || '').startsWith('replenishment_needed')),
    financialSummary: extras.financialSummary ?? null,
    accountHealth: extras.accountHealth ?? null,
    taskRenewalDate: extras.taskRenewalDate ?? null,
    lastReconciledAt: extras.lastReconciledAt ?? null,
  };
}

/** GET /tasks/list, from the full list: one page of the filtered tasks in the page's order. */
export function buildTaskListLocal(tasks = [], query = {}, extras = {}) {
  const all = Array.isArray(tasks) ? tasks : [];
  const { rows } = applyFilters(all, normaliseTaskFilters(query), extras.fees || null);
  // The page's order; `exclude` drops the highlighted rows the overview already showed.
  const exclude = new Set(String(query.exclude || '').split(',').filter(Boolean));
  const ordered = [...rows].sort(compareByPriority).filter((t) => !exclude.has(t.taskId));
  const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 50));
  const offset = Math.max(0, parseInt(query.offset, 10) || 0);
  const page = ordered.slice(offset, offset + limit);
  return { tasks: page, texts: [], hasMore: offset + limit < ordered.length, nextOffset: offset + page.length };
}
