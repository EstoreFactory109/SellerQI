/**
 * The PPC Dashboard's keyword performance rows, loaded by that page (they used to ride along in
 * the main Dashboard's phase 3). Pinned: fetched from their own endpoint and stored on their own
 * (so the Dashboard's setDashboardInfo can't wipe them); reused for an hour like the phases; a
 * failure stores an empty list and is not re-requested in a loop.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import axiosInstance from '../../config/axios.config.js';
import pageDataReducer, { fetchAdsKeywordsPerformance } from '../../redux/slices/PageDataSlice.js';
import dashboardReducer from '../../redux/slices/DashboardSlice.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn() } }));

const ROWS = [{ keyword: 'blue mug', date: '2026-11-01', cost: 3 }];
const makeStore = () => configureStore({ reducer: { pageData: pageDataReducer, Dashboard: dashboardReducer } });

beforeEach(() => { axiosInstance.get.mockReset(); });

describe('fetchAdsKeywordsPerformance', () => {
  it('loads the rows from their own endpoint into their own state', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { adsKeywordsPerformanceData: ROWS } } });
    const store = makeStore();
    await store.dispatch(fetchAdsKeywordsPerformance());
    expect(axiosInstance.get).toHaveBeenCalledWith('/api/pagewise/ads-keywords-performance');
    expect(store.getState().pageData.adsKeywordsPerformance).toMatchObject({ data: ROWS, loading: false, error: null });
  });

  it('reuses what it has for an hour instead of downloading again', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { adsKeywordsPerformanceData: ROWS } } });
    const store = makeStore();
    await store.dispatch(fetchAdsKeywordsPerformance());
    await store.dispatch(fetchAdsKeywordsPerformance());
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
  });

  it('a failure stores an empty list and is not retried in a loop', async () => {
    axiosInstance.get.mockRejectedValue({ response: { data: { message: 'boom' } } });
    const store = makeStore();
    await store.dispatch(fetchAdsKeywordsPerformance());
    const state = store.getState().pageData.adsKeywordsPerformance;
    expect(state).toMatchObject({ data: [], error: 'boom', loading: false });
    expect(state.lastFetched).toEqual(expect.any(Number));
  });
});
