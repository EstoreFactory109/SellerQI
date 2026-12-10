/**
 * The date label in the top bar: real dates on every page, including a page opened before the Dashboard
 * (it used to say "Last 30 Days" until the Dashboard had loaded), and the generic label only when no dates
 * are known.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { configureStore } from '@reduxjs/toolkit';

const api = vi.hoisted(() => ({ get: null }));
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => api.get(...a), post: vi.fn(), put: vi.fn() } }));
vi.mock('axios', () => ({ default: { get: vi.fn(() => Promise.resolve({ data: {} })), post: vi.fn() } }));
vi.mock('../../hooks/usePageData.js', () => ({ useDashboardData: () => ({ loadingPhase1: false, loadingPhase2: false, loadingPhase3: false, refreshDashboard: vi.fn() }) }));
vi.mock('../../hooks/useEsfPageAccess.js', () => ({ default: () => ({ isEsfSession: false }), clearEsfPageAccessCache: vi.fn() }));
vi.mock('../../Components/Calender/Calender.jsx', () => ({ default: () => null, isClickInsideGaCalDropdown: () => false }));
vi.mock('../../Components/Marketplace/MarketplaceLabel.jsx', () => ({ default: () => null }));

import TopNav from '../../Components/Navigation/TopNav.jsx';
import { resetDashboardWindowCache } from '../../hooks/useDashboardWindow.js';

const renderNav = (dashboardInfo, url = '/seller-central-checker/tasks') => {
  const store = configureStore({
    reducer: {
      Dashboard: () => ({ DashBoardInfo: dashboardInfo }),
      marketplace: () => ({ selected: { country: 'US', region: 'NA' } }),
      Auth: () => ({ user: { firstName: 'A' } }),
      AllAccounts: () => ({ AllAccounts: [] }),
      notifications: () => ({ notifications: [], unreadCount: 0 }),
      profileImage: () => ({ imageLink: null }),
      mobileMenu: () => ({ position: 'unset' }),
      currency: () => ({ currency: '$' }),
    },
  });
  return render(<Provider store={store}><MemoryRouter initialEntries={[url]}><TopNav /></MemoryRouter></Provider>);
};

describe('TopNav date label', () => {
  beforeEach(() => {
    resetDashboardWindowCache();
    api.get = vi.fn((url) => (String(url).includes('date-range')
      ? Promise.resolve({ data: { data: { startDate: '2026-11-08', endDate: '2026-12-07' } } })
      : Promise.resolve({ data: { data: [] } })));
  });

  it('opened before the Dashboard: shows the real dates, not "Last 30 Days"', async () => {
    renderNav({ calendarMode: 'default', startDate: null, endDate: null });
    expect(await screen.findByText('Nov 8, 2026 - Dec 7, 2026')).toBeTruthy();
    expect(screen.queryByText('Last 30 Days')).toBeNull();
  });

  it('Dashboard loaded: shows its dates and does not ask for the window', async () => {
    renderNav({ calendarMode: 'default', startDate: '2026-11-09', endDate: '2026-12-08' });
    expect(await screen.findByText('Nov 9, 2026 - Dec 8, 2026')).toBeTruthy();
    expect(api.get.mock.calls.some(([u]) => String(u).includes('date-range'))).toBe(false);
  });

  it('a picked range is shown as picked', async () => {
    renderNav({ calendarMode: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' });
    expect(await screen.findByText('Nov 1, 2026 - Nov 30, 2026')).toBeTruthy();
  });

  it('no dates known: "Last 30 Days"', async () => {
    api.get = vi.fn(() => Promise.reject(new Error('down')));
    renderNav({ calendarMode: 'default', startDate: null, endDate: null });
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(screen.getByText('Last 30 Days')).toBeTruthy();
  });

  it('demo pages never ask for the window', async () => {
    renderNav({ calendarMode: 'default', startDate: null, endDate: null }, '/seller-central-checker-demo/dashboard');
    expect(screen.getByText('Last 30 Days')).toBeTruthy();
    expect(api.get.mock.calls.some(([u]) => String(u).includes('date-range'))).toBe(false);
  });
});

describe('TopNav "Data through" note', () => {
  beforeEach(() => {
    resetDashboardWindowCache();
    api.get = vi.fn(() => Promise.resolve({ data: { data: [] } }));
  });

  it('default range that stops before yesterday says which day the data goes to', async () => {
    renderNav({ calendarMode: 'default', startDate: '2020-01-01', endDate: '2020-01-30' });
    const note = await screen.findByTestId('data-through-note');
    expect(note.textContent).toBe('Data through Jan 30');
    expect(note.getAttribute('title')).toContain('up to Jan 30');
  });

  it('a range the seller picked gets no note (it ends where they chose)', async () => {
    renderNav({ calendarMode: 'custom', startDate: '2020-01-01', endDate: '2020-01-30' });
    await screen.findByText('Jan 1, 2020 - Jan 30, 2020');
    expect(screen.queryByTestId('data-through-note')).toBeNull();
  });
});
