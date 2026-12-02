/**
 * Gross Profit's ad spend is the ads summary for EXACTLY the finance window on screen — also for a
 * range reaching past the last 30 days — else the finance data's own ad charges for that window,
 * never another window's figure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';

const mockAxiosGet = vi.fn();
vi.mock('axios', () => ({
  default: { get: (...a) => mockAxiosGet(...a), create: () => ({ get: vi.fn(), post: vi.fn() }) },
}));
vi.mock('../../config/axios.config', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

const state = {};
const dispatched = [];
vi.mock('react-redux', () => ({
  useSelector: (fn) => { try { return fn(state); } catch { return undefined; } },
  useDispatch: () => (action) => { dispatched.push(action); return action; },
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

import TotalSales from '../../Components/Dashboard/SamePageComponents/TotalSales.jsx';

const FINANCE = {
  totals: {
    productSales: 1000, units: 10, fbaFulfillmentFee: 0, referralCommission: 0, refundedAmount: 0,
    adsSpend: 10, otherExpenses: 0, otherExpensesBreakdown: [],
  },
  asinWise: [], overhead: [], metadata: { hasFinanceData: true, totalDays: 60 },
};

const setup = ({ start, end, summary, rangeKey, error = null }) => {
  Object.assign(state, {
    Dashboard: { DashBoardInfo: { calendarMode: 'custom', startDate: start, endDate: end } },
    currency: { currency: '$' },
    cogs: { cogsValues: {} },
    ppcCampaignAnalysis: { summary: { data: summary, loading: false, error, lastRangeKey: rangeKey } },
  });
  mockAxiosGet.mockImplementation((rawUrl) => {
    const url = String(rawUrl || '');
    if (url.includes('/api/finance-dashboard/date-range')) return Promise.resolve({ data: { data: { startDate: start, endDate: end } } });
    if (url.includes('/api/finance-dashboard')) return Promise.resolve({ data: { data: FINANCE } });
    return Promise.resolve({ data: {} });
  });
};

const settle = async () => {
  const cb = vi.fn();
  render(<TotalSales onGrossProfitChange={cb} />);
  await waitFor(() => {
    const last = cb.mock.calls.at(-1)?.[0];
    expect(last?.loading).toBe(false);
    expect(last?.hasFinanceData).toBe(true);
  });
  return cb.mock.calls.at(-1)[0];
};

beforeEach(() => { mockAxiosGet.mockReset(); dispatched.length = 0; });

describe('Gross Profit ad spend window', () => {
  it('uses the ads summary for a range reaching past 30 days', async () => {
    setup({ start: '2026-09-01', end: '2026-11-30', summary: { spend: 250, sales: 900 }, rangeKey: '2026-09-01__2026-11-30' });
    const gp = await settle();
    expect(gp.grossProfitRaw).toBe(1000 - 250);
  });

  it('with no ads spend in the window, uses the finance data\'s ad charges for that window', async () => {
    setup({ start: '2026-09-01', end: '2026-11-30', summary: { spend: 0, sales: 0 }, rangeKey: '2026-09-01__2026-11-30' });
    expect((await settle()).grossProfitRaw).toBe(1000 - 10);
  });

  it('a summary for another window is never used (failed fetch): finance ad charges', async () => {
    setup({ start: '2026-09-01', end: '2026-11-30', summary: { spend: 999, sales: 1 }, rangeKey: '2026-11-01__2026-11-30', error: 'boom' });
    expect((await settle()).grossProfitRaw).toBe(1000 - 10);
  });

  it('asks for the summary of its own window when the stored one is for another', async () => {
    setup({ start: '2026-09-01', end: '2026-11-30', summary: { spend: 999, sales: 1 }, rangeKey: '2026-11-01__2026-11-30' });
    render(<TotalSales />);
    await waitFor(() => expect(dispatched.length).toBeGreaterThan(0));
    expect(mockAxiosGet).toHaveBeenCalled();
  });
});
