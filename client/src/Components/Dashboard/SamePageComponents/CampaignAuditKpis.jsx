import React, { useMemo } from 'react';
import { motion } from 'framer-motion';
import { TrendingUp, DollarSign, Gauge, Package, Target, Eye, MousePointerClick, Percent, Coins, ShoppingCart, Ban } from 'lucide-react';
import { COLORS, InfoTooltip, StatCard, SectionHeading, SectionBox } from '../../Shared/index.js';
import { SkeletonBar } from '../../Skeleton/Skeleton.jsx';
import { formatCurrencyWithLocale } from '../../../utils/currencyUtils.js';
import { computeTacos, formatPercentOrNA } from '../../../utils/ppcKpis.js';
import { pctChange } from '../../../utils/previousPeriod.js';

/**
 * Builds the 10 Campaign Audit KPI boxes (6 primary + 4 engagement mini-stats).
 * Shared by the Campaign Audit page and the Dashboard so both always show the same figures.
 *
 * `ppcKPISummary` (date-range aggregate from /api/pagewise/ppc/summary) is the authoritative
 * source; `ppcSummary` and `sponsoredAdsMetrics` are zero-data fallbacks for accounts that
 * haven't been ingested yet.
 *
 * `range` (the Dashboard passes selectPpcKpiForRange's result): when it says the summary IS the
 * window on screen, that summary is used as it is — all zeros included — and neither the 30-day
 * fallbacks nor the default-window sales totals are used, so a picked range never shows another
 * window's numbers. Without `range` (Campaign Audit page) nothing changes.
 */
export const buildCampaignAuditKpis = ({
  ppcKPISummary,
  ppcSummary,
  sponsoredAdsMetrics,
  info,
  currency,
  totalWastedSpend = 0,
  // No ads day stored for the range: nothing could be judged, so the card shows "—", not "$0".
  wastedNoData = false,
  // Part of the wasted spend from the last 7 days (Amazon can still credit purchases to it).
  wastedRecent = 0,
  range = null,
}) => {
  const exactRange = Boolean(range?.matches && ppcKPISummary);
  let spend = 0;
  let ppcSales = 0;
  let unitsSold = 0;
  let tacos = null; // null = compute on-frontend if backend didn't provide it
  let impressions = 0;
  let clicks = 0;
  let ctr = null; // null = derive from clicks/impressions
  let cpc = null;
  let roas = null;

  if (exactRange || (ppcKPISummary && (ppcKPISummary.spend > 0 || ppcKPISummary.sales > 0 || ppcKPISummary.unitsSold > 0))) {
    // PRIMARY: date-range aggregate from /api/pagewise/ppc/summary
    spend = Number(ppcKPISummary.spend || 0);
    ppcSales = Number(ppcKPISummary.sales || 0);
    unitsSold = Number(ppcKPISummary.unitsSold || 0);
    tacos = ppcKPISummary.tacos != null ? Number(ppcKPISummary.tacos) : null;
    impressions = Number(ppcKPISummary.impressions || 0);
    clicks = Number(ppcKPISummary.clicks || 0);
    ctr = ppcKPISummary.ctr != null ? Number(ppcKPISummary.ctr) : null;
    cpc = ppcKPISummary.cpc != null ? Number(ppcKPISummary.cpc) : null;
    roas = ppcKPISummary.roas != null ? Number(ppcKPISummary.roas) : null;
  } else if (ppcSummary?.totalSpend > 0 || ppcSummary?.totalSales > 0) {
    // Fallback 1: PPCMetrics model rollup (no date filter)
    spend = Number(ppcSummary.totalSpend || 0);
    ppcSales = Number(ppcSummary.totalSales || 0);
    unitsSold = Number(ppcSummary.totalUnits || 0);
    impressions = Number(ppcSummary.totalImpressions || 0);
    clicks = Number(ppcSummary.totalClicks || 0);
  } else {
    // Fallback 2: legacy sponsoredAdsMetrics (e.g. first-load / not-yet-ingested users)
    const adsPPCSpend = Number(sponsoredAdsMetrics?.totalCost || 0);
    spend = adsPPCSpend > 0 ? adsPPCSpend : Number(info?.accountFinance?.ProductAdsPayment || 0);
    ppcSales = Number(sponsoredAdsMetrics?.totalSalesIn30Days || 0);
    unitsSold = Number(sponsoredAdsMetrics?.totalProductsPurchased || 0);
    impressions = Number(sponsoredAdsMetrics?.totalImpressions || 0);
    clicks = Number(sponsoredAdsMetrics?.totalClicks || 0);
  }

  const acos = ppcSales > 0 ? (spend / ppcSales) * 100 : 0;

  // Real total-sales figure (all channels, same window as PPC sales) — prefer
  // the backend's own aggregate over back-deriving one from TACoS.
  // null = no sales data at all (TotalWeeklySale is null with no finance data).
  let totalSales = ppcKPISummary?.totalSales != null ? Number(ppcKPISummary.totalSales) : null;
  // The window's own total sales only: info.TotalSales / TotalWeeklySale are the default window's.
  // No sales in the window = no TACoS (the server answers 0 there, which would read as "0%").
  if (exactRange && !(totalSales > 0)) { totalSales = null; tacos = null; }
  if (!totalSales && !exactRange) {
    const totalSalesData = info?.TotalSales;
    if (Array.isArray(totalSalesData) && totalSalesData.length > 0) {
      totalSales = totalSalesData.reduce((sum, item) => sum + (parseFloat(item.TotalAmount) || 0), 0);
    } else if (info?.TotalWeeklySale != null) {
      totalSales = Number(info.TotalWeeklySale);
    }
  }

  // TACoS: prefer the backend value; otherwise derive it from total sales. With no sales it is
  // "not available" (shown as —), never 0% or infinity.
  tacos = computeTacos({ backendTacos: tacos, spend, totalSales });

  // Derive engagement KPIs locally if backend didn't supply them (fallback paths).
  if (ctr == null) ctr = impressions > 0 ? (clicks / impressions) * 100 : 0;
  if (cpc == null) cpc = clicks > 0 ? spend / clicks : 0;
  if (roas == null) roas = spend > 0 ? ppcSales / spend : 0;

  // Real captions — only shown when there's real data behind them (no invented numbers).
  const pctOfTotalSales = totalSales > 0 ? (ppcSales / totalSales) * 100 : null;
  const wastedSpendCaption = totalWastedSpend > 0
    ? `${formatCurrencyWithLocale(totalWastedSpend, currency)} wasted`
    : null;

  const primary = [
    {
      label: 'PPC Sales',
      value: formatCurrencyWithLocale(ppcSales, currency),
      icon: TrendingUp,
      caption: pctOfTotalSales != null ? `${pctOfTotalSales.toFixed(0)}% of total sales` : null,
    },
    {
      label: 'Ad Spend',
      value: formatCurrencyWithLocale(spend, currency),
      icon: DollarSign,
      caption: wastedSpendCaption,
      captionColor: wastedSpendCaption ? '#F2686C' : undefined,
    },
    {
      label: 'ACoS',
      value: `${acos.toFixed(2)}%`,
      icon: Gauge,
      valueColor: acos > 25 ? '#F2686C' : undefined,
      caption: 'Healthy: under 25%',
      tooltip: 'Ad cost as % of ad sales. Lower is better.',
    },
    {
      label: 'TACoS',
      value: formatPercentOrNA(tacos),
      icon: Gauge,
      valueColor: tacos != null && tacos > 15 ? COLORS.watch : undefined,
      caption: 'Share of total sales driven by ads',
      tooltip: 'Ad spend as % of total sales — how dependent the business is on ads.',
    },
    {
      label: 'ROAS',
      value: `${roas.toFixed(2)}x`,
      icon: Target,
      valueColor: roas >= 4 ? COLORS.good : undefined,
      caption: 'Healthy: above 4x',
      tooltip: `Return on ad spend — sales earned per ${currency || '$'}1 spent.`,
    },
    {
      label: 'Units from Ads',
      value: `${Number(unitsSold || 0).toLocaleString()}`,
      icon: Package,
    },
  ];

  const mini = [
    { label: 'Impressions', value: `${Number(impressions || 0).toLocaleString()}`, icon: Eye },
    { label: 'Clicks', value: `${Number(clicks || 0).toLocaleString()}`, icon: MousePointerClick },
    { label: 'CTR', value: `${Number(ctr || 0).toFixed(2)}%`, icon: Percent },
    { label: 'CPC', value: formatCurrencyWithLocale(cpc, currency), icon: Coins },
  ];

  // Data-driven one-liners for the Dashboard cards. Every figure is computed from the numbers
  // above (or the summary's own order/day counts), and each note is absent when the data to
  // back it isn't there — nothing here is a fixed marketing line.
  const money = (v) => formatCurrencyWithLocale(v, currency);
  const orders = ppcKPISummary?.orders != null ? Number(ppcKPISummary.orders) : null;
  const days = Number(ppcKPISummary?.dataAvailability?.ppcDaysWithData) || (Array.isArray(ppcKPISummary?.timeseries) ? ppcKPISummary.timeseries.length : 0);
  const notes = {
    salesVsSpend: spend > 0 || ppcSales > 0
      ? `${ppcSales - spend >= 0 ? `${money(ppcSales - spend)} left` : `${money(spend - ppcSales)} short`} after ad spend, before product costs`
      : null,
    acos: ppcSales > 0 ? (acos > 25 ? `ACoS is above the 25% healthy mark` : `ACoS is within the 25% healthy mark`) : null,
    roas: spend > 0
      ? (roas >= 4 ? 'Strong — above the 4x healthy mark'
        : roas >= 1 ? 'Covers ad spend, but below the 4x healthy mark'
        : "Ad sales don't cover ad spend yet")
      : null,
    units: unitsSold > 0
      ? `${money(spend / unitsSold)} ad cost per unit${orders ? ` · ${orders.toLocaleString()} orders` : ''}`
      : null,
    impressions: impressions > 0 && days > 0 ? `About ${Math.round(impressions / days).toLocaleString()} shown per day` : null,
    clicks: clicks > 0 ? (orders ? `About ${((orders / clicks) * 100).toFixed(1)}% of clicks became orders` : unitsSold ? `About ${Math.round((unitsSold / clicks) * 100)} units per 100 clicks` : null) : null,
    ctr: ctr > 0 ? `About 1 in ${Math.max(1, Math.round(100 / ctr)).toLocaleString()} shoppers who saw your ads clicked` : null,
    cpc: clicks > 0 && spend > 0 ? `${money(spend)} spent across ${clicks.toLocaleString()} clicks` : null,
  };

  // Nothing recorded at all -> say so on every card instead of leaving them blank.
  const noActivity = spend <= 0 && impressions <= 0 && clicks <= 0 ? 'No ad activity recorded for this period' : null;
  Object.keys(notes).forEach((k) => { notes[k] = notes[k] || noActivity; });

  return {
    notes,
    currency,
    // The figures themselves (not text), for comparing with the previous period.
    raw: { spend, sales: ppcSales, acos, tacos, roas, unitsSold, orders, impressions, clicks, ctr, cpc },
    adsSharePct: pctOfTotalSales,
    primary,
    mini,
    roas,
    spend,
    ppcSales,
    acos,
    wastedSpend: totalWastedSpend,
    wastedNoData,
    wastedRecent,
    wastedRecentValue: formatCurrencyWithLocale(wastedRecent, currency),
    wastedSpendValue: wastedNoData ? '—' : formatCurrencyWithLocale(totalWastedSpend, currency),
    wastedPctOfSpend: !wastedNoData && spend > 0 ? (totalWastedSpend / spend) * 100 : null,
  };
};

export const useCampaignAuditKpis = (args) => {
  const { ppcKPISummary, ppcSummary, sponsoredAdsMetrics, info, currency, totalWastedSpend, wastedNoData, wastedRecent, range } = args;
  return useMemo(
    () => buildCampaignAuditKpis({ ppcKPISummary, ppcSummary, sponsoredAdsMetrics, info, currency, totalWastedSpend, wastedNoData, wastedRecent, range }),
    [ppcKPISummary, ppcSummary, sponsoredAdsMetrics, info?.TotalSales, info?.TotalWeeklySale, info?.accountFinance, currency, totalWastedSpend, wastedNoData, wastedRecent, range?.matches],
  );
};

/**
 * The Wasted Ad Spend card's note. It says "nothing wasted" only when there was ad data to judge,
 * and says when part of the spend is too recent for Amazon to have credited every purchase.
 */
export const wastedFootnote = (kpiData, hasWaste = kpiData.wastedSpend > 0) => {
  if (kpiData.wastedNoData) return 'No ad data for this range yet, so wasted spend cannot be worked out.';
  if (!hasWaste) return 'Every campaign that spent got at least one purchase in this period.';
  const parts = [];
  if (kpiData.wastedPctOfSpend != null) parts.push(`${kpiData.wastedPctOfSpend.toFixed(0)}% of your ad spend`);
  if (kpiData.wastedRecent > 0) {
    parts.push(kpiData.wastedRecent >= kpiData.wastedSpend - 0.005
      ? 'all of it from the last 7 days: Amazon can still credit purchases to these clicks'
      : `${kpiData.wastedRecentValue} of it from the last 7 days: Amazon can still credit purchases to these clicks`);
  }
  return parts.join(' · ') || undefined;
};

// Dashboard card — same anatomy as the Performance KPI cards (label + plain meaning + info icon,
// big value, divider, footnote). `rows` gives the two-value variant (e.g. PPC Sales & Ad Spend).
/** Thin proportion bar: `pct` of the track filled in `color`, with a label under each end. */
export const MiniBar = ({ pct, color, leftLabel, rightLabel }) => {
  const width = Math.max(0, Math.min(100, Number(pct) || 0));
  return (
    <div className="w-full">
      <div className="h-[8px] rounded-full overflow-hidden" style={{ background: COLORS.border }}>
        <div className="h-full rounded-full" style={{ width: `${width}%`, background: color }} />
      </div>
      {(leftLabel || rightLabel) && (
        <div className="flex items-center justify-between gap-2 mt-1.5 text-xs" style={{ color: COLORS.textMuted }}>
          <span>{leftLabel}</span>
          <span>{rightLabel}</span>
        </div>
      )}
    </div>
  );
};

const DashboardCard = ({ label, meaning, tooltip, value, valueColor, rows, footnote, visual }) => (
  <div className="rounded-2xl border p-5 flex flex-col gap-2.5" style={{ background: COLORS.surface, borderColor: COLORS.border }}>
    <div className="flex items-start gap-2 min-h-[32px]">
      <div>
        <div className="text-sm font-semibold uppercase tracking-wide" style={{ color: COLORS.textSecondary }}>{label}</div>
        {meaning && <div className="text-xs mt-0.5" style={{ color: COLORS.textMuted }}>{meaning}</div>}
      </div>
      {tooltip && <div className="ml-auto"><InfoTooltip text={tooltip} position="right" /></div>}
    </div>
    {rows ? (
      <div className="flex flex-col gap-2">
        {rows.map((row, i) => (
          <React.Fragment key={row.label}>
            {i > 0 && <div className="h-px" style={{ background: COLORS.border }} />}
            <div className="flex items-baseline justify-between gap-3">
              <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted }}>{row.label}</div>
              <div className="text-2xl font-bold tracking-tight tabular-nums" style={{ color: row.color || COLORS.textPrimary }}>{row.value}</div>
            </div>
          </React.Fragment>
        ))}
      </div>
    ) : (
      <div className="text-2xl font-bold tracking-tight tabular-nums" style={{ color: valueColor || COLORS.textPrimary }}>{value}</div>
    )}
    {visual}
    {footnote && (
      <>
        <div className="h-px" style={{ background: COLORS.border }} />
        <div className="text-sm" style={{ color: COLORS.textMuted }}>{footnote}</div>
      </>
    )}
  </div>
);

const MEANINGS = {
  ROAS: 'Return on ad spend',
  'Units from Ads': 'Units sold through your ads',
  Impressions: 'Times your ads were shown',
  Clicks: 'Shoppers who clicked your ads',
  CTR: 'Clicks as % of impressions',
  CPC: 'Average cost per click',
};

/**
 * The Dashboard's Ads and Reach & traffic cards: small cards in Bid Bison's style (StatCard), each
 * with the previous period's figure and a red / green up-or-down badge. `previous` is
 * hooks/usePreviousPeriod's result (or null); a figure it has no value for shows "—".
 */
// Side by side when the page is wide enough for two boxes of three cards, stacked when it is not.
const BOXES = 'grid grid-cols-1 min-[1360px]:grid-cols-2 gap-4';

const DashboardLayout = ({ kpiData, loading, groupLabels, previous = null, previousLoading = false }) => {
  const { currency } = kpiData;
  // Two Bid Bison style boxes side by side, each with its own heading and 6 cards in 3 columns x 2 rows.
  const gridClass = 'grid grid-cols-2 sm:grid-cols-3 gap-2.5';
  const boxHeading = (title, subtitle) => groupLabels && <SectionHeading size="sm" className="mb-3" title={title} subtitle={subtitle} />;

  if (loading) {
    return (
      <div className={BOXES}>
        <SectionBox>
          {boxHeading('Spend & returns', 'What your ads earned and what they cost.')}
          <div className={gridClass}>{[0, 1, 2, 3, 4, 5].map((i) => <StatCard key={i} dense loading />)}</div>
        </SectionBox>
        <SectionBox>
          {boxHeading('Reach & traffic', 'How many shoppers saw and clicked your ads.')}
          <div className={gridClass}>{[0, 1, 2, 3, 4, 5].map((i) => <StatCard key={i} dense loading />)}</div>
        </SectionBox>
      </div>
    );
  }

  const cur = kpiData.raw || {};
  const prev = previous?.ppc || null;
  const money = (v) => formatCurrencyWithLocale(v, currency);
  const num = (v) => Number(v || 0).toLocaleString();
  const pct2 = (v) => `${Number(v || 0).toFixed(2)}%`;

  // One card from a figure that exists in both periods: prev text + change.
  const compared = (key, format, goodWhen) => ({
    prev: prev && prev[key] != null ? format(prev[key]) : undefined,
    prevLoading: previousLoading,
    change: prev ? pctChange(cur[key], prev[key]) : null,
    goodWhen,
  });
  const note = (...parts) => parts.filter(Boolean).join(' ');

  const hasWaste = kpiData.wastedSpend > 0;
  const wastedPrev = previous?.wastedSpend;

  const ads = [
    { label: 'PPC Sales', icon: TrendingUp, value: money(cur.sales), tooltip: note('What your ads earned.', kpiData.notes.salesVsSpend), ...compared('sales', money, 'up') },
    { label: 'Ad Spend', icon: DollarSign, value: money(cur.spend), tooltip: 'What your ads cost, as the Amazon Ads API reports it for this period.', ...compared('spend', money, 'up') },
    { label: 'ACoS', icon: Gauge, value: pct2(cur.acos), tooltip: note('Ad cost as a share of ad sales. Lower is better. Healthy: under 25%.', kpiData.notes.acos), ...compared('acos', pct2, 'down') },
    { label: 'TACoS', icon: Gauge, value: formatPercentOrNA(cur.tacos), tooltip: 'Ad spend as a share of ALL your sales: how dependent the business is on ads. Lower is better.', ...compared('tacos', formatPercentOrNA, 'down') },
    { label: 'ROAS', icon: Target, value: `${Number(cur.roas || 0).toFixed(2)}x`, tooltip: note('Return on ad spend: sales earned per 1 spent. Healthy: above 4x.', kpiData.notes.roas), ...compared('roas', (v) => `${Number(v).toFixed(2)}x`, 'up') },
    {
      label: 'Wasted Ad Spend',
      icon: Ban,
      value: kpiData.wastedSpendValue,
      tooltip: note('Spend in campaigns with no purchases in these dates, the same view as the Amazon Ads console.', wastedFootnote(kpiData, hasWaste)),
      prev: wastedPrev != null ? money(wastedPrev) : undefined,
      prevLoading: previousLoading,
      change: wastedPrev != null && !kpiData.wastedNoData ? pctChange(kpiData.wastedSpend, wastedPrev) : null,
      goodWhen: 'down',
    },
  ];

  const reach = [
    { label: 'Impressions', icon: Eye, value: num(cur.impressions), tooltip: note(MEANINGS.Impressions + '.', kpiData.notes.impressions), ...compared('impressions', num, 'up') },
    { label: 'Clicks', icon: MousePointerClick, value: num(cur.clicks), tooltip: note(MEANINGS.Clicks + '.', kpiData.notes.clicks), ...compared('clicks', num, 'up') },
    { label: 'CTR', icon: Percent, value: pct2(cur.ctr), tooltip: note(MEANINGS.CTR + '.', kpiData.notes.ctr), ...compared('ctr', pct2, 'up') },
    { label: 'CPC', icon: Coins, value: money(cur.cpc), tooltip: note(MEANINGS.CPC + '. Lower is better.', kpiData.notes.cpc), ...compared('cpc', money, 'down') },
    { label: 'Units from Ads', icon: Package, value: num(cur.unitsSold), tooltip: note(MEANINGS['Units from Ads'] + '.', kpiData.notes.units), ...compared('unitsSold', num, 'up') },
    { label: 'Orders from Ads', icon: ShoppingCart, value: cur.orders != null ? num(cur.orders) : '—', tooltip: 'Orders placed through your ads in this period.', ...(cur.orders != null ? compared('orders', num, 'up') : { change: null }) },
  ];

  return (
    <div className={BOXES}>
      <SectionBox>
        {boxHeading('Spend & returns', 'What your ads earned and what they cost.')}
        <div className={gridClass}>
          {ads.map((c) => <StatCard key={c.label} dense {...c} />)}
        </div>
      </SectionBox>
      <SectionBox>
        {boxHeading('Reach & traffic', 'How many shoppers saw and clicked your ads.')}
        <div className={gridClass}>
          {reach.map((c) => <StatCard key={c.label} dense {...c} />)}
        </div>
      </SectionBox>
    </div>
  );
};

/**
 * `variant="dashboard"` renders the Performance-card style with PPC Sales + Ad Spend and
 * ACoS + TACoS merged; the default compact layout is what the Campaign Audit page uses.
 * `groupLabels` adds the small sub-headings (dashboard only).
 */
const CampaignAuditKpis = ({ kpiData, loading, groupLabels = false, variant = 'compact', previous = null, previousLoading = false }) => {
  if (variant === 'dashboard') return <DashboardLayout kpiData={kpiData} loading={loading} groupLabels={groupLabels} previous={previous} previousLoading={previousLoading} />;
  return (
  <>
    <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '12px', marginBottom: '10px' }}>
      {loading ? (
        Array.from({ length: 6 }).map((_, index) => (
          <motion.div
            key={`skeleton-${index}`}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: index * 0.05 }}
            className="transition-all duration-300 h-full flex flex-col"
            style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}`, borderRadius: '12px', padding: '14px 16px' }}
            aria-hidden
          >
            <div className="mb-2 flex-shrink-0">
              <SkeletonBar height="0.75rem" width="70%" className="bg-[#1B202A]" />
            </div>
            <div className="mt-auto">
              <SkeletonBar height="1.25rem" width="55%" className="bg-[#1B202A]" />
            </div>
          </motion.div>
        ))
      ) : (
        kpiData.primary.map((kpi, index) => {
          const Icon = kpi.icon;
          return (
            <motion.div
              key={kpi.label}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: index * 0.1 }}
              className="transition-all duration-300 h-full flex flex-col"
              style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}`, borderRadius: '12px', padding: '14px 16px' }}
            >
              <div className="flex items-center gap-1.5 mb-2 flex-shrink-0">
                {Icon && <Icon className="w-3.5 h-3.5 flex-shrink-0" style={{ color: COLORS.textMuted }} />}
                <span className="text-[11px] font-semibold uppercase tracking-wide truncate flex-1" style={{ color: COLORS.textSecondary }}>{kpi.label}</span>
                {kpi.tooltip && <InfoTooltip text={kpi.tooltip} />}
              </div>
              <div className="mt-auto">
                <div className="text-[22px] font-bold leading-tight truncate" style={{ color: kpi.valueColor || COLORS.textPrimary }}>{kpi.value}</div>
                {kpi.caption && (
                  <div className="text-xs mt-1.5 truncate" style={{ color: kpi.captionColor || COLORS.textMuted }}>{kpi.caption}</div>
                )}
              </div>
            </motion.div>
          );
        })
      )}
    </div>

    {!loading && (
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '12px', marginBottom: '10px' }}>
        {kpiData.mini.map((kpi) => (
          <div
            key={kpi.label}
            className="flex items-baseline justify-between"
            style={{ border: `1px solid ${COLORS.border}`, borderRadius: '10px', background: COLORS.bgBase, padding: '11px 14px' }}
          >
            <span className="text-xs" style={{ color: COLORS.textSecondary }}>{kpi.label}</span>
            <span className="text-[15px] font-semibold" style={{ color: COLORS.textPrimary }}>{kpi.value}</span>
          </div>
        ))}
      </div>
    )}
  </>
  );
};

export default CampaignAuditKpis;
