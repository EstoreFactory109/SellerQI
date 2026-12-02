/**
 * Which server-side PPC KPI summary (GET /api/pagewise/ppc/summary) the Dashboard's PPC Sales /
 * Ad Spend cards may use for the date window on screen.
 *
 * The summary is aggregated by the server for exactly the window it was asked for, over ANY range.
 * The cards used to be filtered locally from the last-30-days rollup, which cannot answer a range
 * outside those 30 days: it silently fell back to the latest 30-day figure, and a picked range with
 * no ad sales fell through to the legacy 30-day figure — so the numbers looked frozen.
 */

/** The cache key the PPC summary slice stores for a window (see fetchPPCKPISummary). */
export const ppcRangeKey = (startDate, endDate) => `${startDate || 'default'}__${endDate || 'default'}`;

/**
 * @param {object} args
 * @param {object|null} args.kpiSummary   state.ppcCampaignAnalysis.summary.data
 * @param {string|null} args.kpiRangeKey  state.ppcCampaignAnalysis.summary.lastRangeKey (the window it was fetched for)
 * @param {boolean}     args.kpiLoading
 * @param {string|null} args.kpiError     the summary request's error, if it failed (then nothing is awaited)
 * @param {string|null} args.startDate    the window the Dashboard is showing (null/null = default window)
 * @param {string|null} args.endDate
 * @param {string}      args.calendarMode 'default' | 'last7' | 'last14' | 'custom'
 * @returns {{ matches: boolean, hasData: boolean, userPickedRange: boolean, summary: object|null }}
 *   matches         the stored summary is for the window on screen (and not mid-reload)
 *   hasData         ...and that window has PPC data (use summary as is)
 *   userPickedRange the user chose a range (7 / 14 days, custom) rather than the default window
 *   waiting         a window is on screen, its summary has not arrived yet (loading, or the stored one
 *                   is for another window) and the request has not failed: show a skeleton, not
 *                   another window's numbers
 *   summary         the summary when it matches, else null
 */
export function selectPpcKpiForRange({ kpiSummary, kpiRangeKey, kpiLoading = false, kpiError = null, startDate = null, endDate = null, calendarMode = 'default' } = {}) {
  const hasWindow = Boolean(startDate && endDate);
  const wantedKey = hasWindow ? ppcRangeKey(startDate, endDate) : ppcRangeKey();
  const matches = Boolean(kpiSummary) && !kpiLoading && kpiRangeKey === wantedKey;
  const hasData = matches && (
    (kpiSummary.dataAvailability?.ppcDaysWithData ?? 0) > 0
    || (kpiSummary.spend ?? 0) > 0
    || (kpiSummary.sales ?? 0) > 0
  );
  const userPickedRange = hasWindow && (calendarMode || 'default') !== 'default';
  const waiting = hasWindow && !matches && !kpiError;
  return { matches, hasData, userPickedRange, waiting, summary: matches ? kpiSummary : null };
}
