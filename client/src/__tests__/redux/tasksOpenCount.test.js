import { describe, it, expect } from 'vitest';
import { selectOpenTasksCount } from '../../redux/slices/TasksSlice.js';

const state = (tasks, completedTasks = []) => ({ tasks: { tasks, completedTasks } });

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
