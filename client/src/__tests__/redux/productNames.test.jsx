/**
 * Product names now come from a lookup of the ASINs a page shows, not from the Dashboard's
 * phase 3 (which sent every product with its issues: 5-31 MB on big accounts). And the Dashboard
 * no longer requests the top-4 product lists it never shows.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import axiosInstance from '../../config/axios.config.js';
import pageDataReducer, { fetchProductNames, missingProductNameAsins } from '../../redux/slices/PageDataSlice.js';
import dashboardReducer from '../../redux/slices/DashboardSlice.js';
import useProductNames from '../../hooks/useProductNames.js';
import { useDashboardData } from '../../hooks/usePageData.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

const makeStore = () => configureStore({ reducer: { pageData: pageDataReducer, Dashboard: dashboardReducer } });
const wrap = (store) => ({ children }) => <Provider store={store}>{children}</Provider>;

beforeEach(() => {
  axiosInstance.get.mockReset();
  axiosInstance.post.mockReset();
});

describe('missingProductNameAsins', () => {
  it('drops ASINs already asked for, blanks and repeats', () => {
    expect(missingProductNameAsins(['A1', 'A2', 'A1', '', null, 'A3'], { A2: true })).toEqual(['A1', 'A3']);
    expect(missingProductNameAsins(undefined, {})).toEqual([]);
  });
});

describe('fetchProductNames', () => {
  it('asks only for the given ASINs, in batches of 500, and keeps the first row per ASIN', async () => {
    const asins = Array.from({ length: 501 }, (_, i) => `A${i}`);
    axiosInstance.post
      .mockResolvedValueOnce({ data: { data: { products: [{ asin: 'A0', itemName: 'Blue mug' }, { asin: 'A0', itemName: 'Other' }] } } })
      .mockResolvedValueOnce({ data: { data: { products: [{ asin: 'A500', itemName: 'Red mug' }] } } });
    const store = makeStore();
    await store.dispatch(fetchProductNames({ asins }));
    expect(axiosInstance.post).toHaveBeenCalledTimes(2);
    expect(axiosInstance.post.mock.calls[0]).toEqual(['/api/pagewise/product-catalog/lookup', { asins: asins.slice(0, 500) }]);
    expect(axiosInstance.post.mock.calls[1][1]).toEqual({ asins: ['A500'] });
    const { byAsin, requested } = store.getState().pageData.productNames;
    expect(byAsin.A0.itemName).toBe('Blue mug');
    expect(byAsin.A500.itemName).toBe('Red mug');
    expect(Object.keys(requested)).toHaveLength(501);
  });

  it('a failure marks the ASINs as asked, so they are not requested again in a loop', async () => {
    axiosInstance.post.mockRejectedValue({ response: { data: { message: 'boom' } } });
    const store = makeStore();
    await store.dispatch(fetchProductNames({ asins: ['A1'] }));
    expect(store.getState().pageData.productNames.requested.A1).toBe(true);
  });
});

describe('useProductNames', () => {
  it('requests each ASIN once and returns the products for the ASINs passed', async () => {
    axiosInstance.post.mockResolvedValue({ data: { data: { products: [{ asin: 'A1', itemName: 'Blue mug', sku: 'S1' }] } } });
    const store = makeStore();
    const asins = ['A1', 'A2'];
    const { result, rerender } = renderHook(({ list }) => useProductNames(list), { wrapper: wrap(store), initialProps: { list: asins } });
    await waitFor(() => expect(result.current.products).toEqual([{ asin: 'A1', itemName: 'Blue mug', sku: 'S1' }]));
    rerender({ list: ['A1', 'A2'] });
    await waitFor(() => expect(store.getState().pageData.productNames.requested.A2).toBe(true));
    expect(axiosInstance.post).toHaveBeenCalledTimes(1);
  });
});

describe('the Dashboard does not request the top-4 product lists', () => {
  it('fetches phases 1-3 only, unless a page asks for top-4 (the Demo dashboard)', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { dashboardData: { phase: 1 } } } });
    renderHook(() => useDashboardData(), { wrapper: wrap(makeStore()) });
    await waitFor(() => expect(axiosInstance.get).toHaveBeenCalledTimes(3));
    const urls = axiosInstance.get.mock.calls.map((c) => c[0]);
    expect(urls.some((u) => /top4|top-priority/.test(u))).toBe(false);

    axiosInstance.get.mockClear();
    renderHook(() => useDashboardData(true, { withTop4: true }), { wrapper: wrap(makeStore()) });
    await waitFor(() => expect(axiosInstance.get.mock.calls.some((c) => /top4/.test(c[0]))).toBe(true));
  });
});
