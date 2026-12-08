import { describe, it, expect } from 'vitest';
import { feesAtRiskTaskMatches } from '../../utils/feesAtRiskTasks.js';

const T = (o) => ({ taskId: `t${Math.random()}`, status: 'pending', errorCategory: 'inventory', asin: 'B0AAA', ...o });
const FEES = {
  agedSurcharge: { amount: 90.12, items: [{ asin: 'B0AAA', amount: 20 }, { asin: 'B0BBB', amount: 11.58 }, { asin: 'B0SMALL', amount: 58.54 }] },
  lowInventoryFee: { products: 1, asins: ['B0CCC'] },
  storageUtilization: { amount: 76.5 },
};

describe('feesAtRiskTaskMatches', () => {
  it('matches the aged-surcharge, storage and low-inventory-fee tasks behind the figure', () => {
    const a = T({ taskId: 'a', errorType: 'long_term_storage_fees', asin: 'b0aaa' });
    const b = T({ taskId: 'b', errorType: 'long_term_storage_fees', asin: 'B0BBB' });
    const s = T({ taskId: 's', errorType: 'storage_utilization_risk', asin: 'ACCOUNT' });
    const l = T({ taskId: 'l', errorType: 'low_inventory_fee_risk', asin: 'B0CCC' });
    const other = T({ taskId: 'o', errorType: 'weeks_of_cover', asin: 'B0AAA' });
    const r = feesAtRiskTaskMatches([a, b, s, l, other], [], FEES);
    expect([...r.matches.keys()].sort()).toEqual(['a', 'b', 'l', 's']);
    expect(r.matches.get('a')).toEqual({ kind: 'aged', amount: 20 });
    expect(r.taskAmount).toBe(108.08);
  });

  it('says how much of the figure has no task (amounts under the task threshold)', () => {
    const r = feesAtRiskTaskMatches([T({ taskId: 'a', errorType: 'long_term_storage_fees' }), T({ taskId: 's', errorType: 'storage_utilization_risk' })], [], FEES);
    expect(r.total).toBe(166.62);
    expect(r.taskAmount).toBe(96.5);
    expect(r.noTaskAmount).toBe(70.12);
  });

  it('ignores tasks that are done or resolved', () => {
    const done = T({ taskId: 'd', errorType: 'long_term_storage_fees' });
    const resolved = T({ taskId: 'r', errorType: 'long_term_storage_fees', status: 'resolved' });
    expect(feesAtRiskTaskMatches([done, resolved], ['d'], FEES).matches.size).toBe(0);
  });

  it('nothing without the payload', () => {
    expect(feesAtRiskTaskMatches([T({ errorType: 'long_term_storage_fees' })], [], null)).toMatchObject({ matches: new Map(), total: 0 });
  });
});

import fs from 'fs';
import path from 'path';
describe('wiring', () => {
  const dash = fs.readFileSync(path.resolve(__dirname, '../../Pages/Dashboard/Dashboard.jsx'), 'utf8');
  const tasks = fs.readFileSync(path.resolve(__dirname, '../../Pages/Tools/Tasks.jsx'), 'utf8');
  it('the Fees at Risk card opens a details modal instead of redirecting', () => {
    expect(dash).toMatch(/setFeesAtRiskModalOpen\(true\)/);
    expect(dash).toMatch(/Fees at Risk details/);
    expect(dash).toMatch(/Dollar rows total/);
    expect(dash).not.toMatch(/tasks\?category=inventory&highlight=fees/);
  });
  it('the Tasks page reads the same figure, narrows to the matching tasks and can be cleared', () => {
    // The server matches the tasks against the figure the card shows (feesAtRiskFromPlanning).
    const service = fs.readFileSync(path.resolve(__dirname, '../../../../server/Services/Calculations/TaskPageService.js'), 'utf8');
    expect(service).toMatch(/feesAtRiskFromPlanning/);
    expect(tasks).toMatch(/highlightFees,/);
    expect(tasks).toMatch(/feeBreakdown\.matches\.has\(item\.taskId\)/);
    expect(tasks).toMatch(/!feeHighlightActive && \(/);
    expect(tasks).toMatch(/feeHighlightActive \? 'in highlighted rows' : 'task impact'/);
    expect(tasks).toMatch(/next\.delete\('highlight'\)/);
  });
});
