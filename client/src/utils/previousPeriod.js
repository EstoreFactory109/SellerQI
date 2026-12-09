import { parseLocalDate } from './dateUtils.js';
import { computeTacos } from './ppcKpis.js';
import { computeMoneySlices } from './moneySlices.js';
import { computeTotalCogs } from './cogsCalculations.js';
import { chooseAdCost, overheadExpenseItems } from './adBilling.js';
import { hasFinanceDashboardData } from './financeDashboardData.js';

/**
 * Pieces for the "vs the previous period" read-out on the Dashboard cards.
 * Everything here is pure: the hook (hooks/usePreviousPeriod.js) fetches, this decides.
 */

const pad = (n) => String(n).padStart(2, '0');
const toYmd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * The window of the same length that ends the day before `startDate` (inclusive days):
 * Dec 1-30 -> Nov 1-30. null when either date is missing.
 */
export function previousWindow(startDate, endDate) {
  if (!startDate || !endDate) return null;
  const start = parseLocalDate(String(startDate).slice(0, 10));
  const end = parseLocalDate(String(endDate).slice(0, 10));
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return null;
  const days = Math.round((end - start) / 86400000) + 1;
  const prevEnd = new Date(start);
  prevEnd.setDate(prevEnd.getDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevStart.getDate() - (days - 1));
  return { startDate: toYmd(prevStart), endDate: toYmd(prevEnd), days };
}

/**
 * Percent change from `prev` to `cur`. null (shown as "—") when either is not a number or there
 * is nothing to compare with (prev = 0): never Infinity, never an invented figure.
 */
export function pctChange(cur, prev) {
  const c = Number(cur);
  const p = Number(prev);
  if (cur == null || prev == null || !Number.isFinite(c) || !Number.isFinite(p) || p === 0) return null;
  return ((c - p) / Math.abs(p)) * 100;
}

/**
 * Whether a change is good or bad news. `goodWhen`: 'up' (sales), 'down' (ACoS, CPC, wasted spend).
 * Returns 'good' | 'bad' | 'flat' | null (no comparison).
 */
export function changeTone(pct, goodWhen = 'up') {
  if (pct == null || !Number.isFinite(pct)) return null;
  if (Math.abs(pct) < 0.05) return 'flat';
  const up = pct > 0;
  return (goodWhen === 'up') === up ? 'good' : 'bad';
}

/** "12.3%" / "1.2k%" — the size of a change, without its sign (the arrow carries that). */
export function formatChange(pct) {
  const a = Math.abs(pct);
  if (a >= 1000) return `${(a / 1000).toFixed(1)}k%`;
  return `${a.toFixed(a >= 100 ? 0 : 1)}%`;
}

/**
 * The raw ad figures of a /api/pagewise/ppc/summary answer, worked out the way
 * buildCampaignAuditKpis works them out (same fallbacks), so the previous period and the
 * current one are comparable. null when there is no summary.
 */
export function ppcMetricsOf(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const spend = Number(summary.spend || 0);
  const sales = Number(summary.sales || 0);
  const impressions = Number(summary.impressions || 0);
  const clicks = Number(summary.clicks || 0);
  const totalSales = summary.totalSales != null && Number(summary.totalSales) > 0 ? Number(summary.totalSales) : null;
  return {
    spend,
    sales,
    unitsSold: Number(summary.unitsSold || 0),
    orders: summary.orders != null ? Number(summary.orders) : null,
    impressions,
    clicks,
    acos: sales > 0 ? (spend / sales) * 100 : 0,
    tacos: computeTacos({ backendTacos: totalSales ? summary.tacos : null, spend, totalSales }),
    roas: summary.roas != null ? Number(summary.roas) : (spend > 0 ? sales / spend : 0),
    ctr: summary.ctr != null ? Number(summary.ctr) : (impressions > 0 ? (clicks / impressions) * 100 : 0),
    cpc: summary.cpc != null ? Number(summary.cpc) : (clicks > 0 ? spend / clicks : 0),
    hasAdsDays: Number(summary.dataAvailability?.ppcDaysWithData) > 0,
  };
}

/**
 * Total sales and Gross Profit of a finance-dashboard answer — the same formula the "Where your
 * money goes" bar uses (TotalSales.jsx), so the card and its comparison agree.
 * `ppc` = ppcMetricsOf() of the same window. null when the window has no finance data.
 */
export function financeFiguresOf({ totals, metadata, asinWise, overhead, ppc, cogsValues, country, reclaimsVat }) {
  if (!hasFinanceDashboardData(totals, metadata)) return null;
  const t = totals;
  const totalSales = t?.productSales != null ? Number(t.productSales) : 0;
  const adChoice = chooseAdCost({
    apiSpend: ppc?.spend || 0,
    adsDataPresent: !!ppc?.hasAdsDays,
    perProductSpend: t?.adsSpend,
    overhead,
  });
  const adSpend = adChoice.adSpend;
  const reimbursements = Math.abs(t?.fbaInventoryReimbursement || 0);
  const money = computeMoneySlices(t);
  const cogs = computeTotalCogs(asinWise, cogsValues);
  const overheadVal = overheadExpenseItems(overhead, {
    country, reclaimsVat, adSpend, adsDataPresent: adChoice.adsDataPresent,
  }).reduce((sum, item) => sum + Math.abs(item.amount || 0), 0);
  const grossProfit = totalSales - (money.perAsinExpenses + overheadVal - reimbursements) - adSpend - cogs;
  return { totalSales, grossProfit };
}
