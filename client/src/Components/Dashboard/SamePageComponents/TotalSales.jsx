import React, { useState, useEffect, useMemo } from "react";
import { useSelector, useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import axios from 'axios';
import { formatCurrencyWithLocale } from '../../../utils/currencyUtils.js';
import { resolveProfitabilityQueryDates } from '../../../utils/profitabilityDateRange.js';
import { hasFinanceDashboardData } from '../../../utils/financeDashboardData.js';
import { fetchPPCKPISummary, selectPPCKPISummary, selectPPCKPISummaryLoading, selectPPCKPISummaryError, selectPPCKPISummaryRangeKey } from '../../../redux/slices/PPCCampaignAnalysisSlice.js';
import { selectPpcKpiForRange } from '../../../utils/dashboardPpcWindow.js';
import { fetchCogs } from '../../../redux/slices/cogsSlice.js';
import { computeTotalCogs } from '../../../utils/cogsCalculations.js';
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

const BreakdownPopup = ({ slice, currency, align = 'left' }) => {
  const lines = itemisedBreakdown(slice);
  if (lines.length === 0) return null;
  return (
    <div
      role="tooltip"
      data-testid={`breakdown-${slice.id}`}
      className={`absolute top-full mt-2 z-50 w-64 rounded-lg shadow-xl overflow-hidden ${align === 'right' ? 'right-0' : 'left-0'}`}
      style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.borderStrong}` }}
    >
      <div className="px-3 py-2 border-b" style={{ borderColor: COLORS.border }}>
        <p className="m-0 text-[11px] font-semibold uppercase tracking-wide" style={{ color: COLORS.textSecondary }}>
          {slice.label} — {formatCurrencyWithLocale(slice.displayAmount, currency, 2)}
        </p>
      </div>
      {/* Every line is shown: no inner scrolling, so nothing is hidden below the fold. */}
      <div className="p-2">
        {lines.map((item, idx) => (
          <div key={idx} className="flex items-start justify-between gap-2 px-2 py-1.5 rounded">
            <span className="text-[11px] break-words" style={{ color: COLORS.textMuted }}>{item.label}</span>
            <span className="text-[11px] font-medium whitespace-nowrap" style={{ color: item.amount < 0 ? '#F87171' : COLORS.textSecondary }}>
              {item.amount < 0 ? '-' : ''}{currency}{Math.abs(item.amount).toFixed(2)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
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
  const ppcKPISummary = useSelector(selectPPCKPISummary);
  const ppcKPISummaryLoading = useSelector(selectPPCKPISummaryLoading);
  const ppcKPISummaryError = useSelector(selectPPCKPISummaryError);
  const ppcKPISummaryRangeKey = useSelector(selectPPCKPISummaryRangeKey);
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

  // Is the stored PPC summary for the window these finance figures are for?
  const ppcKpi = useMemo(() => selectPpcKpiForRange({
    kpiSummary: ppcKPISummary,
    kpiRangeKey: ppcKPISummaryRangeKey,
    kpiLoading: ppcKPISummaryLoading,
    kpiError: ppcKPISummaryError,
    startDate: effectiveFinanceDates.ready ? effectiveFinanceDates.startDate : null,
    endDate: effectiveFinanceDates.ready ? effectiveFinanceDates.endDate : null,
    calendarMode,
  }), [ppcKPISummary, ppcKPISummaryRangeKey, ppcKPISummaryLoading, ppcKPISummaryError, effectiveFinanceDates, calendarMode]);
  // The Ads API has data for this window (even if it spent nothing): an ad invoice in the window then
  // bills earlier spend and is not this window's cost.
  const adsDataPresent = ppcKpi.matches && Number(ppcKpi.summary?.dataAvailability?.ppcDaysWithData) > 0;

  // Pages other than the main Dashboard (which requests this window itself) have nobody asking for
  // the summary: ask for this window when the stored one is for another (or there is none). The same
  // window is the same cache key, so on the Dashboard this never repeats its request.
  useEffect(() => {
    if (!effectiveFinanceDates.ready) return;
    if (ppcKpi.matches || ppcKPISummaryLoading || ppcKPISummaryError) return;
    dispatch(fetchPPCKPISummary({ startDate: effectiveFinanceDates.startDate, endDate: effectiveFinanceDates.endDate }));
  }, [dispatch, effectiveFinanceDates, ppcKpi.matches, ppcKPISummaryLoading, ppcKPISummaryError]);

  // The figures are not final until the ad spend for this window is in (no jump from a
  // finance-only number to the ads-based one).
  const loading = financeLoading || ppcKpi.waiting;

  const PIE_COLORS = {
    grossProfit: (grossProfitRaw) => (grossProfitRaw < 0 ? '#64748b' : '#059669'),
    ppc: '#d97706',
    amazonFees: '#ea580c',
    refundsPromos: '#9333ea',
    additionalAmazon: '#64748b',
    overhead: '#dc2626',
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

    const amazonFeesVal = t ? Math.abs(
      (t.fbaFulfillmentFee || 0) +
      (t.referralCommission || 0) +
      (t.closingFee || 0) +
      (t.technologyFee || 0) +
      (t.shippingChargeback || 0) +
      (t.giftWrapChargeback || 0) +
      (t.fbaDisposalFee || 0) +
      (t.fbaReversedReimbursement || 0)
    ) : 0;

    const refundsPromosVal = t ? Math.abs(
      (t.refundedAmount || 0) +
      (t.refundCommission || 0) -
      Math.abs(t.refundedReferralFee || 0) -
      Math.abs(t.refundedPromotion || 0) -
      Math.abs(t.restockingFee || 0) +
      (t.promotionsDiscount || 0) +
      (t.shippingDiscount || 0)
    ) : 0;

    const totalCogsVal = computeTotalCogs(financeDashAsinWise, cogsValues);

    // Uncategorized Amazon fees + COGS (not tax pass-through / TDS / TCS)
    const additionalAmazonBreakdown = (t?.otherExpensesBreakdown || [])
      .filter((item) => Math.abs(item.amount || 0) > 0.01)
      .map((item) => ({ label: item.category, amount: Math.abs(item.amount) }));

    const uncategorizedAmazonFeesVal = additionalAmazonBreakdown.length > 0
      ? additionalAmazonBreakdown.reduce((sum, item) => sum + item.amount, 0)
      : Math.abs(t?.otherExpenses || 0);

    const additionalAmazonFeesBreakdownWithCogs = [
      ...additionalAmazonBreakdown,
      ...(totalCogsVal > 0.01 ? [{ label: 'COGS (Cost of Goods Sold)', amount: totalCogsVal }] : []),
    ];

    const additionalAmazonFeesVal = uncategorizedAmazonFeesVal + totalCogsVal;

    const showAdditionalAmazonSlice = additionalAmazonFeesVal > 0.01;

    // Real account costs only. An Amazon Ads invoice is advertising, already counted as PPC Spend
    // (utils/adBilling.js): its charge is left out when the ad cost is known, its tax counts in the US.
    const overheadItems = overheadExpenseItems(financeDashOverhead, adBillingCtx);
    const overheadVal = overheadItems.reduce((sum, item) => sum + Math.abs(item.amount || 0), 0);

    // Same per-ASIN expense rollup as ProfitibilityDashboard
    const perAsinExpenses = t ? (
      Math.abs(t.fbaFulfillmentFee || 0) +
      Math.abs(t.referralCommission || 0) +
      Math.abs(t.closingFee || 0) +
      Math.abs(t.technologyFee || 0) +
      Math.abs(t.shippingChargeback || 0) +
      Math.abs(t.giftWrapChargeback || 0) +
      Math.abs(t.fbaDisposalFee || 0) +
      Math.abs(t.fbaReversedReimbursement || 0) +
      Math.abs(t.refundedAmount || 0) +
      Math.abs(t.refundCommission || 0) -
      Math.abs(t.refundedReferralFee || 0) -
      Math.abs(t.refundedPromotion || 0) -
      Math.abs(t.restockingFee || 0) +
      Math.abs(t.promotionsDiscount || 0) +
      Math.abs(t.shippingDiscount || 0) +
      Math.abs(t.taxDiscount || 0) +
      Math.abs(t.shippingTaxDiscount || 0) +
      Math.abs(t.tdsDeducted || 0) +
      Math.abs(t.tcsCollected || 0) +
      Math.abs(t.otherExpenses || 0)
    ) : 0;

    const displayTotalExpenses = perAsinExpenses + overheadVal - reimbursements;
    const grossProfitRawVal = totalSalesVal - displayTotalExpenses - ppcSpentVal - totalCogsVal;
    const grossProfitVal = Math.abs(grossProfitRawVal);
    const showGrossProfitSlice = grossProfitRawVal >= 0;

    const grossProfitBreakdown = [
      { label: 'Total Sales', amount: totalSalesVal },
      { label: 'Amazon Fees', amount: -amazonFeesVal },
      { label: 'Refunds & Promotions', amount: -refundsPromosVal },
      ...(showAdditionalAmazonSlice
        ? [{ label: 'Additional Amazon Fees', amount: -additionalAmazonFeesVal }]
        : []),
      { label: 'Overhead', amount: -overheadVal },
      { label: 'Reimbursements', amount: reimbursements },
      { label: 'PPC Spend', amount: -ppcSpentVal },
    ];

    const ppcBreakdown = [
      { label: 'Total Ad Spend', amount: ppcSpentVal },
      ...(t?.adsSpendSP ? [{ label: 'Sponsored Products (SP)', amount: Math.abs(t.adsSpendSP) }] : []),
      ...(t?.adsSpendSD ? [{ label: 'Sponsored Display (SD)', amount: Math.abs(t.adsSpendSD) }] : []),
    ];

    const amazonFeesBreakdown = t ? [
      { label: 'FBA Fulfillment', amount: Math.abs(t.fbaFulfillmentFee || 0) },
      { label: 'Referral Commission', amount: Math.abs(t.referralCommission || 0) },
      { label: 'Closing Fee', amount: Math.abs(t.closingFee || 0) },
      { label: 'Technology Fee', amount: Math.abs(t.technologyFee || 0) },
      { label: 'Shipping Chargeback', amount: Math.abs(t.shippingChargeback || 0) },
      { label: 'Gift Wrap Chargeback', amount: Math.abs(t.giftWrapChargeback || 0) },
      { label: 'FBA Disposal Fee', amount: Math.abs(t.fbaDisposalFee || 0) },
      { label: 'Compensated Clawback', amount: Math.abs(t.fbaReversedReimbursement || 0) },
    ].filter((f) => f.amount > 0.01) : [];

    const refundsPromosBreakdown = t ? [
      { label: 'Refunded Amount', amount: Math.abs(t.refundedAmount || 0) },
      { label: 'Refund Commission', amount: Math.abs(t.refundCommission || 0) },
      { label: 'Promotions Discount', amount: Math.abs(t.promotionsDiscount || 0) },
      { label: 'Shipping Discount', amount: Math.abs(t.shippingDiscount || 0) },
    ].filter((f) => f.amount > 0.01) : [];

    const additionalAmazonFeesBreakdown = additionalAmazonFeesBreakdownWithCogs.length > 0
      ? additionalAmazonFeesBreakdownWithCogs
      : (showAdditionalAmazonSlice ? [{ label: 'Uncategorized fees', amount: uncategorizedAmazonFeesVal }] : []);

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
        label: 'Additional Amazon Fees',
        value: additionalAmazonFeesVal,
        displayAmount: additionalAmazonFeesVal,
        breakdown: additionalAmazonFeesBreakdown,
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

  const { totalSales, grossProfitRaw, visibleSlices, hasFinanceData } = pieMetrics;

  const handleNavigateToProfitability = () => {
    navigate('/seller-central-checker/profitibility-dashboard');
  };

  const sliceColors = useMemo(() => visibleSlices.map((slice) => (
    slice.id === 'grossProfit' ? PIE_COLORS.grossProfit(grossProfitRaw) : (PIE_COLORS[slice.id] || '#64748b')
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
    <div className="p-5 h-full flex flex-col">
      <div className="flex items-start justify-between gap-4 flex-wrap mb-4">
        <div className="flex items-start gap-1.5 min-w-0">
          <div className="min-w-0">
            <h2 className="m-0 text-lg font-semibold" style={{ color: COLORS.textPrimary }}>Where your money goes</h2>
            <p className="m-0 mt-1 text-sm" style={{ color: COLORS.textSecondary }}>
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
            <div className="h-8 w-28 rounded animate-pulse mt-1 ml-auto" style={{ background: COLORS.border }} />
          ) : (
            <div className="text-2xl font-bold tabular-nums" style={{ color: grossProfitRaw >= 0 ? '#22C55E' : '#EF4444' }}>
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
          <div className="flex h-[34px] rounded-lg overflow-hidden gap-[2px] mb-4">
            {visibleSlices.map((slice, index) => {
              const pct = totalSales > 0 ? (slice.value / totalSales) * 100 : 0;
              if (pct <= 0) return null;
              const dropdownRight = index >= visibleSlices.length - 2;

              return (
                <div
                  key={slice.id}
                  className="relative cursor-pointer"
                  style={{ width: `${pct}%`, background: sliceColors[index] }}
                  onMouseEnter={() => setHovered({ index, from: 'bar' })}
                  onMouseLeave={() => setHovered(null)}
                  onClick={handleNavigateToProfitability}
                >
                  {hovered?.index === index && hovered.from === 'bar' && (
                    <BreakdownPopup slice={slice} currency={currency} align={dropdownRight ? 'right' : 'left'} />
                  )}
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-2.5">
            {visibleSlices.map((slice, index) => {
              const pct = totalSales > 0 ? Math.round((slice.value / totalSales) * 100) : 0;
              return (
                <div
                  key={slice.id}
                  className="relative flex items-center gap-2 cursor-pointer"
                  onMouseEnter={() => setHovered({ index, from: 'legend' })}
                  onMouseLeave={() => setHovered(null)}
                  onClick={handleNavigateToProfitability}
                >
                  {hovered?.index === index && hovered.from === 'legend' && (
                    <BreakdownPopup slice={slice} currency={currency} align={index % 3 === 2 ? 'right' : 'left'} />
                  )}
                  <span className="w-2.5 h-2.5 rounded-sm flex-none" style={{ background: sliceColors[index] }} />
                  <span className="text-sm flex-1 truncate" style={{ color: COLORS.textSecondary }}>{slice.label}</span>
                  <span className="text-sm font-semibold tabular-nums" style={{ color: COLORS.textPrimary }}>
                    {formatCurrencyWithLocale(slice.displayAmount, currency, 2)}
                  </span>
                  <span className="text-xs w-9 text-right tabular-nums" style={{ color: COLORS.textMuted }}>{pct}%</span>
                </div>
              );
            })}
          </div>

          {visibleSlices.some((slice) => slice.id === 'overhead') && (
            <p className="m-0 mt-3 text-xs" style={{ color: COLORS.textMuted }} data-testid="overhead-explanation">
              {OVERHEAD_EXPLANATION}
            </p>
          )}
        </>
      )}
    </div>
  );
};

export default TotalSales;
