/**
 * The Tasks page now gets its figures from the server's totals (GET /tasks/overview) instead
 * of summing every task in the browser. These pin that the totals give the same figures, and
 * that the other pages ask the server for their few tasks only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { summarizeUrgency, summarizeUrgencyFromTotals, openTasksOf, packageValue, packageValueFromAmounts } from '../../utils/taskUrgency.js';
import { buildTaskOverviewLocal, buildTaskListLocal } from '../../utils/taskPageLocal.js';
import { selectBuckets } from '../../utils/taskBuckets.js';

const task = (taskId, over = {}) => ({
  taskId, asin: `B0${taskId}`, productName: `Product ${taskId}`, errorCategory: 'profitability', errorType: 'negative_profit',
  error: `Issue ${taskId}`, status: 'pending', amount: 0, impactWeight: 85, effortMinutes: 15, isQuickWin: false, priorityLevel: 'P3', ...over,
});

const TASKS = [
  task('a', { amount: 120.5 }),
  task('b', { amount: 80, amountIsEstimated: true }),
  task('c', { errorCategory: 'conversion', errorType: 'no_buybox', amount: 300 }),
  task('d', { errorCategory: 'inventory', errorType: 'inbound_shortage', amount: 55 }),
  task('e', { errorCategory: 'inventory', errorType: 'stranded_inventory', capitalAmount: 900 }),
  task('f', { errorCategory: 'account', errorType: 'PolicyViolations', impactWeight: 90, priorityLevel: 'P1' }),
  task('g', { errorCategory: 'sponsoredAds', errorType: 'wasted_spend_keyword', amount: 12, isQuickWin: true, effortMinutes: 2 }),
  task('h', { amount: 999, status: 'completed' }),
  task('i', { amount: -4 }),
];
const GROUPS = [{ id: 'profitability:negative_profit', title: 'Products losing money' }];
const FINANCIAL = { potentialProfitImpact: 150, lostSalesAtRisk: 280, oneTimeRecoverable: 50 };

describe('summarizeUrgencyFromTotals', () => {
  it('gives the same figures as summing every open task', () => {
    const open = openTasksOf(TASKS, new Set(['h']));
    const totals = buildTaskOverviewLocal(TASKS).urgencyTotals;
    for (const fs2 of [null, FINANCIAL]) {
      const fromTasks = summarizeUrgency(open, GROUPS, fs2);
      const fromTotals = summarizeUrgencyFromTotals(totals, GROUPS, fs2);
      expect(fromTotals).toEqual(fromTasks);
    }
  });

  it('is empty-safe', () => {
    expect(summarizeUrgencyFromTotals(null).openCount).toBe(0);
  });
});

describe('packageValueFromAmounts', () => {
  it('equals packageValue over the tasks', () => {
    const open = openTasksOf(TASKS, new Set(['h']));
    const { topAmounts } = buildTaskOverviewLocal(TASKS).urgencyTotals;
    for (const n of [1, 2, 3, 30]) expect(packageValueFromAmounts(topAmounts, n)).toEqual(packageValue(open, n));
  });
});

describe('the local overview and list (demo, tests)', () => {
  it('buckets like the page did, and Everything else pages through the rest in order', () => {
    const ov = buildTaskOverviewLocal(TASKS);
    const expected = selectBuckets(TASKS, { completedTaskIds: new Set(['h']) });
    expect(ov.buckets.highImpact.map((t) => t.taskId)).toEqual(expected.highImpact.map((t) => t.taskId));
    expect(ov.buckets.everythingElseCount).toBe(expected.everythingElse.length);
    const exclude = [...ov.buckets.highImpact, ...ov.buckets.quickWins].map((t) => t.taskId).join(',');
    const first = buildTaskListLocal(TASKS, { exclude, limit: 1 });
    const second = buildTaskListLocal(TASKS, { exclude, limit: 1, offset: first.nextOffset });
    expect([...first.tasks, ...second.tasks].map((t) => t.taskId)).toEqual(expected.everythingElse.slice(0, 2).map((t) => t.taskId));
  });

  it('counts open tasks per category for the badges, and every task per category for the pills', () => {
    const ov = buildTaskOverviewLocal(TASKS);
    expect(ov.counts.openByCategory.profitability).toBe(3);
    expect(ov.counts.byCategory.profitability).toBe(4);
    expect(ov.counts.total).toBe(TASKS.length);
  });
});

describe('other pages ask for their own tasks only', () => {
  const read = (p) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');
  it('Account and the product page use /tasks/list, never the full list', () => {
    for (const p of ['Components/Issues_pages/Account.jsx', 'Pages/Products/ProductDetails.jsx']) {
      const src = read(p);
      expect(src).toMatch(/useTaskList\(/);
      expect(src).not.toMatch(/fetchTasks\(/);
    }
  });
});

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => get(...a) } }));

describe('useTaskList', () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { data: { tasks: [{ taskId: 'x', errorIdx: 0 }], texts: ['Hello'] } } });
  });
  it('asks with strict filters, so a product with no tasks never gets the whole list', async () => {
    const { default: useTaskList } = await import('../../hooks/useTaskList.js');
    const store = configureStore({ reducer: { marketplace: () => ({ selected: { country: 'US', region: 'NA' } }) } });
    const wrapper = ({ children }) => React.createElement(Provider, { store }, children);
    const { result } = renderHook(() => useTaskList({ asin: 'B0X', status: 'pending' }), { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(get).toHaveBeenCalledWith('/api/pagewise/tasks/list', expect.objectContaining({
      params: { asin: 'B0X', status: 'pending', strict: '1', limit: 200 },
    }));
    expect(result.current.tasks[0].error).toBe('Hello');
  });
});
