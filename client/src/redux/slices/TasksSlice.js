import { createSlice, createAsyncThunk, createSelector } from '@reduxjs/toolkit';
import axiosInstance from '../../config/axios.config.js';
import { openTasksOf } from '../../utils/taskUrgency.js';

/**
 * Expand the interned text of a tasks response: the server sends each distinct error /
 * solution / product name once in `texts` and an index per task.
 */
export const hydrateTaskTexts = (tasks = [], texts = null) => (Array.isArray(texts) && texts.length
  ? tasks.map((t) => ({
      ...t,
      error: t.errorIdx != null ? texts[t.errorIdx] : t.error,
      solution: t.solutionIdx != null ? texts[t.solutionIdx] : t.solution,
      productName: t.productNameIdx != null ? texts[t.productNameIdx] : t.productName,
    }))
  : tasks);

/** The Tasks page's filters as query parameters (GET /tasks/overview, /tasks/list, /tasks/export.csv). */
export const taskFilterParams = (filters = {}) => {
  const params = {};
  if (filters.status && filters.status !== 'all') params.status = filters.status;
  if (filters.category && filters.category !== 'all') params.category = filters.category;
  if (filters.type) params.type = filters.type;
  if (filters.asin) params.asin = filters.asin;
  if (filters.q) params.q = filters.q;
  if (filters.highlightFees) params.highlight = 'fees';
  return params;
};

// Which marketplace and filters a reply belongs to: a reply for anything else is dropped.
const pageKeyOf = (getState, filters) => {
  const m = getState().marketplace?.selected;
  return `${m?.country || ''}:${m?.region || ''}|${JSON.stringify(taskFilterParams(filters))}`;
};

export const PAGE_SIZE = 50;

/**
 * The Tasks page without its full list (server TaskPageService): counts, issue-type groups,
 * headline totals, the High impact and Quick wins rows and the size of Everything else.
 * The full list was 43 MB and 34 s on a 92k-task account; this is ~30 KB.
 */
export const fetchTaskOverview = createAsyncThunk(
  'tasks/fetchTaskOverview',
  async ({ filters = {}, quiet = false } = {}, { getState, rejectWithValue }) => {
    const key = pageKeyOf(getState, filters);
    try {
      const response = await axiosInstance.get('/api/pagewise/tasks/overview', { params: taskFilterParams(filters), withCredentials: true });
      const data = response.data?.data;
      if (!data) return rejectWithValue({ key, message: 'Failed to fetch tasks' });
      const texts = data.texts || null;
      return {
        key,
        quiet,
        overview: {
          ...data,
          texts: undefined,
          buckets: {
            ...data.buckets,
            highImpact: hydrateTaskTexts(data.buckets?.highImpact || [], texts),
            quickWins: hydrateTaskTexts(data.buckets?.quickWins || [], texts),
          },
        },
      };
    } catch (error) {
      return rejectWithValue({ key, message: error.response?.data?.message || 'Failed to fetch tasks' });
    }
  },
  { getPendingMeta: ({ arg = {} }, { getState }) => ({ key: pageKeyOf(getState, arg.filters || {}) }) }
);

/**
 * The next page of Everything else, in the page's order. `reset` replaces the loaded rows
 * (after a refetch of the overview), reloading as many as were shown.
 */
export const fetchTaskRows = createAsyncThunk(
  'tasks/fetchTaskRows',
  async ({ filters = {}, reset = false, limit = PAGE_SIZE } = {}, { getState, rejectWithValue }) => {
    const key = pageKeyOf(getState, filters);
    const page = getState().tasks?.page || {};
    const overview = page.overview;
    const exclude = [...(overview?.buckets?.highImpact || []), ...(overview?.buckets?.quickWins || [])].map((t) => t.taskId).join(',');
    const offset = reset ? 0 : (page.nextOffset || 0);
    try {
      const response = await axiosInstance.get('/api/pagewise/tasks/list', {
        params: { ...taskFilterParams(filters), exclude, offset, limit: Math.min(200, limit) },
        withCredentials: true,
      });
      const data = response.data?.data || {};
      return { key, reset, tasks: hydrateTaskTexts(data.tasks || [], data.texts), hasMore: !!data.hasMore, nextOffset: data.nextOffset ?? offset };
    } catch (error) {
      return rejectWithValue({ key, message: error.response?.data?.message || 'Failed to load more tasks' });
    }
  },
  { condition: ({ reset = false } = {}, { getState }) => reset || !getState().tasks?.page?.rowsLoading }
);

// Async thunk for fetching tasks (the demo's full list; the real page uses the two above)
export const fetchTasks = createAsyncThunk(
  'tasks/fetchTasks',
  async (_, { rejectWithValue }) => {
    try {
      const response = await axiosInstance.get('/api/pagewise/tasks', {
        withCredentials: true
      });
      
      if (response.status === 200 && response.data?.data) {
        // `groups` carries the issue-type aggregates the Dashboard reports, so a
        // task row can show its standing inside the same figure.
        const { tasks = [], groups = [], financialSummary = null, taskRenewalDate = null, lastReconciledAt = null, accountHealth = null, texts = null } = response.data.data;

        // Rehydrate the interned error/solution text.
        //
        // The server sends these once in `texts` with a per-task index instead of
        // repeating them: on a large account there were 73 distinct solution
        // strings across 25,455 tasks, which was ~7 MB of the response. Expanding
        // here keeps every consumer (search, CSV export, the row renderer) working
        // on the same `error`/`solution` fields as before.
        //
        // Cheap in memory: `texts[i]` hands back the same string reference each
        // time, so many tasks sharing one string cost pointers, not copies.
        const hydrated = Array.isArray(texts)
          ? tasks.map((t) => ({
              ...t,
              error: t.errorIdx != null ? texts[t.errorIdx] : t.error,
              solution: t.solutionIdx != null ? texts[t.solutionIdx] : t.solution,
              productName: t.productNameIdx != null ? texts[t.productNameIdx] : t.productName,
            }))
          : tasks; // older server response: text already inline

        return { tasks: hydrated, groups, financialSummary, taskRenewalDate, lastReconciledAt, accountHealth };
      } else {
        return rejectWithValue('Failed to fetch tasks data');
      }
    } catch (error) {
      return rejectWithValue(error.response?.data?.message || 'Failed to fetch tasks');
    }
  },
  {
    // Two components asking at once share the request already running.
    condition: (_, { getState }) => !getState().tasks?.loading,
  }
);

/**
 * Open-task counts for the sidebar badges (total and per category), without the task list. Every
 * page used to download the full list (12-33 s and 14-26 MB on big accounts) for two numbers.
 */
export const fetchTaskCounts = createAsyncThunk(
  'tasks/fetchTaskCounts',
  async (_, { rejectWithValue }) => {
    try {
      const response = await axiosInstance.get('/api/pagewise/tasks/counts', { withCredentials: true });
      const data = response.data?.data || {};
      return { open: Number(data.open) || 0, byCategory: data.byCategory || {} };
    } catch (error) {
      return rejectWithValue(error.response?.data?.message || 'Failed to fetch task counts');
    }
  },
  {
    // One request at a time; the list, once loaded, gives exact counts itself.
    condition: (_, { getState }) => {
      const tasks = getState().tasks;
      return !tasks?.counts?.loading && !tasks?.counts?.lastFetched && !tasks?.lastFetched;
    },
  }
);

// Async thunk for updating task status
export const updateTaskStatus = createAsyncThunk(
  'tasks/updateTaskStatus',
  async ({ taskId, status }, { rejectWithValue }) => {
    try {
      const response = await axiosInstance.put(
        '/api/pagewise/tasks/status',
        { taskId, status },
        { withCredentials: true }
      );
      
      if (response.status === 200) {
        // The server recomputes the headline for the new open-task set.
        const financialSummary = response.data?.data?.financialSummary ?? null;
        return { taskId, status, financialSummary };
      } else {
        return rejectWithValue('Failed to update task status');
      }
    } catch (error) {
      return rejectWithValue(error.response?.data?.message || 'Failed to update task status');
    }
  }
);

const initialState = {
  tasks: [],
  groups: [],
  financialSummary: null,
  // requestId of the newest status change: only its reply may set the headline, so a
  // slow earlier reply cannot overwrite a newer total.
  latestStatusRequestId: null,
  taskRenewalDate: null,
  // Accounts on the daily reconcile path have no weekly renewal; this is when their
  // tasks were last checked.
  lastReconciledAt: null,
  // Amazon's verdict on the account, so the page says "account at risk" only when Amazon does.
  accountHealth: null,
  loading: false,
  error: null,
  lastFetched: null,
  completedTasks: [], // Track completed task IDs as array (Sets aren't serializable)
  // Server counts of open tasks, used by the badges until the list itself is loaded.
  counts: { open: 0, byCategory: {}, loading: false, lastFetched: null },
  // The Tasks page, a page at a time: the overview for the current filters and the rows of
  // Everything else loaded so far. `key` names the marketplace and filters they belong to.
  page: {
    key: null,
    overview: null,
    rows: [],
    hasMore: false,
    nextOffset: 0,
    loading: false,
    rowsLoading: false,
    error: null,
    lastFetched: null,
    // Set by a tick: the page refetches the overview shortly after (several ticks, one refetch).
    staleAt: null,
  },
};

const DONE_STATUSES = ['completed', 'resolved'];

/** Every loaded row of the Tasks page (highlighted and Everything else). */
const pageRowsOf = (page) => [
  ...(page?.overview?.buckets?.highImpact || []),
  ...(page?.overview?.buckets?.quickWins || []),
  ...(page?.rows || []),
];

/**
 * A status change on the Tasks page: the row, the counts and the badges follow at once; the
 * buckets and figures are refetched shortly after (staleAt).
 */
function applyPageStatus(state, taskId, status) {
  const page = state.page;
  if (!page) return;
  const rows = pageRowsOf(page).filter((t) => t.taskId === taskId);
  if (rows.length === 0) return;
  const wasDone = DONE_STATUSES.includes(rows[0].status);
  const isDone = DONE_STATUSES.includes(status);
  for (const row of rows) {
    row.status = status;
    row.stillDetected = false;
  }
  if (wasDone !== isDone) {
    const delta = isDone ? -1 : 1;
    const category = rows[0].errorCategory;
    const counts = page.overview?.counts;
    if (counts) {
      counts.open = Math.max(0, (counts.open || 0) + delta);
      if (category && counts.openByCategory) counts.openByCategory[category] = Math.max(0, (counts.openByCategory[category] || 0) + delta);
    }
    if (state.counts?.lastFetched) {
      state.counts.open = Math.max(0, (state.counts.open || 0) + delta);
      if (category) state.counts.byCategory = { ...state.counts.byCategory, [category]: Math.max(0, (state.counts.byCategory?.[category] || 0) + delta) };
    }
  }
  page.staleAt = Date.now();
}

const TasksSlice = createSlice({
  name: 'tasks',
  initialState,
  reducers: {
    setCompletedTasks: (state, action) => {
      state.completedTasks = Array.isArray(action.payload) ? action.payload : [...action.payload];
    },
    
    toggleTaskStatusLocal: (state, action) => {
      const { taskId } = action.payload;
      const index = state.completedTasks.indexOf(taskId);
      
      if (index > -1) {
        state.completedTasks.splice(index, 1);
      } else {
        state.completedTasks.push(taskId);
      }
      // The Tasks page: done on the server already (an approved change, a confirmation).
      const row = pageRowsOf(state.page).find((t) => t.taskId === taskId);
      if (row) applyPageStatus(state, taskId, DONE_STATUSES.includes(row.status) ? 'pending' : 'completed');
    },
    
    clearTasks: (state) => {
      state.tasks = [];
      state.completedTasks = [];
      state.error = null;
      state.lastFetched = null;
      state.counts = { open: 0, byCategory: {}, loading: false, lastFetched: null };
      state.page = { ...initialState.page };
    }
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTaskOverview.pending, (state, action) => {
        const key = action.meta.key;
        // A quiet refetch (after a tick) keeps the page on screen; a new filter shows loading.
        if (!action.meta.arg?.quiet || state.page.key !== key) {
          state.page.loading = true;
          state.page.error = null;
        }
        state.page.pendingKey = key;
      })
      .addCase(fetchTaskOverview.fulfilled, (state, action) => {
        const { key, overview, quiet } = action.payload;
        if (key !== state.page.pendingKey) return; // a reply for older filters
        const sameView = state.page.key === key;
        state.page.key = key;
        state.page.overview = overview;
        state.page.loading = false;
        state.page.error = null;
        state.page.lastFetched = Date.now();
        state.page.staleAt = null;
        if (!(quiet && sameView)) {
          state.page.rows = [];
          state.page.hasMore = (overview.buckets?.everythingElseCount || 0) > 0;
          state.page.nextOffset = 0;
        }
        // The sidebar badges, from the same numbers.
        state.counts = { open: overview.counts?.open || 0, byCategory: overview.counts?.openByCategory || {}, loading: false, lastFetched: Date.now() };
      })
      .addCase(fetchTaskOverview.rejected, (state, action) => {
        if (action.payload?.key && action.payload.key !== state.page.pendingKey) return;
        state.page.loading = false;
        state.page.error = action.payload?.message || 'Failed to fetch tasks';
      })
      .addCase(fetchTaskRows.pending, (state) => {
        state.page.rowsLoading = true;
      })
      .addCase(fetchTaskRows.fulfilled, (state, action) => {
        state.page.rowsLoading = false;
        const { key, reset, tasks, hasMore, nextOffset } = action.payload;
        if (key !== state.page.key) return;
        const have = reset ? [] : state.page.rows;
        const seen = new Set(have.map((t) => t.taskId));
        state.page.rows = have.concat(tasks.filter((t) => !seen.has(t.taskId)));
        state.page.hasMore = hasMore;
        state.page.nextOffset = nextOffset;
      })
      .addCase(fetchTaskRows.rejected, (state) => {
        state.page.rowsLoading = false;
      })
      .addCase(fetchTaskCounts.pending, (state) => {
        state.counts.loading = true;
      })
      .addCase(fetchTaskCounts.fulfilled, (state, action) => {
        state.counts = { ...action.payload, loading: false, lastFetched: Date.now() };
      })
      .addCase(fetchTaskCounts.rejected, (state) => {
        // Not retried in a loop: the badge shows its fallback until the next session/marketplace.
        state.counts.loading = false;
        state.counts.lastFetched = Date.now();
      });

    // Fetch tasks
    builder
      .addCase(fetchTasks.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchTasks.fulfilled, (state, action) => {
        state.loading = false;
        const { tasks = [], groups = [], financialSummary = null, taskRenewalDate = null, lastReconciledAt = null, accountHealth = null } = action.payload;
        state.tasks = tasks;
        state.groups = groups;
        state.financialSummary = financialSummary;
        state.taskRenewalDate = taskRenewalDate;
        state.lastReconciledAt = lastReconciledAt;
        state.accountHealth = accountHealth;
        state.lastFetched = Date.now();
        state.error = null;
        
        // Initialize completedTasks based on task status. `resolved` (the issue
        // stopped being detected on its own) counts as done everywhere the seller
        // sees progress, but only the server ever sets it.
        const completedTaskIds = [];
        tasks.forEach(task => {
          if (task.status === 'completed' || task.status === 'resolved') {
            completedTaskIds.push(task.taskId);
          }
        });
        state.completedTasks = completedTaskIds;
      })
      .addCase(fetchTasks.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      });
    
    // Update task status
    builder
      .addCase(updateTaskStatus.pending, (state, action) => {
        // Optimistic update - no loading state needed
        state.latestStatusRequestId = action.meta?.requestId ?? null;
      })
      .addCase(updateTaskStatus.fulfilled, (state, action) => {
        const { taskId, status } = action.payload;
        const index = state.completedTasks.indexOf(taskId);
        
        if (status === 'completed') {
          if (index === -1) {
            state.completedTasks.push(taskId);
          }
        } else {
          if (index > -1) {
            state.completedTasks.splice(index, 1);
          }
        }
        
        // Update task status in tasks array
        const task = state.tasks.find(t => t.taskId === taskId);
        if (task) {
          task.status = status;
          // The server clears this on any seller action (CreateTasksService.updateTaskStatus).
          task.stillDetected = false;
        }
        applyPageStatus(state, taskId, status);

        // The de-duplicated headline the server computed after this change. Clearing it
        // instead made the page fall back to the raw task sum, so ticking a task off
        // raised the headline. Only the newest request's reply is applied.
        if (action.meta?.requestId === state.latestStatusRequestId && action.payload?.financialSummary) {
          state.financialSummary = action.payload.financialSummary;
        }
      })
      .addCase(updateTaskStatus.rejected, (state, action) => {
        // Revert optimistic update on error
        state.error = action.payload;
      });
  }
});

export const { setCompletedTasks, toggleTaskStatusLocal, clearTasks } = TasksSlice.actions;

/**
 * Tasks the seller still has to do - the ONE definition behind the sidebar badge and the Tasks
 * page: not completed by the seller and not resolved by the system (the issue stopped being
 * detected). `completedTasks` holds both kinds of id, see fetchTasks.fulfilled.
 */
const selectTaskList = (state) => state.tasks?.tasks;
const selectCompletedIds = (state) => state.tasks?.completedTasks;
const selectListLoaded = (state) => Boolean(state.tasks?.lastFetched);
const selectCounts = (state) => state.tasks?.counts;
export const selectOpenTasksCount = createSelector(
  [selectTaskList, selectCompletedIds, selectListLoaded, selectCounts],
  // The list (with the seller's ticks) once loaded; the server count before that.
  (tasks, completedIds, listLoaded, counts) => (listLoaded
    ? openTasksOf(Array.isArray(tasks) ? tasks : [], new Set(completedIds || [])).length
    : Number(counts?.open) || 0)
);
/** True once either the list or the server counts are in, so a badge can trust the number. */
export const selectTaskCountsReady = (state) => Boolean(state.tasks?.lastFetched || state.tasks?.counts?.lastFetched);
export default TasksSlice.reducer;


/** Open tasks of ONE category (e.g. 'account' for the sidebar Account Issues badge). */
const categoryOf = (_state, category) => category;
export const selectOpenTasksCountByCategory = createSelector(
  [selectTaskList, selectCompletedIds, categoryOf, selectListLoaded, selectCounts],
  (tasks, completedIds, category, listLoaded, counts) => (listLoaded
    ? openTasksOf(
      (Array.isArray(tasks) ? tasks : []).filter((t) => t?.errorCategory === category),
      new Set(completedIds || [])
    ).length
    : Number(counts?.byCategory?.[category]) || 0)
);
