/**
 * The Dashboard's date window (useDashboardData): the Calendar writes the picked range to
 * state.Dashboard.DashBoardInfo, phase 1 only has the default window. The picked range must win,
 * or the ads cards never move when the date changes.
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import pageDataReducer from '../../redux/slices/PageDataSlice.js';
import dashboardReducer from '../../redux/slices/DashboardSlice.js';
import { useDashboardData } from '../../hooks/usePageData.js';

const render = (pageData, dashBoardInfo) => {
  const store = configureStore({
    reducer: { pageData: pageDataReducer, Dashboard: dashboardReducer },
    preloadedState: {
      pageData: { ...pageDataReducer(undefined, { type: '@@init' }), ...pageData },
      Dashboard: { ...dashboardReducer(undefined, { type: '@@init' }), DashBoardInfo: dashBoardInfo },
    },
  });
  const wrapper = ({ children }) => <Provider store={store}>{children}</Provider>;
  return renderHook(() => useDashboardData(false), { wrapper }).result.current.data;
};

const phase1 = { data: { calendarMode: 'default', startDate: '2026-11-01', endDate: '2026-11-30' }, loading: false, error: null, lastFetched: Date.now() };

describe('useDashboardData date window', () => {
  it('uses the default window from phase 1 when the user has picked nothing', () => {
    const d = render({ dashboardPhase1: phase1 }, null);
    expect(d).toMatchObject({ calendarMode: 'default', startDate: '2026-11-01', endDate: '2026-11-30' });
  });

  it('uses the range picked in the Calendar over the phase 1 default', () => {
    const d = render({ dashboardPhase1: phase1 }, { calendarMode: 'custom', startDate: '2026-11-10', endDate: '2026-11-16' });
    expect(d).toMatchObject({ calendarMode: 'custom', startDate: '2026-11-10', endDate: '2026-11-16' });
  });

  it('falls back to phase 1 for a field the Calendar has not set', () => {
    const d = render({ dashboardPhase1: phase1 }, { calendarMode: 'last7' });
    expect(d).toMatchObject({ calendarMode: 'last7', startDate: '2026-11-01', endDate: '2026-11-30' });
  });
});
