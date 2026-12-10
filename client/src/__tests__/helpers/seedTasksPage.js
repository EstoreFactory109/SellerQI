/**
 * The tasks slice as the Tasks page sees it after GET /tasks/overview and the first page of
 * GET /tasks/list, built from a full list of fixture tasks with the same rules as the server
 * (utils/taskPageLocal.js). The page renders straight from it, with no request.
 */
import tasksReducer, { taskFilterParams, PAGE_SIZE } from '../../redux/slices/TasksSlice.js';
import { buildTaskOverviewLocal, buildTaskListLocal } from '../../utils/taskPageLocal.js';

/** The filters the page starts with for a route (its deep-link parameters). */
export function filtersForRoute(route = '/') {
  const sp = new URLSearchParams(String(route).split('?')[1] || '');
  return {
    // the page opens on the pending tasks unless the link says ?status=all|completed
    status: ['all', 'completed'].includes(sp.get('status')) ? sp.get('status') : 'pending',
    category: sp.get('category') || 'all',
    type: sp.get('type') || null,
    asin: sp.get('asin') || null,
    q: '',
    highlightFees: sp.get('highlight') === 'fees',
  };
}

/**
 * @param {Array} tasks - every task of the marketplace
 * @param {Object} [options] - route, extras (groups, financialSummary, accountHealth,
 *   taskRenewalDate, lastReconciledAt, fees)
 */
export function seedTasksState(tasks = [], { route = '/', extras = {} } = {}) {
  const query = taskFilterParams(filtersForRoute(route));
  const overview = buildTaskOverviewLocal(tasks, query, extras);
  const exclude = [...overview.buckets.highImpact, ...overview.buckets.quickWins].map((t) => t.taskId).join(',');
  const list = buildTaskListLocal(tasks, { ...query, exclude, limit: PAGE_SIZE }, extras);
  // No marketplace in these stores: the page's key starts ":|".
  const key = `:|${JSON.stringify(query)}`;
  const base = tasksReducer(undefined, { type: '@@seed' });
  return {
    ...base,
    counts: { open: overview.counts.open, byCategory: overview.counts.openByCategory, loading: false, lastFetched: Date.now() },
    page: {
      ...base.page,
      key,
      pendingKey: key,
      overview,
      rows: list.tasks,
      hasMore: list.hasMore,
      nextOffset: list.nextOffset,
      lastFetched: Date.now(),
    },
  };
}
