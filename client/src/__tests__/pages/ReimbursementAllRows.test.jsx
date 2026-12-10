/**
 * A seller with many short shipments sees every one in the table and in the CSV. The page used to
 * receive only the first 20 rows of each list, so a 285-row list showed (and exported) 20.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

const N = 285;
const rows = Array.from({ length: N }, (_, i) => ({
  date: '2026-10-11', shipmentId: `FBA${String(i).padStart(4, '0')}`, shipmentName: `Shipment ${i}`, asin: 'B0A', sku: `SKU${i}`,
  quantityShipped: 10, quantityReceived: 9, discrepancyUnits: 1, unitsReimbursed: 0, unitsOnOtherSku: 0, expectedAmount: 2,
}));

let blobs;
beforeEach(() => {
  resetDashboardWindowCache();
  blobs = [];
  global.URL.createObjectURL = vi.fn(() => 'blob:x');
  global.URL.revokeObjectURL = vi.fn();
  const RealBlob = global.Blob;
  global.Blob = function (parts, opts) { blobs.push(parts.join('')); return new RealBlob(parts, opts); };
  mocks.summary = {
    feeProtector: { backendShipmentItems: { count: N, totalExpectedAmount: N * 2, data: rows } },
    backendLostInventory: { data: [], totalExpectedAmount: 0 },
    backendDamagedInventory: { data: [], totalExpectedAmount: 0 },
    backendDisposedInventory: { data: [], totalExpectedAmount: 0 },
    refundsNotReturned: { count: 0, totalExpectedAmount: 0, data: [] },
  };
});
afterEach(() => { vi.restoreAllMocks(); });

const mount = () => {
  const store = configureStore({ reducer: { currency: () => ({ currency: '$' }), Dashboard: () => ({ DashBoardInfo: null }), marketplace: () => ({ selected: { country: 'US', region: 'NA' } }) } });
  return render(<Provider store={store}><MemoryRouter><ReimbursementDashboard /></MemoryRouter></Provider>);
};

describe('Reimbursement with a long list', () => {
  it('shows every shipment row and says how many there are', async () => {
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: /Shipment Discrepancy/ }));
    await screen.findByText('FBA0000');
    expect(screen.getByText('FBA0284')).toBeTruthy();
    expect(screen.getAllByText(/^FBA\d{4}$/)).toHaveLength(N);
    expect(screen.getByText(/285 shipment discrepancies/)).toBeTruthy();
  }, 30000); // renders 285 table rows; slow when the whole suite runs at once

  it('the CSV has a line for every shipment, the first and the last included', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Export/i }));
    const csv = blobs.find((b) => b.includes('SHIPMENT DISCREPANCY DETAILS'));
    expect(csv).toBeTruthy();
    expect(csv.split('\n').filter((l) => /"FBA\d{4}"/.test(l))).toHaveLength(N);
    expect(csv).toContain('"FBA0284"');
  });
});
