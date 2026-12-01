/**
 * Which PPC KPI summary the Dashboard cards may show for the date window on screen, and the
 * summary slice remembering which window it holds (so a calendar change can't show the old one).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import axiosInstance from '../../config/axios.config.js';
import ppcReducer, { fetchPPCKPISummary } from '../../redux/slices/PPCCampaignAnalysisSlice.js';
import { selectPpcKpiForRange, ppcRangeKey } from '../../utils/dashboardPpcWindow.js';

vi.mock('../../config/axios.config.js', () => ({ default: { get: vi.fn() } }));

const SUMMARY = { spend: 120, sales: 480, dataAvailability: { ppcDaysWithData: 5 } };
const EMPTY = { spend: 0, sales: 0, dataAvailability: { ppcDaysWithData: 0 } };
const W = { startDate: '2026-11-10', endDate: '2026-11-16' };

describe('selectPpcKpiForRange', () => {
  it('uses the summary when it is for the window on screen', () => {
    const r = selectPpcKpiForRange({ kpiSummary: SUMMARY, kpiRangeKey: ppcRangeKey(W.startDate, W.endDate), ...W, calendarMode: 'last7' });
    expect(r).toMatchObject({ matches: true, hasData: true, userPickedRange: true });
    expect(r.summary).toBe(SUMMARY);
  });

  it('ignores a summary fetched for another window (the old range must not show)', () => {
    const r = selectPpcKpiForRange({ kpiSummary: SUMMARY, kpiRangeKey: '2026-10-01__2026-10-30', ...W, calendarMode: 'custom' });
    expect(r).toMatchObject({ matches: false, hasData: false, summary: null });
  });

  it('ignores the summary while the new window is loading', () => {
    const r = selectPpcKpiForRange({ kpiSummary: SUMMARY, kpiRangeKey: ppcRangeKey(W.startDate, W.endDate), kpiLoading: true, ...W });
    expect(r.matches).toBe(false);
  });

  it('a picked window with no ads data matches but has no data (the card shows 0)', () => {
    const r = selectPpcKpiForRange({ kpiSummary: EMPTY, kpiRangeKey: ppcRangeKey(W.startDate, W.endDate), ...W, calendarMode: 'custom' });
    expect(r).toMatchObject({ matches: true, hasData: false, userPickedRange: true });
  });

  it('the default window is not a user-picked range', () => {
    const r = selectPpcKpiForRange({ kpiSummary: EMPTY, kpiRangeKey: ppcRangeKey(W.startDate, W.endDate), ...W, calendarMode: 'default' });
    expect(r.userPickedRange).toBe(false);
  });

  it('with no dates it expects the default-window summary', () => {
    expect(selectPpcKpiForRange({ kpiSummary: SUMMARY, kpiRangeKey: 'default__default' }).hasData).toBe(true);
    expect(selectPpcKpiForRange({ kpiSummary: SUMMARY, kpiRangeKey: ppcRangeKey(W.startDate, W.endDate) }).matches).toBe(false);
  });

  it('no summary at all', () => {
    expect(selectPpcKpiForRange({})).toMatchObject({ matches: false, hasData: false, summary: null });
  });
});

describe('fetchPPCKPISummary remembers its window', () => {
  const makeStore = () => configureStore({ reducer: { ppcCampaignAnalysis: ppcReducer } });
  beforeEach(() => { axiosInstance.get.mockReset(); });

  it('keeps lastRangeKey on a cache hit, so the next identical request still hits', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: SUMMARY } });
    const store = makeStore();
    await store.dispatch(fetchPPCKPISummary(W));
    await store.dispatch(fetchPPCKPISummary(W));
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
    const s = store.getState().ppcCampaignAnalysis.summary;
    expect(s.lastRangeKey).toBe(ppcRangeKey(W.startDate, W.endDate));
    expect(s.data).toEqual(SUMMARY);
    await store.dispatch(fetchPPCKPISummary(W));
    expect(axiosInstance.get).toHaveBeenCalledTimes(1);
  });

  it('a different window fetches again and replaces the key', async () => {
    axiosInstance.get.mockResolvedValue({ data: { data: SUMMARY } });
    const store = makeStore();
    await store.dispatch(fetchPPCKPISummary(W));
    await store.dispatch(fetchPPCKPISummary({ startDate: '2026-11-01', endDate: '2026-11-30' }));
    expect(axiosInstance.get).toHaveBeenCalledTimes(2);
    expect(store.getState().ppcCampaignAnalysis.summary.lastRangeKey).toBe('2026-11-01__2026-11-30');
  });
});
