/**
 * The Reimbursement page and its CSV list every row: the page asks the server for all of them
 * (the server's default is 20 per list, which cut a 285-row list to 20) and keeps them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import axiosInstance from '../../config/axios.config.js';
import pageDataReducer, { fetchReimbursementData } from '../../redux/slices/PageDataSlice.js';
import dashboardReducer from '../../redux/slices/DashboardSlice.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn() } }));

const makeStore = () => configureStore({ reducer: { pageData: pageDataReducer, Dashboard: dashboardReducer } });
beforeEach(() => { axiosInstance.get.mockReset(); });

describe('fetchReimbursementData', () => {
  it('asks for every row, not the first page of each list', async () => {
    const rows = Array.from({ length: 285 }, (_, i) => ({ shipmentId: `S${i}` }));
    axiosInstance.get.mockResolvedValue({ data: { data: { feeProtector: { backendShipmentItems: { data: rows, count: 285 } } } } });
    const store = makeStore();
    await store.dispatch(fetchReimbursementData());
    expect(axiosInstance.get).toHaveBeenCalledWith('/app/reimbursements/summary', { params: { limit: 'all' } });
    expect(store.getState().pageData.reimbursement.summary.feeProtector.backendShipmentItems.data).toHaveLength(285);
  });
});
