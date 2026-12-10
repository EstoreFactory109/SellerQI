/**
 * Review Requests page: the Items column shows "—" until the count is known, money looks like the rest of the
 * app, closed windows say "Window closed", and the list opens on the orders that can be sent (oldest first),
 * falling back to all orders when none can be sent.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ get: null }));
vi.mock('axios', () => ({ default: { get: (...a) => mocks.get(...a), patch: vi.fn() } }));
vi.mock('../../Components/Marketplace/MarketplaceSwitcher.jsx', () => ({ default: () => null }));

import RecentOrders from '../../Pages/Dashboard/RecentOrders.jsx';

const order = (o) => ({ amazonOrderId: '111-0000000-0000001', purchaseDate: '2026-12-03T10:00:00Z', orderTotalAmount: 17, orderTotalCurrencyCode: 'USD', itemCount: null, eligibilityState: 'unchecked', canRequestReview: false, reviewRequestStatus: 'not_requested', notEligibleReason: null, windowClosed: false, ...o });

const respond = ({ eligible = [], all = [], eligibleTotal = eligible.length }) => (url, cfg) => {
  if (url.includes('/review/summary')) return Promise.resolve({ data: { success: true, eligibleNow: eligibleTotal, inWindowUnchecked: 0 } });
  if (url.includes('/review-auth-status')) return Promise.resolve({ data: { success: true, reviewRequestAuthStatus: false } });
  const onlyEligible = cfg?.params?.filter === 'eligible';
  const orders = onlyEligible ? eligible : all;
  return Promise.resolve({ data: { success: true, orders, total: onlyEligible ? eligibleTotal : all.length, hasMore: false } });
};

describe('Review Requests page', () => {
  beforeEach(() => { mocks.get = vi.fn(); });

  it('shows "—" for an unknown item count, the real count when known, and $17.00 for money', async () => {
    mocks.get.mockImplementation(respond({ eligible: [
      order({ amazonOrderId: 'A-1', itemCount: null }),
      order({ amazonOrderId: 'A-2', itemCount: 2, orderTotalAmount: 1234.5 }),
    ] }));
    render(<RecentOrders />);
    await screen.findByText('A-1');
    expect(screen.getByText('$17.00')).toBeTruthy();
    expect(screen.getByText('$1,234.50')).toBeTruthy();
    expect(screen.queryByText(/USD/)).toBeNull();
    const row1 = screen.getByText('A-1').closest('tr');
    expect(row1.textContent).toContain('—');
    expect(screen.getByText('A-2').closest('tr').textContent).toContain('2');
  });

  it('opens on "Can be sent" (asks for filter=eligible) with the count on the tab', async () => {
    mocks.get.mockImplementation(respond({ eligible: [order({ amazonOrderId: 'E-1', eligibilityState: 'eligible', canRequestReview: true })], eligibleTotal: 672 }));
    render(<RecentOrders />);
    await screen.findByText('E-1');
    const call = mocks.get.mock.calls.find(([u]) => u.includes('/recent-orders'));
    expect(call[1].params.filter).toBe('eligible');
    expect(screen.getByRole('tab', { name: /Can be sent \(672\)/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('opens on all orders when nothing can be sent right now', async () => {
    mocks.get.mockImplementation(respond({ eligible: [], all: [order({ amazonOrderId: 'ALL-1' })] }));
    render(<RecentOrders />);
    await screen.findByText('ALL-1');
    expect(screen.getByRole('tab', { name: /All orders/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('switching tabs reloads the list from page 1 with the other filter', async () => {
    mocks.get.mockImplementation(respond({ eligible: [order({ amazonOrderId: 'E-1', eligibilityState: 'eligible', canRequestReview: true })], all: [order({ amazonOrderId: 'ALL-1' })] }));
    render(<RecentOrders />);
    await screen.findByText('E-1');
    fireEvent.click(screen.getByRole('tab', { name: /All orders/ }));
    await screen.findByText('ALL-1');
    expect(screen.queryByText('E-1')).toBeNull();
    const last = mocks.get.mock.calls.filter(([u]) => u.includes('/recent-orders')).pop();
    expect(last[1].params).toMatchObject({ page: 1, filter: 'all' });
  });

  it('says "Window closed" for a closed window and never "Not eligible yet" for it', async () => {
    mocks.get.mockImplementation(respond({ eligible: [], all: [
      order({ amazonOrderId: 'OLD-1', purchaseDate: '2026-10-18T10:00:00Z', eligibilityState: 'ineligible', windowClosed: true, notEligibleReason: 'Past the request window (Amazon closes it 30 days after delivery)' }),
    ] }));
    render(<RecentOrders />);
    await screen.findByText('OLD-1');
    expect(screen.getByText('Window closed', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByText('Not eligible yet')).toBeNull();
  });
});
