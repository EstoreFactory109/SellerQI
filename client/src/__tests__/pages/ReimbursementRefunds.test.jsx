/**
 * The Reimbursement page lists "Refunds where the item never came back" (the same open cases and
 * amounts as the Dashboard), counts them in its total, and shows one date label.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';

const page = vi.hoisted(() => ({ summary: null }));
vi.mock('../../hooks/usePageData', () => ({
  useReimbursementData: () => ({ data: { summary: page.summary, reimbursements: [] }, loading: false, error: null }),
}));
vi.mock('../../Components/Marketplace/MarketplaceSwitcher.jsx', () => ({ default: () => null }));
// The page asks for the default date window when the Dashboard has not loaded; here none is on record.
vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn(() => Promise.reject(new Error('no window'))) } }));

import ReimbursementDashboard from '../../Pages/Dashboard/ReimbursementDashboard.jsx';

const store = configureStore({
  reducer: {
    currency: () => ({ currency: '$' }),
    Dashboard: () => ({ DashBoardInfo: { calendarMode: 'default', startDate: null, endDate: null } }),
  },
});

const SUMMARY = {
  feeProtector: { backendShipmentItems: { data: [{ date: '2026-10-15', shipmentId: 'FBA1', discrepancyUnits: 3, expectedAmount: 60 }], count: 1, totalExpectedAmount: 60 } },
  backendLostInventory: { data: [], totalExpectedAmount: 0 },
  backendDamagedInventory: { data: [], totalExpectedAmount: 0 },
  backendDisposedInventory: { data: [], totalExpectedAmount: 0 },
  refundsNotReturned: {
    count: 2,
    totalExpectedAmount: 84.6,
    data: [
      { taskId: 't2', asin: 'B0G42F5DRC', productName: 'Puzzle', refundCount: 1, orders: ['111-2'], firstRefund: '2026-09-01T00:00:00Z', claimDeadline: '2026-12-30T00:00:00Z', expectedAmount: 49.6 },
      { taskId: 't1', asin: 'B0G2XDKQWH', productName: 'Game', refundCount: 1, orders: ['111-1'], firstRefund: '2026-09-05T00:00:00Z', claimDeadline: '2027-01-03T00:00:00Z', expectedAmount: 35 },
    ],
  },
};

const renderPage = () => render(
  <Provider store={store}>
    <MemoryRouter>
      <ReimbursementDashboard />
    </MemoryRouter>
  </Provider>
);

describe('Reimbursement page: refunds never returned', () => {
  it('counts the refund cases in the total and in their own box', () => {
    page.summary = SUMMARY;
    renderPage();
    // 60 shipments + 84.60 refunds
    expect(screen.getAllByText('$144.60').length).toBeGreaterThan(0);
    const box = screen.getAllByText('Refunds Not Returned')[0].closest('div.rounded-xl');
    expect(within(box).getByText('$84.60')).toBeTruthy();
    expect(within(box).getByText('2 products')).toBeTruthy();
  });

  it('lists each case with its orders and amount', () => {
    page.summary = SUMMARY;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Refunds Not Returned/ }));
    expect(screen.getByText('B0G42F5DRC')).toBeTruthy();
    expect(screen.getByText('111-2')).toBeTruthy();
    expect(screen.getByText('$49.60')).toBeTruthy();
    expect(screen.getByText('$35.00')).toBeTruthy();
  });

  it('says what the date window covers once, with no "18 months"', () => {
    page.summary = SUMMARY;
    renderPage();
    // no window on record: the last 30 days, named with its dates (e.g. "Nov 9, 2026 - Dec 9, 2026")
    expect(screen.getByText(/Lost, damaged and disposed items: \w{3} \d{1,2}, \d{4} - \w{3} \d{1,2}, \d{4}\. Short shipments and refund cases: every open case\./)).toBeTruthy();
    expect(screen.queryByText(/18 months/)).toBeNull();
  });

  it('an older server response without refund cases still renders', () => {
    const { refundsNotReturned, ...older } = SUMMARY;
    page.summary = older;
    renderPage();
    expect(screen.getAllByText('$60.00').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Refunds Not Returned/ }));
    expect(screen.getByText('No refunds waiting on a return')).toBeTruthy();
  });
});
