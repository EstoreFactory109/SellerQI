import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

const mockGet = vi.fn();
const mockPost = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a) => mockGet(...a), post: (...a) => mockPost(...a) } }));

import productCostsReducer, { fetchCostProducts, saveProductCost, uploadCostRows } from '../../redux/slices/productCostsSlice.js';
import cogsReducer from '../../redux/slices/cogsSlice.js';
import { summarizeCosts, firstMarketplaceWithMissing } from '../../utils/costProgress.js';

const MARKETS = [
  { country: 'US', region: 'NA', currency: 'USD', products: [{ asin: 'A', active: true, cogs: null }, { asin: 'B', active: true, cogs: 3 }, { asin: 'C', active: false, cogs: null }] },
  { country: 'UK', region: 'EU', currency: 'GBP', products: [{ asin: 'A', active: true, cogs: 2 }] },
];
const makeStore = (selected = { country: 'US', region: 'NA' }) => configureStore({
  reducer: { productCosts: productCostsReducer, cogs: cogsReducer, marketplace: (s = { selected }) => s },
});

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

describe('productCosts slice', () => {
  it('loads every marketplace\'s products in one request', async () => {
    mockGet.mockResolvedValue({ data: { data: { marketplaces: MARKETS } } });
    const store = makeStore();
    await store.dispatch(fetchCostProducts());
    expect(mockGet.mock.calls[0][1].params).toEqual({ scope: 'all' });
    expect(store.getState().productCosts).toMatchObject({ status: 'ready', marketplaces: MARKETS });
  });

  it('a failed reload keeps what it had; a failed first load is an error', async () => {
    mockGet.mockRejectedValue({ response: { data: { message: 'nope' } } });
    const empty = makeStore();
    await empty.dispatch(fetchCostProducts());
    expect(empty.getState().productCosts).toMatchObject({ status: 'error', error: 'nope' });

    mockGet.mockResolvedValueOnce({ data: { data: { marketplaces: MARKETS } } });
    const store = makeStore();
    await store.dispatch(fetchCostProducts());
    await store.dispatch(fetchCostProducts());
    expect(store.getState().productCosts.status).toBe('ready');
    expect(store.getState().productCosts.marketplaces).toHaveLength(2);
  });

  it('saving names the marketplace in the header and updates only that product', async () => {
    mockGet.mockResolvedValue({ data: { data: { marketplaces: MARKETS } } });
    mockPost.mockResolvedValue({ data: {} });
    const store = makeStore({ country: 'DE', region: 'EU' }); // the page is on another marketplace
    await store.dispatch(fetchCostProducts());
    await store.dispatch(saveProductCost({ country: 'UK', region: 'EU', asin: 'A', sku: 'S', cogs: 4.25 }));
    expect(mockPost.mock.calls[0][2].headers).toEqual({ 'X-Marketplace': 'UK:EU' });
    const [us, uk] = store.getState().productCosts.marketplaces;
    expect(uk.products[0].cogs).toBe(4.25);
    expect(us.products[0].cogs).toBeNull();
    expect(store.getState().productCosts.saving).toEqual({});
  });

  it('a cost of 0 means "not set"', async () => {
    mockGet.mockResolvedValue({ data: { data: { marketplaces: MARKETS } } });
    mockPost.mockResolvedValue({ data: {} });
    const store = makeStore();
    await store.dispatch(fetchCostProducts());
    await store.dispatch(saveProductCost({ country: 'US', region: 'NA', asin: 'B', sku: 'S', cogs: 0 }));
    expect(store.getState().productCosts.marketplaces[0].products[1].cogs).toBeNull();
  });

  it('a failed save keeps the old cost and clears the saving flag', async () => {
    mockGet.mockResolvedValue({ data: { data: { marketplaces: MARKETS } } });
    mockPost.mockRejectedValue({ response: { data: { message: 'bad' } } });
    const store = makeStore();
    await store.dispatch(fetchCostProducts());
    const res = await store.dispatch(saveProductCost({ country: 'US', region: 'NA', asin: 'B', sku: 'S', cogs: 9 }));
    expect(res.payload).toBe('bad');
    expect(store.getState().productCosts.marketplaces[0].products[1].cogs).toBe(3);
    expect(store.getState().productCosts.saving).toEqual({});
  });

  it('uploads rows in batches of 500, adds the results up, then reloads the products', async () => {
    mockGet.mockResolvedValue({ data: { data: { marketplaces: MARKETS } } });
    mockPost.mockImplementation(async (_url, { rows }) => ({ data: { data: { updated: rows.length, unchanged: 0, skipped: rows.length === 500 ? [] : [{ row: 9, reason: 'x' }] } } }));
    const store = makeStore();
    const rows = Array.from({ length: 1200 }, (_, i) => ({ row: i + 2, marketplace: 'US:NA', asin: `A${i}`, cost: '1' }));
    const res = await store.dispatch(uploadCostRows(rows));
    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(mockPost.mock.calls.map(([, b]) => b.rows.length)).toEqual([500, 500, 200]);
    expect(res.payload).toEqual({ updated: 1200, unchanged: 0, skipped: [{ row: 9, reason: 'x' }] });
    expect(mockGet.mock.calls.some(([url]) => /\/api\/cogs\/products$/.test(url))).toBe(true);
  });
});

describe('cost progress', () => {
  it('counts active products only', () => {
    expect(summarizeCosts(MARKETS)).toEqual({ required: 3, costed: 2, missing: 1 });
    expect(summarizeCosts([])).toEqual({ required: 0, costed: 0, missing: 0 });
  });
  it('finds the first marketplace that is missing costs', () => {
    expect(firstMarketplaceWithMissing(MARKETS).country).toBe('US');
    expect(firstMarketplaceWithMissing([MARKETS[1]])).toBeNull();
  });
});
