/**
 * Ads API spend and ad sales for the EXACT window a page is showing (never another window's), plus
 * whether the Ads API has any data for it. One source for the Dashboard's profit card and the
 * Profitability page, so the two cannot disagree for a picked range.
 *
 * It asks for the window's summary when the stored one is for another window (same window = same
 * cache key, so a page that already requested it does not repeat the request).
 */
import { useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  fetchPPCKPISummary,
  selectPPCKPISummary,
  selectPPCKPISummaryLoading,
  selectPPCKPISummaryError,
  selectPPCKPISummaryRangeKey,
} from '../redux/slices/PPCCampaignAnalysisSlice.js';
import { selectPpcKpiForRange } from '../utils/dashboardPpcWindow.js';

/**
 * @param {{ ready: boolean, startDate: string|null, endDate: string|null, calendarMode?: string }} window
 * @returns {{ ppcKpi: object, adsDataPresent: boolean, apiSpend: number, apiSales: number, waiting: boolean }}
 */
export default function useAdSpendForWindow({ ready, startDate, endDate, calendarMode = 'default' }) {
  const dispatch = useDispatch();
  const kpiSummary = useSelector(selectPPCKPISummary);
  const kpiLoading = useSelector(selectPPCKPISummaryLoading);
  const kpiError = useSelector(selectPPCKPISummaryError);
  const kpiRangeKey = useSelector(selectPPCKPISummaryRangeKey);

  const ppcKpi = useMemo(() => selectPpcKpiForRange({
    kpiSummary,
    kpiRangeKey,
    kpiLoading,
    kpiError,
    startDate: ready ? startDate : null,
    endDate: ready ? endDate : null,
    calendarMode,
  }), [kpiSummary, kpiRangeKey, kpiLoading, kpiError, ready, startDate, endDate, calendarMode]);

  // The Ads API has data for this window (even if it spent nothing): an ad invoice in the window then
  // bills earlier spend and is not this window's cost.
  const adsDataPresent = ppcKpi.matches && Number(ppcKpi.summary?.dataAvailability?.ppcDaysWithData) > 0;

  useEffect(() => {
    if (!ready) return;
    if (ppcKpi.matches || kpiLoading || kpiError) return;
    dispatch(fetchPPCKPISummary({ startDate, endDate }));
  }, [dispatch, ready, startDate, endDate, ppcKpi.matches, kpiLoading, kpiError]);

  return {
    ppcKpi,
    adsDataPresent,
    apiSpend: ppcKpi.matches ? Number(ppcKpi.summary?.spend) || 0 : 0,
    apiSales: ppcKpi.matches ? Number(ppcKpi.summary?.sales) || 0 : 0,
    waiting: ppcKpi.waiting,
  };
}
