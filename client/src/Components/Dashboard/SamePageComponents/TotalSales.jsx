import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { useSelector, useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import axios from 'axios';
import { formatCurrencyWithLocale } from '../../../utils/currencyUtils.js';
import { resolveProfitabilityQueryDates } from '../../../utils/profitabilityDateRange.js';
import { hasFinanceDashboardData } from '../../../utils/financeDashboardData.js';
import useAdSpendForWindow from '../../../hooks/useAdSpendForWindow.js';
import { fetchCogs } from '../../../redux/slices/cogsSlice.js';
import { computeTotalCogs, computeRowCogs } from '../../../utils/cogsCalculations.js';
import { computeMoneySlices } from '../../../utils/moneySlices.js';
import { computeCostCoverage } from '../../../utils/costCoverage.js';
import { overheadExpenseItems, overheadLabel, chooseAdCost, OVERHEAD_EXPLANATION } from '../../../utils/adBilling.js';
import { SkeletonContent } from '../../../Components/Skeleton/Skeleton.jsx';
import { COLORS, InfoTooltip } from '../../Shared/index.js';

const formatDateWithOrdinal = (dateString) => {
  if (!dateString) return 'N/A';
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const dayNum = date.getDate();
  const monthName = date.toLocaleDateString('en-US', { month: 'long' });
  const getOrdinalSuffix = (d) => {
    if (d > 3 && d < 21) return 'th';
    switch (d % 10) {
      case 1: return 'st';
      case 2: return 'nd';
      case 3: return 'rd';
      default: return 'th';
    }
  };
  return `${dayNum}${getOrdinalSuffix(dayNum)} ${monthName}`;
};

/**
 * Every line behind a slice, and a line for whatever the itemised lines do not account for, so the
 * list always adds up to the amount on the slice (e.g. Sponsored Brands / TV ad spend is not
 * itemised per product, so "PPC Spend" would otherwise show less than its total). The Gross Profit
 * slice is a running total (sales minus everything), not a sum of its lines.
 */
export function itemisedBreakdown(slice) {
  const lines = Array.isArray(slice?.breakdown) ? slice.breakdown : [];
  if (slice?.id === 'grossProfit') return lines;
  // A leading "Total ..." line repeats the slice amount (PPC); it is not an item.
  const items = lines.filter((l) => !/^Total /i.test(String(l.label)));
  const itemised = items.reduce((sum, l) => sum + Math.abs(Number(l.amount) || 0), 0);
  const rest = Math.abs(Number(slice?.displayAmount) || 0) - itemised;
  const remainderLabel = slice?.id === 'ppc'
    ? (items.length > 0 ? 'Sponsored Brands / TV (not itemised per product)' : 'Ad spend, all ad types')
    : 'Other (not itemised)';
  return rest > 0.01 ? [...items, { label: remainderLabel, amount: rest }] : items;
}

const HOVER_CLOSE_MS = 150;

const POPUP_WIDTH = 256;
const POPUP_GAP = 4;
const VIEWPORT_MARGIN = 8;

/**
 * Where a popup of `size` goes for an anchor `rect` (viewport coordinates): under the anchor, flipped
 * above it when there is no room below, and never outside the viewport. Pure, so it can be tested.
 */
export function popupPosition(rect, size, viewport, align = 'left') {
  let left = align === 'right' ? rect.right - size.width : rect.left;
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, viewport.width - size.width - VIEWPORT_MARGIN));
  let top = rect.bottom + POPUP_GAP;
  if (top + size.height > viewport.height - VIEWPORT_MARGIN) {
    const above = rect.top - POPUP_GAP - size.height;
    top = above >= VIEWPORT_MARGIN ? above : Math.max(VIEWPORT_MARGIN, viewport.height - size.height - VIEWPORT_MARGIN);
  }
  return { left, top };
}

/**
 * The hover read-out. It is drawn in a floating layer on the page (position: fixed, in document.body), NOT
 * inside the card: inside the card a tall list stuck out below it and made the page taller, so scrolling
 * moved the mouse in and out of the row, the popup showed and hid, the page height changed and the whole
 * thing flickered. A fixed popup never changes the page's size. It is also a read-out only
 * (pointer-events-none), so it never catches the mouse.
 */
const BreakdownPopup = ({ slice, currency, rect, align = 'left' }) => {
  const lines = itemisedBreakdown(slice);
  const ref = useRef(null);
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    if (!ref.current || !rect) return;
    const size = { width: ref.current.offsetWidth || POPUP_WIDTH, height: ref.current.offsetHeight || 0 };
    setPos(popupPosition(rect, size, { width: window.innerWidth, height: window.innerHeight }, align));
  }, [rect, align, slice, lines.length]);

  if (lines.length === 0 || !rect) return null;
  const popup = (
    <div
      ref={ref}
      role="tooltip"
      data-testid={`breakdown-${slice.id}`}
      className="pointer-events-none fixed z-[1000] rounded-lg shadow-xl overflow-hidden"
      style={{
        width: POPUP_WIDTH,
        left: pos ? pos.left : -9999,
        top: pos ? pos.top : 0,
        visibility: pos ? 'visible' : 'hidden', // measured first, then shown in place: no jump
        background: COLORS.surfaceElevated,
        border: `1px solid ${COLORS.borderStrong}`,
      }}
    >
      <div className="px-3 py-2 border-b" style={{ borderColor: COLORS.border }}>
        <p className="m-0 text-[0.6875rem] font-semibold uppercase tracking-wide" style={{ color: COLORS.textSecondary }}>
          {slice.label} — {formatCurrencyWithLocale(slice.displayAmount, currency, 2)}
        </p>
      </div>
      {/* Every line is shown: no inner scrolling, so nothing is hidden below the fold. */}
      <div className="p-2">
        {lines.map((item, idx) => (
          <div key={idx} className="flex items-start justify-between gap-2 px-2 py-1.5 rounded">
            <span className="text-[0.6875rem] break-words" style={{ color: COLORS.textMuted }}>{item.label}</span>
            <span className="text-[0.6875rem] font-medium whitespace-nowrap" style={{ color: item.amount < 0 ? '#F2686C' : COLORS.textSecondary }}>
              {item.amount < 0 ? '-' : ''}{currency}{Math.abs(item.amount).toFixed(2)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(popup, document.body) : null;
};

const TotalSales = ({ onGrossProfitChange } = {}) => {
  const dispatch = useDispatch();
  const calendarMode = useSelector(state => state.Dashboard.DashBoardInfo?.calendarMode);
  const startDate = useSelector(state => state.Dashboard.DashBoardInfo?.startDate);
  const endDate = useSelector(state => state.Dashboard.DashBoardInfo?.endDate);
  const currency = useSelector(state => state.currency?.currency) || '$';
  const cogsValues = useSelector((state) => state.cogs.cogsValues);
  const navigate = useNavigate();

  // Ad spend for Gross Profit: the server's PPC summary for EXACTLY the finance window (the
  // Dashboard requests it for the selected range). It used to be filtered from the rolling
  // last-30-days rollup, which cannot answer a range reaching outside those 30 days.
  // For the ad-billing rules (utils/adBilling.js): which marketplace, and whether the Ads API has
  // data for this window.
  const marketplaceCountry = useSelector((state) => state.marketplace?.selected?.country || state.Dashboard?.DashBoardInfo?.Country || null);

  useEffect(() => {
    dispatch(fetchCogs());
  }, [dispatch]);

  const [financeDateRange, setFinanceDateRange] = useState({ startDate: null, endDate: null, ready: false });
  const [financeDashTotals, setFinanceDashTotals] = useState(null);
  const [financeDashAsinWise, setFinanceDashAsinWise] = useState([]);
  const [financeDashOverhead, setFinanceDashOverhead] = useState([]);
  // The seller's VAT/GST choice for this marketplace (Settings), sent with the finance data.
  const [reclaimsVat, setReclaimsVat] = useState(null);
  const [financeDashMeta, setFinanceDashMeta] = useState(null);
  const [financeLoading, setFinanceLoading] = useState(false);
  // { index, from: 'bar' | 'legend' } — the same list opens from the coloured bar and from the legend row.
  const [hovered, setHovered] = useState(null);
  // Hover with a short grace period: the bar segments and legend rows have small gaps between them, so
  // moving the mouse across them used to close the popup in each gap and reopen it on the next part
  // (flicker). Leaving only closes after HOVER_CLOSE_MS; entering another part switches at once.
  const hoverCloseTimer = useRef(null);
  const openHover = useCallback((next) => {
    if (hoverCloseTimer.current) { clearTimeout(hoverCloseTimer.current); hoverCloseTimer.current = null; }
    setHovered(next);
  }, []);
  const closeHover = useCallback((target) => {
    if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current);
    hoverCloseTimer.current = setTimeout(() => {
      hoverCloseTimer.current = null;
      // Only the part that was left closes; if the mouse already moved to another part, keep that one.
      setHovered((h) => (h && h.index === target.index && h.from === target.from ? null : h));
    }, HOVER_CLOSE_MS);
  }, []);
  useEffect(() => () => { if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current); }, []);
  // Scrolling moves the row away from the mouse: close at once instead of leaving a popup floating where
  // the row was (it reopens when the mouse next moves over a part).
  const isHovering = hovered !== null;
  useEffect(() => {
    if (!isHovering) return undefined;
    const close = () => setHovered(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [isHovering]);

  // Bootstrap date window from DataFetchTracking (same as profitability dashboard)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const root = String(import.meta.env.VITE_BASE_URI || '').replace(/\/$/, '');
        const res = await axios.get(`${root}/api/finance-dashboard/date-range`, { withCredentials: true });
        if (cancelled) return;
        const d = res.data?.data;
        if (d?.startDate && d?.endDate) {
          setFinanceDateRange({ startDate: d.startDate, endDate: d.endDate, ready: true });
        }
      } catch {
        if (!cancelled) setFinanceDateRange((prev) => ({ ...prev, ready: false }));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const effectiveFinanceDates = useMemo(() => {
    const anchorStart = startDate || financeDateRange.startDate;
    const anchorEnd = endDate || financeDateRange.endDate;
    if (!anchorStart || !anchorEnd) {
      return { startDate: null, endDate: null, ready: false };
    }
    return resolveProfitabilityQueryDates({
      calendarMode: calendarMode || 'default',
      startDate: anchorStart,
      endDate: anchorEnd,
    });
  }, [calendarMode, startDate, endDate, financeDateRange]);

  useEffect(() => {
    if (!effectiveFinanceDates.ready) return undefined;

    let cancelled = false;
    const fetchData = async () => {
      setFinanceLoading(true);
      try {
        const root = String(import.meta.env.VITE_BASE_URI || '').replace(/\/$/, '');
        const { startDate: fdStart, endDate: fdEnd } = effectiveFinanceDates;
        const financeDashUrl = `${root}/api/finance-dashboard?startDate=${encodeURIComponent(fdStart)}&endDate=${encodeURIComponent(fdEnd)}`;

        const fdResp = await axios.get(financeDashUrl, { withCredentials: true }).catch(() => null);
        if (cancelled) return;

        if (fdResp?.data?.data) {
          const fd = fdResp.data.data;
          setFinanceDashTotals(fd.totals || null);
          setFinanceDashAsinWise(fd.asinWise || []);
          setFinanceDashOverhead(fd.overhead || []);
          setReclaimsVat(typeof fd.taxSettings?.reclaimsVat === 'boolean' ? fd.taxSettings.reclaimsVat : null);
          setFinanceDashMeta(fd.metadata || null);
        } else {
          setFinanceDashTotals(null);
          setFinanceDashAsinWise([]);
          setFinanceDashOverhead([]);
          setFinanceDashMeta(null);
        }
      } catch (error) {
        console.error('Error fetching finance dashboard data:', error);
        if (!cancelled) {
          setFinanceDashTotals(null);
          setFinanceDashAsinWise([]);
          setFinanceDashOverhead([]);
          setFinanceDashMeta(null);
        }
      } finally {
        if (!cancelled) setFinanceLoading(false);
      }
    };

    fetchData();
    return () => { cancelled = true; };
  }, [effectiveFinanceDates.ready, effectiveFinanceDates.startDate, effectiveFinanceDates.endDate]);

  // Ads API spend for the window these finance figures are for (shared with the Profitability page).
  const { ppcKpi, adsDataPresent } = useAdSpendForWindow({
    ready: effectiveFinanceDates.ready,
    startDate: effectiveFinanceDates.startDate,
    endDate: effectiveFinanceDates.endDate,
    calendarMode,
  });

  // The figures are not final until the ad spend for this window is in (no jump from a
  // finance-only number to the ads-based one).
  const loading = financeLoading || ppcKpi.waiting;

  const PIE_COLORS = {
    grossProfit: (grossProfitRaw) => (grossProfitRaw < 0 ? '#6F7887' : '#039855'),
    ppc: '#DC6803',
    amazonFees: '#DC6803',
    refundsPromos: '#8992d4',
    additionalAmazon: '#6F7887',
    cogs: '#2E90FA',
    overhead: '#DC3E42',
  };

  const pieMetrics = useMemo(() => {
    // No finance rows (totals null, hasFinanceData false, or zero-filled with
    // totalDays 0) is "not available", not $0 — so nothing below is computed from it.
    const hasData = hasFinanceDashboardData(financeDashTotals, financeDashMeta);
    const t = hasData ? financeDashTotals : null;

    const totalSalesVal = t?.productSales != null
      ? Number(t.productSales)
      : 0;

    // Ads for this exact window only — never another window's figure.
    // One ad cost, never two that overlap (utils/adBilling.js chooseAdCost): the Ads API spend when
    // it has data for this window, else the larger of the per-product ad spend and the ad invoices.
    const adChoice = chooseAdCost({
      apiSpend: ppcKpi.matches ? ppcKpi.summary?.spend : 0,
      adsDataPresent,
      perProductSpend: t?.adsSpend,
      overhead: financeDashOverhead,
    });
    const ppcSpentVal = adChoice.adSpend;

    const reimbursements = t ? Math.abs(t.fbaInventoryReimbursement || 0) : 0;
    const adBillingCtx = { country: marketplaceCountry, reclaimsVat, adSpend: ppcSpentVal, adsDataPresent: adChoice.adsDataPresent };

    // Slices from the same signed terms as Gross Profit (utils/moneySlices.js), so they add up to it.
    const money = computeMoneySlices(t);
    const amazonFeesVal = money.amazonFees;
    const refundsPromosVal = money.refundsPromos;

    const totalCogsVal = computeTotalCogs(financeDashAsinWise, cogsValues);

    // Product costs (COGS) are the seller's own cost, not an Amazon fee: they get their own slice. Per
    // product: cost per unit x units sold, largest first (the popup lists the biggest; the rest is "Other").
    const cogsBreakdown = (Array.isArray(financeDashAsinWise) ? financeDashAsinWise : [])
      .map((row) => ({ label: (row.productName || '').trim() || row.asin, amount: computeRowCogs(row, cogsValues) }))
      .filter((r) => r.amount > 0.005)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 12);

    // Uncategorised Amazon fees (the total the profit uses) plus tax discounts / TDS / TCS.
    const additionalAmazonFeesVal = money.additionalFees;

    const showAdditionalAmazonSlice = additionalAmazonFeesVal > 0.01;

    // Real account costs only. An Amazon Ads invoice is advertising, already counted as PPC Spend
    // (utils/adBilling.js): its charge is left out when the ad cost is known, its tax counts in the US.
    const overheadItems = overheadExpenseItems(financeDashOverhead, adBillingCtx);
    const overheadVal = overheadItems.reduce((sum, item) => sum + Math.abs(item.amount || 0), 0);

    // The per-ASIN expenses of the Gross Profit formula = the three slices above (same terms).
    const perAsinExpenses = money.perAsinExpenses;

    const displayTotalExpenses = perAsinExpenses + overheadVal - reimbursements;
    const grossProfitRawVal = totalSalesVal - displayTotalExpenses - ppcSpentVal - totalCogsVal;
    const grossProfitVal = Math.abs(grossProfitRawVal);
    const showGrossProfitSlice = grossProfitRawVal >= 0;

    const grossProfitBreakdown = [
      { label: 'Total Sales', amount: totalSalesVal },
      { label: 'Amazon Fees', amount: -amazonFeesVal },
      { label: 'Refunds & Promotions', amount: -refundsPromosVal },
      ...(showAdditionalAmazonSlice
        ? [{ label: 'Additional Amazon Fees & Taxes', amount: -additionalAmazonFeesVal }]
        : []),
      ...(totalCogsVal > 0.01 ? [{ label: 'Product costs (COGS)', amount: -totalCogsVal }] : []),
      { label: 'Overhead', amount: -overheadVal },
      { label: 'Reimbursements', amount: reimbursements },
      { label: 'PPC Spend', amount: -ppcSpentVal },
    ];

    const ppcBreakdown = [
      { label: 'Total Ad Spend', amount: ppcSpentVal },
      ...(t?.adsSpendSP ? [{ label: 'Sponsored Products (SP)', amount: Math.abs(t.adsSpendSP) }] : []),
      ...(t?.adsSpendSD ? [{ label: 'Sponsored Display (SD)', amount: Math.abs(t.adsSpendSD) }] : []),
    ];

    const amazonFeesBreakdown = money.amazonFeesBreakdown;
    const refundsPromosBreakdown = money.refundsPromosBreakdown;
    const additionalAmazonFeesBreakdown = money.additionalFeesBreakdown;

    const overheadBreakdown = overheadItems
      .filter((oh) => Math.abs(oh.amount || 0) > 0.01)
      .map((oh) => ({ label: overheadLabel(oh.category), amount: Math.abs(oh.amount || 0) }))
      .sort((a, b) => b.amount - a.amount);

    const visibleSlices = [
      ...(showGrossProfitSlice ? [{
        id: 'grossProfit',
        label: 'Gross Profit',
        value: grossProfitVal,
        displayAmount: grossProfitRawVal,
        breakdown: grossProfitBreakdown,
      }] : []),
      {
        id: 'ppc',
        label: 'PPC Spend',
        value: ppcSpentVal,
        displayAmount: ppcSpentVal,
        breakdown: ppcBreakdown,
      },
      {
        id: 'amazonFees',
        label: 'Amazon Fees',
        value: amazonFeesVal,
        displayAmount: amazonFeesVal,
        breakdown: amazonFeesBreakdown,
      },
      {
        id: 'refundsPromos',
        label: 'Refunds & Promotions',
        value: refundsPromosVal,
        displayAmount: refundsPromosVal,
        breakdown: refundsPromosBreakdown,
      },
      ...(showAdditionalAmazonSlice ? [{
        id: 'additionalAmazon',
        label: 'Additional Amazon Fees & Taxes',
        value: additionalAmazonFeesVal,
        displayAmount: additionalAmazonFeesVal,
        breakdown: additionalAmazonFeesBreakdown,
      }] : []),
      ...(totalCogsVal > 0.01 ? [{
        id: 'cogs',
        label: 'Product Costs (COGS)',
        value: totalCogsVal,
        displayAmount: totalCogsVal,
        breakdown: cogsBreakdown,
      }] : []),
      {
        id: 'overhead',
        label: 'Overhead',
        value: overheadVal,
        displayAmount: overheadVal,
        breakdown: overheadBreakdown,
      },
    ];

    return {
      totalSales: hasData ? totalSalesVal : null,
      ppcSpent: ppcSpentVal,
      grossProfitRaw: hasData ? grossProfitRawVal : null,
      grossProfit: hasData ? grossProfitVal : null,
      visibleSlices,
      reimbursements: hasData ? reimbursements : 0,
      hasFinanceData: hasData,
    };
  }, [
    financeDashTotals,
    financeDashMeta,
    financeDashAsinWise,
    financeDashOverhead,
    ppcKpi,
    adsDataPresent,
    marketplaceCountry,
    reclaimsVat,
    cogsValues,
  ]);

  const { totalSales, grossProfitRaw, visibleSlices, hasFinanceData, reimbursements: reimbursementsCredit } = pieMetrics;

  const handleNavigateToProfitability = () => {
    navigate('/seller-central-checker/profitibility-dashboard');
  };

  const sliceColors = useMemo(() => visibleSlices.map((slice) => (
    slice.id === 'grossProfit' ? PIE_COLORS.grossProfit(grossProfitRaw) : (PIE_COLORS[slice.id] || '#6F7887')
  )), [visibleSlices, grossProfitRaw]);

  const displayDates = useMemo(() => {
    if (effectiveFinanceDates.ready) {
      return {
        startDate: effectiveFinanceDates.startDate,
        endDate: effectiveFinanceDates.endDate,
      };
    }
    if (financeDashMeta?.startDate && financeDashMeta?.endDate) {
      return { startDate: financeDashMeta.startDate, endDate: financeDashMeta.endDate };
    }
    return { startDate: null, endDate: null };
  }, [effectiveFinanceDates, financeDashMeta]);

  const showEmptyState = !loading && !hasFinanceData;

  const periodLabel = displayDates.startDate && displayDates.endDate
    ? `${formatDateWithOrdinal(displayDates.startDate)} – ${formatDateWithOrdinal(displayDates.endDate)}`
    : 'this period';

  // Reports the same Gross Profit figure computed above to the parent (Dashboard's
  // KPI card), so it doesn't need to duplicate this calculation independently.
  // Gated on effectiveFinanceDates.ready — before that, `loading` is still its
  // initial `false` (the fetch effect hasn't fired yet), which would otherwise
  // report a premature "no data" the instant this component mounts.
  // Products that sold in this period and how many of them have a cost: the Dashboard's Gross Profit
  // card and "Add product costs" use it, so they say the same as the Profitability page.
  const costCoverage = useMemo(() => computeCostCoverage(financeDashAsinWise, cogsValues), [financeDashAsinWise, cogsValues]);
  // visibleSlices / periodLabel let the Dashboard export this section as shown.
  useEffect(() => {
    if (typeof onGrossProfitChange !== 'function' || !effectiveFinanceDates.ready) return;
    onGrossProfitChange({ grossProfitRaw, totalSales, hasFinanceData, loading, visibleSlices, periodLabel, costCoverage });
  }, [effectiveFinanceDates.ready, grossProfitRaw, totalSales, hasFinanceData, loading, visibleSlices, periodLabel, costCoverage, onGrossProfitChange]);

  return (
    <div className="px-4 py-3 h-full flex flex-col">
      <div className="flex items-start justify-between gap-4 flex-wrap mb-2.5">
        <div className="flex items-start gap-1.5 min-w-0">
          <div className="min-w-0">
            <h2 className="m-0 text-[0.9375rem] font-semibold" style={{ color: COLORS.textPrimary }}>Where your money goes</h2>
            <p className="m-0 mt-0.5 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
              {loading
                ? 'Loading your sales for this period…'
                : showEmptyState
                  ? `No sales data for ${periodLabel} yet.`
                  : `Every dollar of the ${formatCurrencyWithLocale(totalSales, currency, 2)} you sold ${periodLabel}.`}
            </p>
          </div>
          <InfoTooltip text="Total revenue in the selected date range." />
        </div>
        {!showEmptyState && <div className="text-right flex-none">
          <div className="flex items-center justify-end gap-1.5">
            <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted }}>You keep</div>
            <InfoTooltip
              text="Sales minus Amazon fees (referral, fulfilment, storage, aged inventory and low-inventory fees), ad spend, refunds, overhead and product cost where provided. Same calculation as the Profitability dashboard."
              position="left"
            />
          </div>
          {loading ? (
            <div className="h-6 w-24 rounded animate-pulse mt-1 ml-auto" style={{ background: COLORS.border }} />
          ) : (
            <div className="text-xl font-bold tabular-nums leading-6" style={{ color: grossProfitRaw >= 0 ? '#12B76A' : '#F04438' }}>
              {formatCurrencyWithLocale(grossProfitRaw, currency, 2)}
            </div>
          )}
        </div>}
      </div>

      {loading ? (
        <SkeletonContent rows={5} />
      ) : showEmptyState ? (
        <div className="flex-1 flex items-center justify-center py-8">
          <p className="text-sm" style={{ color: COLORS.textSecondary }}>No finance data available for this period. Run integration to sync finance data.</p>
        </div>
      ) : (
        <>
          {/* No overflow-hidden here: it clipped the hover popup. Each segment rounds its own colour layer. */}
          <div className="flex h-[16.2px] gap-[2px] mb-2.5">
            {(() => {
              const barSlices = visibleSlices
                .map((slice, index) => ({ slice, index, pct: totalSales > 0 ? (slice.value / totalSales) * 100 : 0 }))
                .filter((b) => b.pct > 0);
              return barSlices.map(({ slice, index, pct }, pos) => {
                const dropdownRight = index >= visibleSlices.length - 2;
                const first = pos === 0;
                const last = pos === barSlices.length - 1;
                return (
                  <div
                    key={slice.id}
                    className="relative cursor-pointer"
                    style={{ width: `${pct}%` }}
                    onMouseEnter={(e) => openHover({ index, from: 'bar', rect: e.currentTarget.getBoundingClientRect() })}
                    onMouseLeave={() => closeHover({ index, from: 'bar' })}
                    onClick={handleNavigateToProfitability}
                  >
                    <div
                      className="absolute inset-0"
                      style={{
                        background: sliceColors[index],
                        borderTopLeftRadius: first ? 8 : 0, borderBottomLeftRadius: first ? 8 : 0,
                        borderTopRightRadius: last ? 8 : 0, borderBottomRightRadius: last ? 8 : 0,
                      }}
                    />
                    {hovered?.index === index && hovered.from === 'bar' && (
                      <BreakdownPopup slice={slice} currency={currency} rect={hovered.rect} align={dropdownRight ? 'right' : 'left'} />
                    )}
                  </div>
                );
              });
            })()}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-1">
            {visibleSlices.map((slice, index) => {
              const pct = totalSales > 0 ? Math.round((slice.value / totalSales) * 100) : 0;
              return (
                <div
                  key={slice.id}
                  className="relative flex items-center gap-2 cursor-pointer"
                  onMouseEnter={(e) => openHover({ index, from: 'legend', rect: e.currentTarget.getBoundingClientRect() })}
                  onMouseLeave={() => closeHover({ index, from: 'legend' })}
                  onClick={handleNavigateToProfitability}
                >
                  {hovered?.index === index && hovered.from === 'legend' && (
                    <BreakdownPopup slice={slice} currency={currency} rect={hovered.rect} align={index % 3 === 2 ? 'right' : 'left'} />
                  )}
                  <span className="w-2.5 h-2.5 rounded-sm flex-none" style={{ background: sliceColors[index] }} />
                  <span className="text-[0.8125rem] flex-1 truncate" style={{ color: COLORS.textSecondary }}>{slice.label}</span>
                  <span className="text-[0.8125rem] font-semibold tabular-nums" style={{ color: COLORS.textPrimary }}>
                    {formatCurrencyWithLocale(slice.displayAmount, currency, 2)}
                  </span>
                  <span className="text-xs w-9 text-right tabular-nums" style={{ color: COLORS.textMuted }}>{pct}%</span>
                </div>
              );
            })}
          </div>

          {reimbursementsCredit > 0.005 && (
            <p className="m-0 mt-2 text-xs" style={{ color: COLORS.textSecondary }} data-testid="reimbursements-credit">
              + {formatCurrencyWithLocale(reimbursementsCredit, currency, 2)} reimbursements from Amazon added back to Gross Profit.
            </p>
          )}
          {visibleSlices.some((slice) => slice.id === 'overhead') && (
            <p className="m-0 mt-2 text-[0.6875rem]" style={{ color: COLORS.textMuted }} data-testid="overhead-explanation">
              {OVERHEAD_EXPLANATION}
            </p>
          )}
        </>
      )}
    </div>
  );
};

export default TotalSales;
