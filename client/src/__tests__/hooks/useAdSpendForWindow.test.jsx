import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';

vi.mock('../../redux/slices/PPCCampaignAnalysisSlice.js', async (orig) => {
  const actual = await orig();
  return { ...actual, fetchPPCKPISummary: (args) => ({ type: 'test/fetchPPCKPISummary', payload: args }) };
});
import useAdSpendForWindow from '../../hooks/useAdSpendForWindow.js';

const storeWith = (summary) => {
  const dispatched = [];
  return {
    dispatched,
    store: { getState: () => ({ ppcCampaignAnalysis: { summary } }), subscribe: () => () => {}, dispatch: (a) => { dispatched.push(a); return a; } },
  };
};
const run = (summary, win) => {
  const { store, dispatched } = storeWith(summary);
  const hook = renderHook(() => useAdSpendForWindow(win), { wrapper: ({ children }) => <Provider store={store}>{children}</Provider> });
  return { ...hook, dispatched };
};
const WIN = { ready: true, startDate: '2026-10-01', endDate: '2026-11-15', calendarMode: 'custom' };

describe('useAdSpendForWindow', () => {
  it('returns the Ads API spend and sales when the stored summary is for this exact window', () => {
    const { result, dispatched } = run({ data: { spend: 120, sales: 600, dataAvailability: { ppcDaysWithData: 20 } }, loading: false, error: null, lastRangeKey: '2026-10-01__2026-11-15' }, WIN);
    expect(result.current).toMatchObject({ apiSpend: 120, apiSales: 600, adsDataPresent: true, waiting: false });
    expect(dispatched).toEqual([]);
  });

  it('never returns another window\'s figures: asks for this window and waits', () => {
    const { result, dispatched } = run({ data: { spend: 999, sales: 1, dataAvailability: { ppcDaysWithData: 30 } }, loading: false, error: null, lastRangeKey: 'default__default' }, WIN);
    expect(result.current).toMatchObject({ apiSpend: 0, apiSales: 0, adsDataPresent: false, waiting: true });
    expect(dispatched[0]).toMatchObject({ type: 'test/fetchPPCKPISummary', payload: { startDate: '2026-10-01', endDate: '2026-11-15' } });
  });

  it('a window with no Ads API days is "no ads data", not a window with zero spend', () => {
    const { result } = run({ data: { spend: 0, sales: 0, dataAvailability: { ppcDaysWithData: 0 } }, loading: false, error: null, lastRangeKey: '2026-10-01__2026-11-15' }, WIN);
    expect(result.current.adsDataPresent).toBe(false);
  });

  it('does nothing until the window is ready', () => {
    const { dispatched } = run({ data: null, loading: false, error: null, lastRangeKey: null }, { ...WIN, ready: false });
    expect(dispatched).toEqual([]);
  });
});
