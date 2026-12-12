/**
 * The Reimbursement page names the dates it counts, the same dates the top bar shows, even when it is opened
 * before the Dashboard: lost / damaged / disposed items are counted over the Dashboard's window, a picked
 * range stays exactly as picked, and with no dates known it falls back to the last 30 days.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';

const mocks = vi.hoisted(() => ({ summary: null, get: null }));
vi.mock('../../hooks/usePageData', () => ({
  useReimbursementData: () => ({ data: { summary: mocks.summary, reimbursements: [] }, loading: false, error: null }),
}));
vi.mock('../../Components/Marketplace/MarketplaceSwitcher.jsx', () => ({ default: () => null }));
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => mocks.get(...a) } }));

import ReimbursementDashboard from '../../Pages/Dashboard/ReimbursementDashboard.jsx';
import { resetDashboardWindowCache } from '../../hooks/useDashboardWindow.js';
import { formatWindowLabel } from '../../utils/dateUtils.js';

const lostItem = (date, amount) => ({ date, expectedAmount: amount, asin: 'B0AAAAAAAA', sku: 'S', quantity: 1, productName: 'Item' });
const SUMMARY = {
  feeProtector: { backendShipmentItems: { data: [], count: 0, totalExpectedAmount: 0 } },
  backendLostInventory: { data: [lostItem('2026-11-08', 10), lostItem('2026-12-08', 20), lostItem('2026-10-01', 40)], totalExpectedAmount: 70 },
  backendDamagedInventory: { data: [], totalExpectedAmount: 0 },
  backendDisposedInventory: { data: [], totalExpectedAmount: 0 },
  refundsNotReturned: { count: 0, totalExpectedAmount: 0, data: [] },
};

const renderPage = (dashboardInfo) => {
  const store = configureStore({
    reducer: {
      currency: () => ({ currency: '$' }),
      Dashboard: () => ({ DashBoardInfo: dashboardInfo }),
      marketplace: () => ({ selected: { country: 'US', region: 'NA' } }),
    },
  });
  return render(<Provider store={store}><MemoryRouter><ReimbursementDashboard /></MemoryRouter></Provider>);
};

describe('Reimbursement page date window', () => {
  // The fixed windows below end 7-8 Dec 2026; a window counts as current only within 3 days of "today", so the
  // clock is held at 9 Dec 2026 (only Date is faked: the testing-library timers keep running).
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 9, 12, 0, 0), toFake: ['Date'] });
    resetDashboardWindowCache();
    mocks.summary = SUMMARY;
    mocks.get = vi.fn(() => Promise.resolve({ data: { data: { startDate: '2026-11-08', endDate: '2026-12-07' } } }));
  });
  afterEach(() => vi.useRealTimers());

  it('opened before the Dashboard: shows the Dashboard window dates and counts that window', async () => {
    renderPage({ calendarMode: 'default', startDate: null, endDate: null });
    expect(await screen.findByText(/Lost, damaged and disposed items: Nov 8, 2026 - Dec 7, 2026\./)).toBeTruthy();
    expect(mocks.get).toHaveBeenCalledWith('/api/finance-dashboard/date-range');
    // 8 Nov (10) is inside; 8 Dec (20) and 1 Oct (40) are outside -> $10.00 lost
    await waitFor(() => expect(screen.getAllByText('$10.00').length).toBeGreaterThan(0));
  });

  it('Dashboard already loaded: uses its dates and does not ask again', () => {
    renderPage({ calendarMode: 'default', startDate: '2026-11-09', endDate: '2026-12-08' });
    expect(screen.getByText(/Lost, damaged and disposed items: Nov 9, 2026 - Dec 8, 2026\./)).toBeTruthy();
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('a picked range is counted and named exactly as picked', () => {
    renderPage({ calendarMode: 'custom', startDate: '2026-09-25', endDate: '2026-10-05' });
    expect(screen.getByText(/Lost, damaged and disposed items: Sep 25, 2026 - Oct 5, 2026\./)).toBeTruthy();
    expect(screen.getAllByText('$40.00').length).toBeGreaterThan(0); // only the 1 Oct item
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('no dates known (request fails): counts the last 30 days and names those dates', async () => {
    mocks.get = vi.fn(() => Promise.reject(new Error('down')));
    renderPage({ calendarMode: 'default', startDate: null, endDate: null });
    const day = 24 * 60 * 60 * 1000;
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const expected = formatWindowLabel(ymd(new Date(Date.now() - 30 * day)), ymd(new Date()));
    expect(screen.getByText(new RegExp(`Lost, damaged and disposed items: ${expected}\\.`))).toBeTruthy();
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
  });

  it('a stale Dashboard window (data stopped syncing) is not counted: last 30 days, named truthfully', () => {
    renderPage({ calendarMode: 'default', startDate: '2026-05-09', endDate: '2026-06-07' });
    expect(screen.queryByText(/May 9, 2026/)).toBeNull();
    expect(mocks.get).not.toHaveBeenCalled();
  });
});
