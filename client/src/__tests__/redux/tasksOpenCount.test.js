import { describe, it, expect } from 'vitest';
import { selectOpenTasksCount } from '../../redux/slices/TasksSlice.js';

// A loaded list (lastFetched set): the badges count from it, with the seller's ticks.
const state = (tasks, completedTasks = []) => ({ tasks: { tasks, completedTasks, lastFetched: 1 } });

describe('Tasks badge count (selectOpenTasksCount)', () => {
  it('counts pending tasks only: resolved and completed ones are not pending', () => {
    const tasks = [
      { taskId: 'a', status: 'pending' }, { taskId: 'b', status: 'pending' }, { taskId: 'c', status: 'in_progress' },
      { taskId: 'r1', status: 'resolved' }, { taskId: 'r2', status: 'resolved' },
      { taskId: 'd', status: 'completed' },
    ];
    // fetchTasks puts completed and resolved ids in completedTasks
    expect(selectOpenTasksCount(state(tasks, ['r1', 'r2', 'd']))).toBe(3);
  });

  it('a resolved task is not counted even if its id is missing from completedTasks', () => {
    expect(selectOpenTasksCount(state([{ taskId: 'r', status: 'resolved' }, { taskId: 'p', status: 'pending' }], []))).toBe(1);
  });

  it('a task ticked just now drops out before any refetch', () => {
    const tasks = [{ taskId: 'a', status: 'pending' }, { taskId: 'b', status: 'pending' }];
    expect(selectOpenTasksCount(state(tasks, []))).toBe(2);
    expect(selectOpenTasksCount(state(tasks, ['a']))).toBe(1);
  });

  it('is 0 before the tasks have loaded', () => {
    expect(selectOpenTasksCount({})).toBe(0);
    expect(selectOpenTasksCount(state([]))).toBe(0);
  });
});

import { selectOpenTasksCountByCategory } from '../../redux/slices/TasksSlice.js';
describe('Account Issues badge (selectOpenTasksCountByCategory)', () => {
  const tasks = [
    { taskId: 'a', status: 'pending', errorCategory: 'account' },
    { taskId: 'b', status: 'resolved', errorCategory: 'account' },
    { taskId: 'c', status: 'pending', errorCategory: 'inventory' },
    { taskId: 'd', status: 'pending', errorCategory: 'account' },
  ];
  it('counts only open tasks of that category', () => {
    expect(selectOpenTasksCountByCategory(state(tasks, ['b']), 'account')).toBe(2);
    expect(selectOpenTasksCountByCategory(state(tasks, ['b', 'd']), 'account')).toBe(1);
    expect(selectOpenTasksCountByCategory(state(tasks, ['b']), 'inventory')).toBe(1);
  });
  it('is 0 before the tasks load', () => {
    expect(selectOpenTasksCountByCategory({}, 'account')).toBe(0);
  });
});

import { configureStore } from '@reduxjs/toolkit';
import { vi, beforeEach } from 'vitest';
import tasksReducer, { fetchTaskCounts, fetchTasks, selectTaskCountsReady, clearTasks } from '../../redux/slices/TasksSlice.js';
import axiosInstance from '../../config/axios.config.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn(), put: vi.fn() } }));

describe('badges before the list is loaded: the server counts (no task list download)', () => {
  const makeStore = () => configureStore({ reducer: { tasks: tasksReducer } });
  beforeEach(() => axiosInstance.get.mockReset());

  it('uses /tasks/counts for the total and per category', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { open: 25734, byCategory: { account: 3, inventory: 25731 } } } });
    const store = makeStore();
    expect(selectTaskCountsReady(store.getState())).toBe(false);
    await store.dispatch(fetchTaskCounts());
    expect(axiosInstance.get).toHaveBeenCalledWith('/api/pagewise/tasks/counts', expect.anything());
    const s = store.getState();
    expect(selectTaskCountsReady(s)).toBe(true);
    expect(selectOpenTasksCount(s)).toBe(25734);
    expect(selectOpenTasksCountByCategory(s, 'account')).toBe(3);
    expect(selectOpenTasksCountByCategory(s, 'conversion')).toBe(0);
  });

  it('asks once: not again when counted already, nor when the list is loaded', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { open: 1, byCategory: {} } } });
    const store = makeStore();
    await Promise.all([store.dispatch(fetchTaskCounts()), store.dispatch(fetchTaskCounts())]);
    await store.dispatch(fetchTaskCounts());
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
  });

  it('once the list is loaded the badges count from it (a tick shows at once)', async () => {
    axiosInstance.get.mockResolvedValueOnce({ data: { data: { open: 9, byCategory: { account: 9 } } } });
    const store = makeStore();
    await store.dispatch(fetchTaskCounts());
    axiosInstance.get.mockResolvedValueOnce({ status: 200, data: { data: { tasks: [{ taskId: 'a', status: 'pending', errorCategory: 'account' }] } } });
    await store.dispatch(fetchTasks());
    expect(selectOpenTasksCount(store.getState())).toBe(1);
  });

  it('a marketplace switch clears the counts so they are asked again', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { open: 4, byCategory: {} } } });
    const store = makeStore();
    await store.dispatch(fetchTaskCounts());
    store.dispatch(clearTasks());
    expect(selectTaskCountsReady(store.getState())).toBe(false);
    await store.dispatch(fetchTaskCounts());
    expect(axiosInstance.get).toHaveBeenCalledTimes(2);
  });

  it('two callers asking for the full list at once share one request', async () => {
    let resolve;
    axiosInstance.get.mockReturnValue(new Promise((r) => { resolve = r; }));
    const store = makeStore();
    const a = store.dispatch(fetchTasks());
    const b = store.dispatch(fetchTasks());
    resolve({ status: 200, data: { data: { tasks: [] } } });
    await Promise.all([a, b]);
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
  });
});
