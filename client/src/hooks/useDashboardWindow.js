import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import axiosInstance from '../config/axios.config.js';

/**
 * The date window the Dashboard is showing, for any page.
 *
 * The Dashboard's state holds it (and the seller's picked range) only once the Dashboard has loaded, so a page
 * opened first (Reimbursement, Tasks) used to know nothing and said "Last 30 Days". When the Dashboard state
 * has no dates, this asks for the same default window the Dashboard uses (the marketplace's last data pull,
 * GET /api/finance-dashboard/date-range). One request per marketplace, shared by every caller and kept for a
 * few minutes. Nothing known (request failed, no data pull yet) -> null dates, and callers keep their old fallback.
 *
 * @param {{ enabled?: boolean }} [options] - pass enabled: false on pages that must not call the API (demo)
 * @returns {{ calendarMode: string, startDate: string|null, endDate: string|null }}
 */
const TTL_MS = 5 * 60 * 1000;
const cache = new Map(); // marketplace key -> { value: {startDate,endDate}|null, at }
const inflight = new Map(); // marketplace key -> Promise

const asYmd = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

function loadDefaultWindow(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value);
  if (inflight.has(key)) return inflight.get(key);
  const p = axiosInstance.get('/api/finance-dashboard/date-range')
    .then((res) => {
      const d = res?.data?.data;
      const startDate = asYmd(d?.startDate);
      const endDate = asYmd(d?.endDate);
      const value = startDate && endDate ? { startDate, endDate } : null;
      cache.set(key, { value, at: Date.now() });
      return value;
    })
    .catch(() => null) // not cached: the next page that asks tries again
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** For tests: forget every cached window. */
export const resetDashboardWindowCache = () => { cache.clear(); inflight.clear(); };

export default function useDashboardWindow({ enabled = true } = {}) {
  const info = useSelector((state) => state.Dashboard?.DashBoardInfo);
  const selected = useSelector((state) => state.marketplace?.selected);
  const key = selected?.country && selected?.region ? `${selected.country}-${selected.region}` : 'current';
  const dashboardHasDates = Boolean(info?.startDate && info?.endDate);
  const [fetched, setFetched] = useState({ key: null, value: null });

  useEffect(() => {
    if (!enabled || dashboardHasDates) return undefined;
    let cancelled = false;
    loadDefaultWindow(key).then((value) => { if (!cancelled) setFetched({ key, value }); });
    return () => { cancelled = true; };
  }, [enabled, dashboardHasDates, key]);

  if (dashboardHasDates) {
    return { calendarMode: info.calendarMode || 'default', startDate: info.startDate, endDate: info.endDate };
  }
  // A window fetched for another marketplace is never used for this one.
  const value = enabled && fetched.key === key ? fetched.value : null;
  return { calendarMode: 'default', startDate: value?.startDate || null, endDate: value?.endDate || null };
}
