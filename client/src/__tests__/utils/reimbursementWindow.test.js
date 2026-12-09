/** "Money Amazon Owes You" for the Dashboard's window. */
import { describe, it, expect } from 'vitest';
import { computeReimbursementBreakdown } from '../../utils/reimbursementWindow.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const item = (date, amount) => ({ date, expectedAmount: amount });
const RAW = {
  feeProtector: { backendShipmentItems: { totalExpectedAmount: 40 } },
  backendLostInventory: { data: [item('2026-11-20', 10), item('2026-10-05', 100), item('11/2026', 7), item('', 3), item('2026-11-25', 0)] },
  backendDamagedInventory: { data: [item('2026-11-12', 5), item('not a date', 2)] },
  backendDisposedInventory: { data: [item('2026-09-01', 50)] },
};
const part = (b, label) => b.parts.find((p) => p.label.startsWith(label)).amount;

describe('computeReimbursementBreakdown', () => {
  it('default window = last 30 days from now, as before (undated and unparseable dates count)', () => {
    const b = computeReimbursementBreakdown(RAW, { calendarMode: 'default', startDate: '2026-11-01', endDate: '2026-11-30', now: NOW });
    expect(part(b, 'lost')).toBe(10 + 7 + 3);
    expect(part(b, 'damaged')).toBe(5 + 2);
    expect(part(b, 'disposed')).toBe(0);
    expect(b.total).toBe(40 + 20 + 7);
  });

  it('a picked range counts only items dated inside it (month-only dates when the month overlaps)', () => {
    const b = computeReimbursementBreakdown(RAW, { calendarMode: 'custom', startDate: '2026-10-01', endDate: '2026-10-31', now: NOW });
    expect(part(b, 'lost')).toBe(100 + 3);
    expect(part(b, 'damaged')).toBe(2);
    expect(part(b, 'disposed')).toBe(0);
  });

  it('a range reaching past 30 days includes the older items', () => {
    const b = computeReimbursementBreakdown(RAW, { calendarMode: 'custom', startDate: '2026-08-20', endDate: '2026-09-30', now: NOW });
    expect(part(b, 'disposed')).toBe(50);
    expect(part(b, 'lost')).toBe(3);
  });

  it('range edges are inclusive', () => {
    const b = computeReimbursementBreakdown(RAW, { calendarMode: 'last7', startDate: '2026-11-20', endDate: '2026-11-20', now: NOW });
    expect(part(b, 'lost')).toBe(10 + 7 + 3); // 20 Nov, the Nov month-only item, the undated one
  });

  it('shipment discrepancies stay all-time for any window, and are labelled so for a picked range', () => {
    const picked = computeReimbursementBreakdown(RAW, { calendarMode: 'custom', startDate: '2026-01-01', endDate: '2026-01-02', now: NOW });
    expect(part(picked, 'shipment')).toBe(40);
    expect(picked.parts[0].label).toBe('shipment discrepancies (all time)');
    expect(computeReimbursementBreakdown(RAW, { now: NOW }).parts[0].label).toBe('shipment discrepancies');
  });

  it('refunds never returned are open cases: counted in any window, the same total the page shows', () => {
    const raw = { ...RAW, refundsNotReturned: { data: [], count: 2, totalExpectedAmount: 84.6 } };
    const byDefault = computeReimbursementBreakdown(raw, { now: NOW });
    const picked = computeReimbursementBreakdown(raw, { calendarMode: 'custom', startDate: '2026-01-01', endDate: '2026-01-02', now: NOW });
    expect(part(byDefault, 'refunds')).toBe(84.6);
    expect(part(picked, 'refunds')).toBe(84.6);
    expect(byDefault.total).toBeCloseTo(40 + 20 + 7 + 84.6);
  });

  it('no data', () => {
    expect(computeReimbursementBreakdown(null)).toEqual({ total: 0, parts: [] });
  });
});
