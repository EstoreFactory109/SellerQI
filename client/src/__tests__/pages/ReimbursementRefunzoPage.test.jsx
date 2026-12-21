/**
 * Refunzo mode (ESF_REFUNZO_REIMBURSEMENTS): the Reimbursement page shows Refunzo's summary with its button on top
 * and Refunzo's claim tables below it. No CSV export and no "file it yourself in Seller Central" banner.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

const block = (data, total, days = {}) => ({ data, count: data.length, itemCount: data.length, totalExpectedAmount: total, days, open: [0, 0, 0] });
const SUMMARY = {
  source: 'refunzo',
  refunzo: { status: 'ok', usesRefunzo: false },
  feeProtector: { backendShipmentItems: block([], 0) },
  backendLostInventory: block([{ date: '2026-12-01', expectedAmount: 25, asin: 'B0LOSTLOST', sku: 'SKU-L', fnsku: 'X0L', lostUnits: 2, discrepancyUnits: 2 }], 25, { '2026-12-01': [25, 1] }),
  backendDamagedInventory: block([], 0),
  backendDisposedInventory: block([], 0),
  backendMissingInventory: block([], 0),
  backendUnderpaid: block([], 0),
};

const renderPage = () => {
  const store = configureStore({
    reducer: {
      currency: () => ({ currency: '$' }),
      Dashboard: () => ({ DashBoardInfo: { calendarMode: 'custom', startDate: '2026-11-20', endDate: '2026-12-19' } }),
      marketplace: () => ({ selected: { country: 'US', region: 'NA' } }),
    },
  });
  return render(<Provider store={store}><MemoryRouter><ReimbursementDashboard /></MemoryRouter></Provider>);
};

describe('Reimbursement page, Refunzo mode', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 20, 12, 0, 0), toFake: ['Date'] });
    resetDashboardWindowCache();
    mocks.summary = SUMMARY;
    mocks.get = vi.fn(() => Promise.resolve({ data: { data: { status: 'ok', claims: [] } } }));
  });
  afterEach(() => vi.useRealTimers());

  it('summary with the Refunzo button on top, claim tables below', async () => {
    const { container } = renderPage();
    expect(await screen.findByTestId('refunzo-cta')).toBeTruthy();
    expect(screen.getAllByText('Missing Inventory').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Underpaid Reimbursements').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByText('Lost Inventory').find((el) => el.closest('button')));
    expect(container.textContent).toContain('B0LOSTLOST');
  });

  it('no CSV export and no "file it yourself in Seller Central" banner', async () => {
    const { container } = renderPage();
    await screen.findByTestId('refunzo-cta');
    expect(container.textContent).not.toMatch(/Export CSV|here.s how to file|You still have to file/i);
  });
});
