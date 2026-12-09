/**
 * The date window every page shows and counts: the Dashboard's own dates (or the seller's picked range) when
 * the Dashboard has loaded, otherwise the same default window fetched once per marketplace, otherwise nothing
 * (callers keep "Last 30 Days"). Never a window from another marketplace.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore, createSlice } from '@reduxjs/toolkit';

const api = vi.hoisted(() => ({ get: null }));
vi.mock('../../config/axios.config.js', () => ({ default: { get: (...a) => api.get(...a) } }));

import useDashboardWindow, { resetDashboardWindowCache } from '../../hooks/useDashboardWindow.js';
import { formatWindowLabel } from '../../utils/dateUtils.js';

const marketplace = createSlice({
  name: 'marketplace',
  initialState: { selected: { country: 'US', region: 'NA' } },
  reducers: { select: (s, a) => { s.selected = a.payload; } },
});

const makeStore = (dashboardInfo) => configureStore({
  reducer: { Dashboard: () => ({ DashBoardInfo: dashboardInfo }), marketplace: marketplace.reducer },
});

const Probe = ({ enabled }) => {
  const w = useDashboardWindow({ enabled });
  return <div data-testid="w">{`${w.calendarMode}|${w.startDate}|${w.endDate}`}</div>;
};
const renderProbe = (dashboardInfo, store = makeStore(dashboardInfo), props = {}) => {
  render(<Provider store={store}><Probe {...props} /></Provider>);
  return store;
};
const reply = (startDate, endDate) => Promise.resolve({ data: { data: { startDate, endDate } } });

describe('useDashboardWindow', () => {
  beforeEach(() => {
    resetDashboardWindowCache();
    api.get = vi.fn(() => reply('2026-11-08', '2026-12-07'));
  });

  it('Dashboard not loaded: fetches the default window once and returns it', async () => {
    renderProbe({ calendarMode: 'default', startDate: null, endDate: null });
    expect(screen.getByTestId('w').textContent).toBe('default|null|null');
    await waitFor(() => expect(screen.getByTestId('w').textContent).toBe('default|2026-11-08|2026-12-07'));
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith('/api/finance-dashboard/date-range');
  });

  it('Dashboard loaded: uses its dates (a picked range included) and never fetches', () => {
    renderProbe({ calendarMode: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' });
    expect(screen.getByTestId('w').textContent).toBe('custom|2026-11-01|2026-11-30');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('two pages asking at once share one request', async () => {
    const store = makeStore({});
    render(<Provider store={store}><Probe /><Probe /></Provider>);
    await waitFor(() => expect(screen.getAllByTestId('w')[1].textContent).toContain('2026-11-08'));
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('the request fails: no dates, so callers keep their fallback; the next ask tries again', async () => {
    api.get = vi.fn(() => Promise.reject(new Error('down')));
    renderProbe({});
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('w').textContent).toBe('default|null|null');
    renderProbe({});
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it('no data pull on record: no dates', async () => {
    api.get = vi.fn(() => reply(null, null));
    renderProbe({});
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(screen.getByTestId('w').textContent).toBe('default|null|null');
  });

  it('disabled (demo): never fetches', () => {
    renderProbe({}, undefined, { enabled: false });
    expect(api.get).not.toHaveBeenCalled();
    expect(screen.getByTestId('w').textContent).toBe('default|null|null');
  });

  it('a marketplace switch asks again and never shows the other marketplace\'s dates', async () => {
    api.get = vi.fn()
      .mockImplementationOnce(() => reply('2026-11-08', '2026-12-07'))
      .mockImplementationOnce(() => reply('2026-11-09', '2026-12-08'));
    const store = renderProbe({});
    await waitFor(() => expect(screen.getByTestId('w').textContent).toBe('default|2026-11-08|2026-12-07'));
    act(() => { store.dispatch(marketplace.actions.select({ country: 'UK', region: 'EU' })); });
    expect(screen.getByTestId('w').textContent).toBe('default|null|null');
    await waitFor(() => expect(screen.getByTestId('w').textContent).toBe('default|2026-11-09|2026-12-08'));
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe('formatWindowLabel', () => {
  it('is the top bar format', () => {
    expect(formatWindowLabel('2026-11-08', '2026-12-07')).toBe('Nov 8, 2026 - Dec 7, 2026');
    expect(formatWindowLabel('2026-11-08T00:00:00.000Z', '2026-12-07T00:00:00.000Z')).toBe('Nov 8, 2026 - Dec 7, 2026');
  });
  it('falls back when a date is missing', () => {
    expect(formatWindowLabel(null, '2026-12-07')).toBe('Last 30 Days');
    expect(formatWindowLabel(undefined, undefined, 'last 30 days')).toBe('last 30 days');
  });
});
