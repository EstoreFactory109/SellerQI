import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import axiosInstance from '../../config/axios.config.js';
import { useTopProducts } from '../../hooks/useTopProducts.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn() } }));

// A big account with no saved list yet: the server answers `preparing` at once and builds it
// in the background. The page keeps loading and asks again until the list is ready.
describe('useTopProducts while the list is being prepared', () => {
  beforeEach(() => { vi.useFakeTimers(); axiosInstance.get.mockReset(); });
  afterEach(() => vi.useRealTimers());

  it('stays loading and asks again until the list is ready', async () => {
    axiosInstance.get
      .mockResolvedValueOnce({ data: { data: { preparing: true, products: [] } } })
      .mockResolvedValueOnce({ data: { data: { products: [{ asin: 'B01' }], potentialProfitImpact: 5 } } });
    const { result } = renderHook(() => useTopProducts());
    await act(async () => {});
    expect(result.current.loading).toBe(true);
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(axiosInstance.get).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(false);
    expect(result.current.products.map((p) => p.asin)).toEqual(['B01']);
  });

  it('gives up after a few tries and shows what it has', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: { preparing: true, products: [] } } });
    const { result } = renderHook(() => useTopProducts());
    await act(async () => { await vi.advanceTimersByTimeAsync(15000 * 10); });
    expect(axiosInstance.get).toHaveBeenCalledTimes(9);
    expect(result.current.loading).toBe(false);
    expect(result.current.products).toEqual([]);
  });
});
