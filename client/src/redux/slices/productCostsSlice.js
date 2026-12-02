import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import axios from 'axios';
import { fetchCogs } from './cogsSlice.js';

const BASE_URL = import.meta.env.VITE_BASE_URI;
const UPLOAD_BATCH = 500;

/**
 * The products a seller prices, for EVERY marketplace they own, with their costs:
 *   marketplaces: [{ country, region, currency, products: [{ asin, skus, title, image, status, active, cogs }] }]
 * Deliberately not one of the marketplace-scoped slices: the cost popup's tabs show all of them at
 * once, and a tab must not switch the page's marketplace.
 */
const initialState = {
  marketplaces: [],
  status: 'idle', // idle | loading | ready | error
  error: null,
  lastFetched: null,
  saving: {}, // `${country}:${region}:${asin}` -> true
};

export const fetchCostProducts = createAsyncThunk(
  'productCosts/fetch',
  async (_, { rejectWithValue }) => {
    try {
      const res = await axios.get(`${BASE_URL}/api/cogs/products`, { params: { scope: 'all' }, withCredentials: true });
      return res.data?.data?.marketplaces || [];
    } catch (error) {
      return rejectWithValue(error.response?.data?.message || 'Could not load your products');
    }
  }
);

/** Save one product's cost in ONE marketplace (the header names it, whichever the page is on). */
export const saveProductCost = createAsyncThunk(
  'productCosts/save',
  async ({ country, region, asin, sku, cogs }, { dispatch, getState, rejectWithValue }) => {
    try {
      await axios.post(
        `${BASE_URL}/api/cogs`,
        { asin, sku, cogs },
        { withCredentials: true, headers: { 'X-Marketplace': `${country}:${region}` } }
      );
      // Profitability and Gross Profit read the flat per-marketplace map: refresh it when this is
      // the marketplace the page is on.
      const sel = getState().marketplace?.selected;
      if (sel?.country === country && sel?.region === region) dispatch(fetchCogs());
      return { country, region, asin, cogs };
    } catch (error) {
      return rejectWithValue(error.response?.data?.message || 'Could not save the cost');
    }
  }
);

/**
 * Send rows read from the filled-in template (in batches), then reload the products.
 * @returns {{ updated, unchanged, skipped: [{row, reason}] }}
 */
export const uploadCostRows = createAsyncThunk(
  'productCosts/upload',
  async (rows, { dispatch, getState, rejectWithValue }) => {
    const total = { updated: 0, unchanged: 0, skipped: [] };
    try {
      for (let i = 0; i < rows.length; i += UPLOAD_BATCH) {
        const res = await axios.post(
          `${BASE_URL}/api/cogs/bulk-upload`,
          { rows: rows.slice(i, i + UPLOAD_BATCH) },
          { withCredentials: true }
        );
        const d = res.data?.data || {};
        total.updated += d.updated || 0;
        total.unchanged += d.unchanged || 0;
        total.skipped.push(...(d.skipped || []));
      }
    } catch (error) {
      return rejectWithValue({ message: error.response?.data?.message || 'Could not update the costs', partial: total });
    }
    await dispatch(fetchCostProducts());
    if (getState().marketplace?.selected) dispatch(fetchCogs());
    return total;
  }
);

const productCostsSlice = createSlice({
  name: 'productCosts',
  initialState,
  reducers: {
    clearProductCosts: () => initialState,
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchCostProducts.pending, (state) => {
        // Keep showing what we have while reloading; only the first load is "loading".
        if (state.status !== 'ready') state.status = 'loading';
        state.error = null;
      })
      .addCase(fetchCostProducts.fulfilled, (state, action) => {
        state.marketplaces = action.payload;
        state.status = 'ready';
        state.lastFetched = Date.now();
      })
      .addCase(fetchCostProducts.rejected, (state, action) => {
        state.status = state.marketplaces.length ? 'ready' : 'error';
        state.error = action.payload || 'Could not load your products';
      })
      .addCase(saveProductCost.pending, (state, action) => {
        const { country, region, asin } = action.meta.arg;
        state.saving[`${country}:${region}:${asin}`] = true;
      })
      .addCase(saveProductCost.fulfilled, (state, action) => {
        const { country, region, asin, cogs } = action.payload;
        delete state.saving[`${country}:${region}:${asin}`];
        const m = state.marketplaces.find((x) => x.country === country && x.region === region);
        const p = m?.products.find((x) => x.asin === asin);
        if (p) p.cogs = Number(cogs) > 0 ? Number(cogs) : null;
      })
      .addCase(saveProductCost.rejected, (state, action) => {
        const { country, region, asin } = action.meta.arg;
        delete state.saving[`${country}:${region}:${asin}`];
      });
  },
});

export const { clearProductCosts } = productCostsSlice.actions;
export const selectProductCosts = (state) => state.productCosts;
export default productCostsSlice.reducer;
