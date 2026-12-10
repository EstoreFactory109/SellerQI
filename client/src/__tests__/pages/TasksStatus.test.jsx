/**
 * Task statuses the server sets on its own (task reconcile):
 *   resolved       — the issue stopped being detected; counts as done, not toggleable
 *   stillDetected  — the seller marked it done over a week ago, but the data still shows it
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';
import Tasks from '../../Pages/Tools/Tasks.jsx';
import tasksReducer from '../../redux/slices/TasksSlice.js';
import { seedTasksState } from '../helpers/seedTasksPage.js';

vi.mock('../../redux/slices/TasksSlice.js', async () => {
  const actual = await vi.importActual('../../redux/slices/TasksSlice.js');
  return {
    ...actual,
    fetchTasks: () => ({ type: 'tasks/fetchTasks/noop' }),
    fetchTaskOverview: () => ({ type: 'tasks/fetchTaskOverview/noop' }),
    fetchTaskRows: () => ({ type: 'tasks/fetchTaskRows/noop' }),
    updateTaskStatus: () => ({ type: 'tasks/updateTaskStatus/noop' }),
  };
});

const makeTask = (over = {}) => ({
  productName: 'Product',
  asin: 'B000',
  errorCategory: 'ranking',
  errorType: 'titleresult_char_limit',
  error: 'Some error text',
  solution: 'Some solution text',
  status: 'pending',
  amount: 0,
  effortMinutes: 5,
  impactWeight: 50,
  isQuickWin: true,
  ...over,
});

const TASKS = [
  makeTask({ taskId: 't-open', asin: 'B001', error: 'Open issue' }),
  makeTask({ taskId: 't-resolved', asin: 'B002', error: 'Gone issue', status: 'resolved' }),
  makeTask({ taskId: 't-still', asin: 'B003', error: 'Still there', stillDetected: true }),
];

// Seed through the real reducer, so the resolved -> completedTasks rule is exercised.
const seededTasksState = () => tasksReducer(undefined, {
  type: 'tasks/fetchTasks/fulfilled',
  payload: { tasks: TASKS, groups: [], taskRenewalDate: null },
});

const renderTasks = (route = '/') => {
  const store = configureStore({
    preloadedState: { tasks: seedTasksState(TASKS, { route }) },
    reducer: {
      tasks: tasksReducer,
      currency: () => ({ currency: '$' }),
      Auth: () => ({ user: { _id: 'u1' } }),
      Dashboard: () => ({ DashBoardInfo: { TotalProduct: [] } }),
      pageData: () => ({}),
    },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[route]}><Tasks /></MemoryRouter>
    </Provider>
  );
};

describe('TasksSlice', () => {
  it('counts server-resolved tasks as done', () => {
    expect(seededTasksState().completedTasks).toEqual(['t-resolved']);
  });

  it('clears stillDetected once the seller acts on the task', () => {
    const state = tasksReducer(seededTasksState(), {
      type: 'tasks/updateTaskStatus/fulfilled',
      payload: { taskId: 't-still', status: 'completed' },
    });
    expect(state.tasks.find(t => t.taskId === 't-still').stillDetected).toBe(false);
    expect(state.completedTasks).toContain('t-still');
  });
});

describe('Tasks page - server-set statuses', () => {
  it('labels a resolved task "Resolved automatically" and disables its checkbox', () => {
    renderTasks('/?status=all');
    // Done tasks are never highlighted, so the resolved one sits in the collapsed bucket.
    fireEvent.click(screen.getByText('Everything else').closest('button'));
    const badge = screen.getByText('Resolved automatically');
    expect(badge).toHaveAttribute('title', 'Our latest data no longer shows this issue.');

    const toggle = screen.getByTitle('Resolved automatically — this issue is no longer detected');
    expect(toggle).toBeDisabled();
  });

  it('labels a reopened task "Still detected" and explains why', () => {
    renderTasks();
    const badge = screen.getByText('Still detected');
    expect(badge.getAttribute('title')).toMatch(/marked this done over a week ago/);
  });

  it('labels an ordinary open task "Pending"', () => {
    renderTasks();
    expect(screen.getAllByText('Pending').length).toBeGreaterThan(0);
  });
});

describe('TasksSlice - the paged Tasks page', () => {
  const tick = (state, taskId, status) => tasksReducer(state, {
    type: 'tasks/updateTaskStatus/fulfilled',
    payload: { taskId, status },
    meta: { requestId: 'r1' },
  });

  it('a tick updates the row, the counts and the badges at once, and asks for a refetch', () => {
    const seeded = seedTasksState(TASKS);
    expect(seeded.counts.open).toBe(2);
    const state = tick(seeded, 't-open', 'completed');
    const row = [...state.page.overview.buckets.highImpact, ...state.page.overview.buckets.quickWins, ...state.page.rows].find((t) => t.taskId === 't-open');
    expect(row.status).toBe('completed');
    expect(state.page.overview.counts.open).toBe(1);
    expect(state.counts.open).toBe(1);
    expect(state.counts.byCategory.ranking).toBe(1);
    expect(state.page.staleAt).toBeTruthy();
  });

  it('a reply for older filters is dropped', () => {
    const seeded = seedTasksState(TASKS);
    const pending = tasksReducer(seeded, { type: 'tasks/fetchTaskOverview/pending', meta: { key: 'new', arg: {} } });
    const stale = tasksReducer(pending, {
      type: 'tasks/fetchTaskOverview/fulfilled',
      payload: { key: 'old', overview: { counts: { open: 99 }, buckets: {} } },
    });
    expect(stale.page.overview).toBe(pending.page.overview);
  });

  it('a quiet refetch after a tick keeps the loaded rows; a new filter starts them again', () => {
    const seeded = { ...seedTasksState(TASKS), page: { ...seedTasksState(TASKS).page, rows: [{ taskId: 'x' }] } };
    const key = seeded.page.key;
    const quiet = tasksReducer(
      tasksReducer(seeded, { type: 'tasks/fetchTaskOverview/pending', meta: { key, arg: { quiet: true } } }),
      { type: 'tasks/fetchTaskOverview/fulfilled', payload: { key, quiet: true, overview: seeded.page.overview } }
    );
    expect(quiet.page.rows).toHaveLength(1);
    const fresh = tasksReducer(
      tasksReducer(seeded, { type: 'tasks/fetchTaskOverview/pending', meta: { key: 'other', arg: {} } }),
      { type: 'tasks/fetchTaskOverview/fulfilled', payload: { key: 'other', overview: seeded.page.overview } }
    );
    expect(fresh.page.rows).toHaveLength(0);
  });

  it('"Show more" appends the next page without repeating a row', () => {
    const seeded = seedTasksState(TASKS);
    const state = tasksReducer(seeded, {
      type: 'tasks/fetchTaskRows/fulfilled',
      payload: { key: seeded.page.key, reset: false, tasks: [...seeded.page.rows, { taskId: 'next' }], hasMore: false, nextOffset: 9 },
    });
    expect(state.page.rows.map((t) => t.taskId)).toEqual([...seeded.page.rows.map((t) => t.taskId), 'next']);
    expect(state.page.hasMore).toBe(false);
  });
});
