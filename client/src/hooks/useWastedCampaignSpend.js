import { useEffect, useState } from 'react';
import axiosInstance from '../config/axios.config.js';

/**
 * The Wasted Ad Spend card's figure: spend in campaigns (Sponsored Products, Brands, Display)
 * with no purchases in the range — the Amazon Ads console's own view. The Dashboard and the
 * PPC page both read it here so their cards cannot disagree.
 *
 * `noData`: no ads day is stored for the range, so nothing can be judged (the card must not
 * say "$0, none wasted"). `recent`: the part from the last 7 days, where Amazon can still
 * credit purchases to the clicks.
 *
 * @param {{ startDate?: string|null, endDate?: string|null, enabled?: boolean }} options
 */
export function useWastedCampaignSpend({ startDate = null, endDate = null, enabled = true } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setLoading(true);
    setData(null);

    const params = startDate && endDate ? { startDate, endDate } : {};
    axiosInstance
      .get('/api/pagewise/ppc/wasted-campaign-spend', { params })
      .then((res) => {
        if (!cancelled) setData(res.data?.data ?? null);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [startDate, endDate, enabled]);

  return {
    // null when the request failed: callers fall back rather than show a made-up 0.
    total: data ? Number(data.totalWastedSpend) || 0 : null,
    recent: data ? Number(data.recentWastedSpend) || 0 : 0,
    adSpend: data ? Number(data.adSpend) || 0 : 0,
    noData: !!data?.noData,
    campaigns: Array.isArray(data?.campaigns) ? data.campaigns : [],
    loading,
  };
}

export default useWastedCampaignSpend;
