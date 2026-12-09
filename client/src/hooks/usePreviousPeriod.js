import { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import axios from 'axios';
import axiosInstance from '../config/axios.config.js';
import { useWastedCampaignSpend } from './useWastedCampaignSpend.js';
import { previousWindow, ppcMetricsOf, financeFiguresOf } from '../utils/previousPeriod.js';

/**
 * What the Dashboard cards compare themselves with: the same figures for the window of the same
 * length right before the one on screen. It uses the endpoints the page already uses (ad summary,
 * finance dashboard, wasted campaign spend), asked for the earlier dates, and does not touch the
 * Redux caches those pages share (they hold one window at a time).
 *
 * Every field is null while loading or when the earlier window has no data: the cards then show
 * "—" instead of a made-up change.
 *
 * @param {{ startDate?: string|null, endDate?: string|null, enabled?: boolean }} current the window on screen
 */
export default function usePreviousPeriod({ startDate, endDate, enabled = true } = {}) {
  const win = useMemo(() => previousWindow(startDate, endDate), [startDate, endDate]);
  const active = enabled && !!win;
  const cogsValues = useSelector((state) => state.cogs?.cogsValues);
  const country = useSelector((state) => state.marketplace?.selected?.country || state.Dashboard?.DashBoardInfo?.Country || null);

  const [ppc, setPpc] = useState(null);
  const [finance, setFinance] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active) { setPpc(null); setFinance(null); setLoading(false); return undefined; }
    let cancelled = false;
    setLoading(true);
    setPpc(null);
    setFinance(null);

    const root = String(import.meta.env.VITE_BASE_URI || '').replace(/\/$/, '');
    const ppcReq = axiosInstance
      .get('/api/pagewise/ppc/summary', { params: { startDate: win.startDate, endDate: win.endDate } })
      .then((res) => ppcMetricsOf(res.data?.data))
      .catch(() => null);
    const finReq = axios
      .get(`${root}/api/finance-dashboard?startDate=${encodeURIComponent(win.startDate)}&endDate=${encodeURIComponent(win.endDate)}`, { withCredentials: true })
      .then((res) => res.data?.data || null)
      .catch(() => null);

    Promise.all([ppcReq, finReq]).then(([p, f]) => {
      if (cancelled) return;
      setPpc(p);
      setFinance(f);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [active, win?.startDate, win?.endDate]);

  const wasted = useWastedCampaignSpend({
    startDate: win?.startDate || null,
    endDate: win?.endDate || null,
    enabled: active,
  });

  const money = useMemo(() => {
    if (!finance) return null;
    return financeFiguresOf({
      totals: finance.totals,
      metadata: finance.metadata,
      asinWise: finance.asinWise || [],
      overhead: finance.overhead || [],
      ppc,
      cogsValues,
      country,
      reclaimsVat: typeof finance.taxSettings?.reclaimsVat === 'boolean' ? finance.taxSettings.reclaimsVat : null,
    });
  }, [finance, ppc, cogsValues, country]);

  return {
    window: win,
    loading: active && (loading || wasted.loading),
    ppc,
    totalSales: money ? money.totalSales : null,
    grossProfit: money ? money.grossProfit : null,
    // Not "0, nothing wasted" when the earlier window has no ads data at all.
    wastedSpend: wasted.loading || wasted.noData ? null : wasted.total,
  };
}
