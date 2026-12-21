/** Refunzo mode: SellerQI shows Refunzo's own findings, inside the same window as every card. */
import { describe, it, expect } from 'vitest';
import { computeReimbursementBreakdown, refunzoDaysTotal, refunzoTwelveMonths, REFUNZO_CATEGORIES } from '../../utils/reimbursementWindow.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const RAW = {
  source: 'refunzo',
  refunzo: { status: 'ok' },
  feeProtector: { backendShipmentItems: { days: { '2026-11-10': [100, 1, 100], '2026-08-01': [999, 1, 999] } } },
  backendLostInventory: { days: { '2026-11-20': [-20, 2, 30], '2026-11-30': [5, 1, 5] } },
  backendDamagedInventory: { days: {} },
  backendDisposedInventory: { days: { '2026-12-01': [7, 1, 7] } },
  backendMissingInventory: { days: { '2026-11-02': [12.345, 2, 12.345] } },
  backendUnderpaid: { days: { '2026-11-15': [3, 1, 3] } },
  refundsNotReturned: { totalExpectedAmount: 500 }, // never counted in Refunzo mode
};
const part = (b, key) => b.parts.find((p) => p.key === key);

describe('computeReimbursementBreakdown, Refunzo mode', () => {
  it('sums the claims Refunzo found on each day inside the window, shipments included; no refunds-not-returned', () => {
    const b = computeReimbursementBreakdown(RAW, { calendarMode: 'default', startDate: '2026-11-01', endDate: '2026-11-30', now: NOW });
    expect(b.source).toBe('refunzo');
    expect(b.parts.map((p) => p.key)).toEqual(['shipment', 'lost', 'damaged', 'disposed', 'missing', 'underpaid']);
    expect(part(b, 'shipment')).toMatchObject({ amount: 100, count: 1 });
    expect(part(b, 'lost')).toMatchObject({ amount: 35, count: 3 }); // claims money, not the negatives-included total
    expect(part(b, 'disposed').amount).toBe(0); // 1 Dec is outside the window
    expect(part(b, 'missing').amount).toBe(12.35);
    expect(b.total).toBe(150.35);
  });

  it('no dates known: the last 30 days, as every other card', () => {
    const b = computeReimbursementBreakdown(RAW, { now: NOW });
    expect(part(b, 'disposed').amount).toBe(7);
    expect(part(b, 'shipment').amount).toBe(100);
  });

  it('a picked range counts only its days', () => {
    const b = computeReimbursementBreakdown(RAW, { calendarMode: 'custom', startDate: '2026-08-01', endDate: '2026-08-01', now: NOW });
    expect(b.total).toBe(999);
  });

  it('carries the connection status for the card to explain an empty total', () => {
    const b = computeReimbursementBreakdown({ ...RAW, refunzo: { status: 'reconnect' }, feeProtector: {} }, { now: NOW });
    expect(b.status).toBe('reconnect');
  });

  it('refunzoDaysTotal ignores bad entries', () => {
    expect(refunzoDaysTotal({ days: { '2026-11-01': 'x', '2026-11-02': [1, 1, 2] } }, '2026-11-01', '2026-11-30')).toEqual({ amount: 2, count: 1 });
    expect(refunzoDaysTotal(null, 'a', 'z')).toEqual({ amount: 0, count: 0 });
    expect(REFUNZO_CATEGORIES).toHaveLength(6);
  });
});

describe('Refunzo mode: open balances (claims with no day)', () => {
  it('count in every window, on top of the dated claims', () => {
    const raw = { ...RAW, backendLostInventory: { days: { '2026-11-20': [5, 1, 5] }, open: [40, 2, 50] } };
    const nov = computeReimbursementBreakdown(raw, { calendarMode: 'custom', startDate: '2026-11-01', endDate: '2026-11-30', now: NOW });
    const aug = computeReimbursementBreakdown(raw, { calendarMode: 'custom', startDate: '2026-08-01', endDate: '2026-08-31', now: NOW });
    expect(part(nov, 'lost')).toMatchObject({ amount: 55, count: 3 });
    expect(part(aug, 'lost')).toMatchObject({ amount: 50, count: 2 });
  });
});

describe('refunzoTwelveMonths', () => {
  it('every category over the last 365 days, open balances included', () => {
    const raw = {
      source: 'refunzo',
      feeProtector: { backendShipmentItems: { days: { '2026-01-10': [40, 1, 40], '2025-11-01': [900, 1, 900] }, open: [0, 0, 0] } },
      backendLostInventory: { days: {}, open: [5, 1, 5] },
      backendUnderpaid: { days: { '2026-11-30': [-3, 1, 2] } },
    };
    expect(refunzoTwelveMonths(raw, NOW)).toBe(47);
    expect(refunzoTwelveMonths(null, NOW)).toBe(0);
  });
});
