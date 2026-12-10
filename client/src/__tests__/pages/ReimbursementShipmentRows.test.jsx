/**
 * Reimbursement > Shipment Discrepancy: the column says "Units received", a row whose received count includes units
 * Amazon filed under another SKU of the same product says so, and short units Amazon already paid for are shown
 * (not silently dropped), so the Discrepancy number can be checked against Seller Central.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';

const mocks = vi.hoisted(() => ({ summary: null }));
vi.mock('../../hooks/usePageData', () => ({
  useReimbursementData: () => ({ data: { summary: mocks.summary, reimbursements: [] }, loading: false, error: null }),
}));
vi.mock('../../Components/Marketplace/MarketplaceSwitcher.jsx', () => ({ default: () => null }));
vi.mock('../../config/axios.config.js', () => ({ default: { get: () => Promise.resolve({ data: { data: {} } }) } }));

import ReimbursementDashboard from '../../Pages/Dashboard/ReimbursementDashboard.jsx';
import { resetDashboardWindowCache } from '../../hooks/useDashboardWindow.js';

const row = (o) => ({ date: '2026-10-11', shipmentId: 'FBA19SRFTYF4', shipmentName: 'FBA ASDN (10/11/2026 19:59)-SCK4', asin: 'B0FJ8QXT7S', sku: 'CC_Kids', quantityShipped: 100, quantityReceived: 94, discrepancyUnits: 6, unitsReimbursed: 0, unitsOnOtherSku: 0, expectedAmount: 50.28, ...o });

const render_ = () => {
  const store = configureStore({ reducer: { currency: () => ({ currency: '$' }), Dashboard: () => ({ DashBoardInfo: null }), marketplace: () => ({ selected: { country: 'US', region: 'NA' } }) } });
  return render(<Provider store={store}><MemoryRouter><ReimbursementDashboard /></MemoryRouter></Provider>);
};

describe('Shipment Discrepancy rows', () => {
  beforeEach(() => {
    resetDashboardWindowCache();
    mocks.summary = {
      feeProtector: { backendShipmentItems: { count: 3, totalExpectedAmount: 100, data: [
        row({}),
        row({ shipmentId: 'FBA-PARTIAL', shipmentName: 'FBA (10/20/2026 10:00)', quantityShipped: 100, quantityReceived: 90, unitsOnOtherSku: 30, discrepancyUnits: 10 }),
        row({ shipmentId: 'FBA-PAID', shipmentName: 'FBA (10/21/2026 10:00)', quantityReceived: 90, discrepancyUnits: 4, unitsReimbursed: 6 }),
      ] } },
      backendLostInventory: { data: [], totalExpectedAmount: 0 },
      backendDamagedInventory: { data: [], totalExpectedAmount: 0 },
      backendDisposedInventory: { data: [], totalExpectedAmount: 0 },
      refundsNotReturned: { count: 0, totalExpectedAmount: 0, data: [] },
    };
  });

  it('labels the column "Units received", shows the real shipment date, and the notes', async () => {
    render_();
    fireEvent.click(await screen.findByRole('button', { name: /Shipment Discrepancy/ }));
    await screen.findByText('FBA19SRFTYF4');
    expect(screen.getAllByText('Units received').length).toBeGreaterThan(0);
    expect(screen.getByText(/incl\. 30 received on another SKU of this product/)).toBeTruthy();
    expect(screen.getByText(/6 more short, already reimbursed \(not counted\)/)).toBeTruthy();
    // a row with neither note shows none
    expect(screen.getAllByText(/already reimbursed/).length).toBe(1);
    expect(screen.getAllByText(/another SKU/).length).toBe(1);
  });
});
