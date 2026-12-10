import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import axiosInstance from '../../config/axios.config.js';

/**
 * Large exports (Your Products, Tasks) that the server builds in the background and keeps for one
 * hour. This slice holds the seller's list of them (what the tray shows) and starts new ones.
 *
 * It is user-wide, not marketplace-scoped: a seller who switches marketplace keeps their file, so it is
 * deliberately NOT in MARKETPLACE_SCOPED_SLICES (store.js).
 *
 * `enabled` is null until the server has answered. false means the feature is off on the server, and
 * every export falls back to the direct browser download.
 */

const messageOf = (error, fallback) => error?.response?.data?.message || error?.message || fallback;

export const fetchExports = createAsyncThunk(
  'exports/fetch',
  async (_, { rejectWithValue }) => {
    try {
      const response = await axiosInstance.get('/api/exports', { withCredentials: true });
      return response.data?.data || { enabled: false, exports: [] };
    } catch (error) {
      return rejectWithValue(messageOf(error, 'Could not load your reports.'));
    }
  },
);

export const startExport = createAsyncThunk(
  'exports/start',
  async ({ kind, format, params }, { rejectWithValue }) => {
    try {
      const response = await axiosInstance.post(`/api/exports/${kind}`, { format, params }, { withCredentials: true });
      return response.data?.data;
    } catch (error) {
      return rejectWithValue(messageOf(error, 'We could not start this report. Please try again.'));
    }
  },
);

const initialState = {
  enabled: null,
  items: [],
  loaded: false,
  error: null,
  startError: null,
  starting: false,
  dismissed: [],
};

const exportsSlice = createSlice({
  name: 'exports',
  initialState,
  reducers: {
    dismissExport: (state, action) => {
      if (!state.dismissed.includes(action.payload)) state.dismissed.push(action.payload);
    },
    clearStartError: (state) => { state.startError = null; },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchExports.fulfilled, (state, action) => {
        state.enabled = action.payload.enabled !== false;
        state.items = action.payload.exports || [];
        state.loaded = true;
        state.error = null;
      })
      .addCase(fetchExports.rejected, (state, action) => {
        // keep what we had: a failed poll must not make a ready report disappear
        state.error = action.payload || 'Could not load your reports.';
        state.loaded = true;
      })
      .addCase(startExport.pending, (state) => { state.starting = true; state.startError = null; })
      .addCase(startExport.fulfilled, (state, action) => {
        state.starting = false;
        const started = action.payload?.export;
        if (started) {
          state.items = [started, ...state.items.filter((item) => item.id !== started.id)];
          state.dismissed = state.dismissed.filter((id) => id !== started.id);
        }
      })
      .addCase(startExport.rejected, (state, action) => {
        state.starting = false;
        state.startError = action.payload || 'We could not start this report. Please try again.';
      });
  },
});

export const { dismissExport, clearStartError } = exportsSlice.actions;

export const isActiveExport = (item) => item.status === 'queued' || item.status === 'running';
export const selectExports = (state) => state.exports?.items || [];
export const selectExportsEnabled = (state) => state.exports?.enabled === true;
export const selectHasActiveExport = (state) => selectExports(state).some(isActiveExport);

export default exportsSlice.reducer;
