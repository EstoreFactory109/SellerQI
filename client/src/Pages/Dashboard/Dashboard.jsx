import React, { useState, useRef, useEffect, useMemo } from 'react'
import { TrendingUp, AlertTriangle, DollarSign, Box, ShoppingBag, Activity, LineChart, PieChart, Users, Filter, Award, Target, Receipt, TrendingDown, Gauge, FileWarning } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import CampaignAuditKpis, { useCampaignAuditKpis, MiniBar } from '../../Components/Dashboard/SamePageComponents/CampaignAuditKpis.jsx'
import TotalSales from '../../Components/Dashboard/SamePageComponents/TotalSales.jsx'
import ErrorBoundary from '../../Components/ErrorBoundary/ErrorBoundary.jsx'
import { SkeletonChart } from '../../Components/Skeleton/PageSkeletons.jsx'
import { SkeletonBar } from '../../Components/Skeleton/Skeleton.jsx'
import { useSelector, useDispatch } from 'react-redux'
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom'
import useMarketplace, { ALL_MARKETPLACES } from '../../hooks/useMarketplace.js'
import MarketplaceSections, { comparisonExportRows } from '../../Components/Dashboard/MarketplaceSections.jsx'
import { ALL_MARKETPLACES_DASHBOARD } from '../../utils/featureFlags.js'
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'
import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js'
import { fetchReimbursementSummary } from '../../redux/slices/ReimbursementSlice.js'
import { fetchLatestPPCMetrics, selectPPCSummary, selectLatestPPCMetricsLoading, selectPPCDateWiseMetrics } from '../../redux/slices/PPCMetricsSlice.js'
import { fetchPPCKPISummary, selectPPCKPISummary, selectPPCKPISummaryLoading, selectPPCKPISummaryError, selectPPCKPISummaryRangeKey } from '../../redux/slices/PPCCampaignAnalysisSlice.js'
import { parseLocalDate } from '../../utils/dateUtils.js'
import { shouldUseCalendarDateRange } from '../../utils/totalSalesFilterUrl.js'
import { selectPpcKpiForRange } from '../../utils/dashboardPpcWindow.js'
import { computeReimbursementBreakdown } from '../../utils/reimbursementWindow.js'
import { useQMate } from '../../contexts/QMateContext.js'
import { useDashboardData } from '../../hooks/usePageData.js'
import { devLog } from '../../utils/devLogger.js'
import axiosInstance from '../../config/axios.config.js'
import DownloadReport from '../../Components/DownloadReport/DownloadReport.jsx'
import EsfAccessReminder from '../../Components/Tasks/EsfAccessReminder.jsx'
import ProductCostsControl from '../../Components/Costs/ProductCostsControl.jsx'
import ProductCountsNote from '../../Components/Costs/ProductCountsNote.jsx'
import { openCostsModal } from '../../utils/costsModal.js'
import { StatusPill, KPICard, VerdictBanner, HealthGauge, ActionCard, InfoTooltip, STATUS, COLORS, getStatusConfig } from '../../Components/Shared/index.js'
import { healthDataMissing, healthWord, healthSummary } from '../../utils/healthLabels.js'
import { AHR_EXPLANATION, ratingText } from '../../utils/accountHistory.js';
import { useWastedCampaignSpend } from '../../hooks/useWastedCampaignSpend.js'
import DashboardLoadingStatus from '../../Components/Dashboard/DashboardLoadingStatus.jsx'

/**
 * The Dashboard page. With VITE_ALL_MARKETPLACES_DASHBOARD on (the default) and 2+ marketplaces it opens on
 * "All marketplaces": every marketplace side by side, each in its own currency. Its switcher (or
 * a column header) opens one marketplace's full Dashboard.
 *
 * A seller with ONE marketplace gets the same switcher ("All marketplaces" or their marketplace),
 * but opens on that marketplace's full Dashboard: "All" would only repeat it as a single section.
 */
// "What to fix first" still being prepared server-side: ask again every 15 s, for up to 2 minutes.
const TOP_OPPS_RETRY_MS = 15000;
const TOP_OPPS_MAX_RETRIES = 8;

const Dashboard = () => {
  const { isAll, select, marketplaces } = useMarketplace({ allowAll: ALL_MARKETPLACES_DASHBOARD })
  const [searchParams] = useSearchParams()
  const hasMarketplaceParam = searchParams.has('marketplace')
  const canShowAll = ALL_MARKETPLACES_DASHBOARD && marketplaces.length > 1
  // One marketplace: "All" is only there when the seller picks it, never the default.
  const canPickAll = ALL_MARKETPLACES_DASHBOARD && marketplaces.length === 1

  // "All marketplaces" is the default: arriving with no ?marketplace= opens it.
  useEffect(() => {
    if (canShowAll && !hasMarketplaceParam) select(ALL_MARKETPLACES)
  }, [canShowAll, hasMarketplaceParam, select])

  if ((canShowAll && (isAll || !hasMarketplaceParam)) || (canPickAll && isAll)) {
    return <AllMarketplacesDashboard onOpenMarketplace={select} />
  }
  return <DashboardContent />
}

const AllMarketplacesDashboard = ({ onOpenMarketplace }) => {
  const [data, setData] = useState(null)

  return (
    <div
      className='w-full min-h-full bg-[#0B0E14] text-[#F5F7FA] text-sm leading-5'
      style={{ fontFamily: "Geist, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif" }}
    >
      <div className='px-7 pt-[26px] pb-6 max-w-[1400px] w-full'>
        <div className='flex items-end justify-between gap-6 flex-wrap mb-[22px]'>
          <div>
            <h1 className='m-0 mb-1 text-2xl leading-8 font-semibold tracking-[-0.02em] text-[#F5F7FA]'>Dashboard</h1>
            <p className='m-0 text-sm text-[#A5AEC0]'>One section per marketplace, each in its own currency. Open one for its full Dashboard.</p>
          </div>
          <div className='flex items-center gap-2 flex-wrap'>
            <ProductCostsControl isAll />
            <MarketplaceSwitcher allowAll />
            <DownloadReport
              buttonText="Export report"
              filename="SellerQI_All_Marketplaces"
              description="One column per marketplace, each in its own currency, plus combined totals in USD. The same figures as the cards on this page."
              showIcon={false}
              buttonClass="flex items-center gap-2 px-[14px] py-[9px] border border-[#252C3A] hover:border-[#3B4658] rounded-lg bg-[#151A23] text-[#F5F7FA] text-[13px] font-medium transition-colors"
              prepareDataFunc={() => {
                // DownloadReport treats null as "the page already explained", so say why here.
                if (!data) {
                  alert('Your marketplaces are still loading. Please export again once the figures are shown.')
                  return null
                }
                return comparisonExportRows(data)
              }}
            />
          </div>
        </div>
        <MarketplaceSections
          onData={setData}
          onOpenMarketplace={(m) => onOpenMarketplace({ country: m.country, region: m.region })}
        />
      </div>
    </div>
  )
}

const DashboardContent = () => {
  const [selectedPeriod, setSelectedPeriod] = useState('Last 30 Days')
  const [dismissedFixKeys, setDismissedFixKeys] = useState([])
  // Reported up by TotalSales.jsx (below) — the real Gross Profit figure it already
  // computes, so this page doesn't duplicate that fee/COGS calculation independently.
  const [grossProfitData, setGrossProfitData] = useState({ grossProfitRaw: null, totalSales: null, hasFinanceData: false, loading: true })
  const contentRef = useRef(null)
  const totalSalesSectionRef = useRef(null)
  const topFixesSectionRef = useRef(null)
  const navigate = useNavigate()
  const { askQMate } = useQMate()
  const dispatch = useDispatch()
  const location = useLocation()

  // Redesign uses the Geist font (per the new design mock) — loaded at runtime so
  // no other file (index.html/index.css) needs to change for this one page.
  useEffect(() => {
    const id = 'geist-font-link'
    if (!document.getElementById(id)) {
      const link = document.createElement('link')
      link.id = id
      link.rel = 'stylesheet'
      link.href = 'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap'
      document.head.appendChild(link)
    }
  }, [])

  // Reset scroll position when navigating to Dashboard
  useEffect(() => {
    // Only reset scroll when navigating to Dashboard
    if (location.pathname.includes('/dashboard') || location.pathname === '/seller-central-checker/dashboard') {
      // Use requestAnimationFrame to ensure DOM is ready
      const resetScroll = () => {
        // Reset the parent scroll container (MainPagesLayout's scrollable div)
        // Try multiple selectors to find the scroll container
        const selectors = [
          'div.flex-1.overflow-y-auto.scrollbar-hide',
          'div.flex-1.overflow-y-auto',
          'section.flex-1 div.overflow-y-auto'
        ]
        
        for (const selector of selectors) {
          const parentScrollContainer = document.querySelector(selector)
          if (parentScrollContainer) {
            parentScrollContainer.scrollTop = 0
            break
          }
        }
        
        // Reset window scroll (in case of any window-level scrolling)
        window.scrollTo({ top: 0, behavior: 'instant' })
      }
      
      // Reset immediately
      resetScroll()
      
      // Try multiple times to ensure scroll reset happens
      requestAnimationFrame(() => {
        resetScroll()
        setTimeout(resetScroll, 0)
        setTimeout(resetScroll, 10)
        setTimeout(resetScroll, 50)
        setTimeout(resetScroll, 100)
      })
    }
  }, [location.pathname]) // Reset when route changes
  
  // Fetch dashboard data using the hook (automatically fetches on mount)
  // Now uses 4-phase progressive loading:
  // Phase 1: Instant (~50ms) - error counts, product counts, date range
  // Phase 2: Core (~150ms) - sales totals, account health, finance, PPC summary
  // Phase 3: Charts (~200ms) - datewiseSales, orders, products arrays
  // Phase 4: Top Products (~50ms) - top 4 products by issues
  const {
    data: singleDashboardInfo,
    loading: dashboardLoading,
    error: dashboardError,
    isPhase1Complete: singlePhase1Complete,
    isPhase2Complete: singlePhase2Complete,
    isPhase3Complete: singlePhase3Complete,
    isFullyLoaded
  } = useDashboardData()

  const dashboardInfo = singleDashboardInfo
  const isPhase1Complete = singlePhase1Complete
  const isPhase2Complete = singlePhase2Complete
  const isPhase3Complete = singlePhase3Complete
  const runSingleFetches = singlePhase1Complete
  
  // Get reimbursement data from Redux (cached)
  const reimbursementData = useSelector(state => state.reimbursement)
  const reimbursementRawData = reimbursementData?.summary?.rawData
  const reimbursementLoading = reimbursementData?.loading || false
  const reimbursementLastFetched = reimbursementData?.lastFetched
  
  // Lost / damaged / disposed claims for the window on screen (default = last 30 days, matching
  // the Reimbursement page; a picked range = that range). Shipment discrepancies stay all-time.
  const reimbursementBreakdown = useMemo(
    () => computeReimbursementBreakdown(reimbursementRawData, {
      calendarMode: dashboardInfo?.calendarMode,
      startDate: dashboardInfo?.startDate,
      endDate: dashboardInfo?.endDate,
    }),
    [reimbursementRawData, dashboardInfo?.calendarMode, dashboardInfo?.startDate, dashboardInfo?.endDate],
  );
  const expectedReimbursement = reimbursementBreakdown.total;

  // Note: dashboardInfo is now obtained from useDashboardData hook above
  
  // Get PPC metrics from PPCMetrics model (NEW - primary source for PPC data)
  const ppcSummaryLatest = useSelector(selectPPCSummary)
  const ppcKPISummary = useSelector(selectPPCKPISummary)
  const ppcKPISummaryLoading = useSelector(selectPPCKPISummaryLoading)
  const ppcDateWiseMetrics = useSelector(selectPPCDateWiseMetrics)
  const ppcMetricsLoading = useSelector(selectLatestPPCMetricsLoading)
  const ppcMetricsLastFetched = useSelector(state => state.ppcMetrics?.latestMetrics?.lastFetched)
  
  // Calculate filtered PPC summary based on date range (same approach as PPCDashboard)
  const isDateRangeSelected = shouldUseCalendarDateRange(
    dashboardInfo?.startDate,
    dashboardInfo?.endDate,
    dashboardInfo?.calendarMode
  );
  
  // Filter dateWiseMetrics and calculate summary for selected date range
  const ppcSummary = useMemo(() => {
    // If no resolved calendar range, use latest summary
    if (!isDateRangeSelected || !ppcDateWiseMetrics || ppcDateWiseMetrics.length === 0) {
      return ppcSummaryLatest;
    }
    
    // Filter dateWiseMetrics to selected date range
    const startDate = parseLocalDate(dashboardInfo.startDate);
    const endDate = parseLocalDate(dashboardInfo.endDate);
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(23, 59, 59, 999);
    
    const filteredMetrics = ppcDateWiseMetrics.filter(item => {
      const itemDate = new Date(item.date);
      return itemDate >= startDate && itemDate <= endDate;
    });
    
    if (filteredMetrics.length === 0) {
      return ppcSummaryLatest;
    }
    
    // Calculate summary from filtered data
    const totalSpend = filteredMetrics.reduce((sum, item) => sum + (item.spend || 0), 0);
    const totalSales = filteredMetrics.reduce((sum, item) => sum + (item.sales || 0), 0);
    const totalImpressions = filteredMetrics.reduce((sum, item) => sum + (item.impressions || 0), 0);
    const totalClicks = filteredMetrics.reduce((sum, item) => sum + (item.clicks || 0), 0);
    
    const overallAcos = totalSales > 0 ? (totalSpend / totalSales) * 100 : 0;
    const overallRoas = totalSpend > 0 ? totalSales / totalSpend : 0;
    const ctr = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : 0;
    const cpc = totalClicks > 0 ? totalSpend / totalClicks : 0;
    
    devLog('=== Dashboard: Calculated filtered PPC Summary ===');
    devLog('Date range:', dashboardInfo.startDate, 'to', dashboardInfo.endDate);
    devLog('Filtered data points:', filteredMetrics.length);
    devLog('Total Spend:', totalSpend);
    devLog('Total Sales:', totalSales);
    devLog('Calculated ACOS:', overallAcos.toFixed(2) + '%');
    
    return {
      totalSpend,
      totalSales,
      totalImpressions,
      totalClicks,
      overallAcos,
      overallRoas,
      ctr,
      cpc
    };
  }, [isDateRangeSelected, ppcDateWiseMetrics, ppcSummaryLatest, dashboardInfo?.startDate, dashboardInfo?.endDate]);
  
  // The server's KPI summary for EXACTLY the window on screen (any range, not just the last 30 days
  // the rollup above covers). Used first for PPC Sales / Ad Spend, so they follow the date selection.
  const ppcKPISummaryRangeKey = useSelector(selectPPCKPISummaryRangeKey)
  const ppcKPISummaryError = useSelector(selectPPCKPISummaryError)
  const ppcKpi = selectPpcKpiForRange({
    kpiSummary: ppcKPISummary,
    kpiRangeKey: ppcKPISummaryRangeKey,
    kpiLoading: ppcKPISummaryLoading,
    kpiError: ppcKPISummaryError,
    startDate: isDateRangeSelected ? dashboardInfo?.startDate : null,
    endDate: isDateRangeSelected ? dashboardInfo?.endDate : null,
    calendarMode: dashboardInfo?.calendarMode,
  })
  
  // Fallback to legacy sponsored ads metrics from Redux
  const sponsoredAdsMetrics = useSelector((state) => state.Dashboard.DashBoardInfo?.sponsoredAdsMetrics);
  

  // AI-ranked "Top things to fix" — the top 5-6 money-recovery actions chosen by
  // OpenAI from a pre-ranked shortlist of grouped issues (see
  // server/Services/AI/TopOpportunitiesService.js). Pre-computed weekly and
  // cached server-side, so this is a single cheap GET, no LLM call on page load.
  const [topOpportunities, setTopOpportunities] = useState(null);
  const [topOpportunitiesLoading, setTopOpportunitiesLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    let attempts = 0;

    // A big account with no saved list yet gets `preparing` at once while the server builds it
    // (about half a minute): ask again until it is ready, rather than holding the page or
    // telling the seller nothing needs attention.
    const load = () => {
      axiosInstance
        .get('/api/pagewise/top-opportunities')
        .then((res) => {
          if (cancelled) return;
          const data = res.data?.data ?? null;
          if (data?.preparing && attempts < TOP_OPPS_MAX_RETRIES) {
            attempts += 1;
            timer = setTimeout(load, TOP_OPPS_RETRY_MS);
            return;
          }
          setTopOpportunities(data?.preparing ? null : data);
          setTopOpportunitiesLoading(false);
        })
        .catch(() => {
          // Fails open — visibleFixes below falls back to the heuristic list.
          if (cancelled) return;
          setTopOpportunities(null);
          setTopOpportunitiesLoading(false);
        });
    };
    load();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Fees at Risk (tasks-logics.xlsx tile), partly: aged inventory surcharge and the
  // low-inventory-level fee, from the newest planning report. Storage utilization and
  // returns processing fees have no data source and are named as not included.
  const [feesAtRisk, setFeesAtRisk] = useState(null);
  const [feesAtRiskLoading, setFeesAtRiskLoading] = useState(true);
  const [feesAtRiskModalOpen, setFeesAtRiskModalOpen] = useState(false);
  useEffect(() => {
    if (!runSingleFetches) return undefined;
    let cancelled = false;
    setFeesAtRiskLoading(true);
    axiosInstance
      .get('/api/pagewise/dashboard/fees-at-risk')
      .then((res) => { if (!cancelled) setFeesAtRisk(res.data?.data ?? null); })
      .catch(() => { if (!cancelled) setFeesAtRisk(null); })
      .finally(() => { if (!cancelled) setFeesAtRiskLoading(false); });
    return () => { cancelled = true; };
  }, [runSingleFetches]);

  // Wasted ad spend: spend in campaigns with no purchases in the range (all ad types), the
  // Amazon Ads console's view. The PPC page's card reads the same hook, so the two agree. The
  // verdict waits for it (loading starts true and stays so until phase 1 lets the fetch run).
  const wastedCampaigns = useWastedCampaignSpend({
    startDate: isDateRangeSelected ? dashboardInfo?.startDate : null,
    endDate: isDateRangeSelected ? dashboardInfo?.endDate : null,
    enabled: !!runSingleFetches,
  });
  const customRangeMoneyWasted = wastedCampaigns.loading ? null : wastedCampaigns.total;
  const customRangeMoneyWastedLoading = wastedCampaigns.loading;

  // Get currency from Redux
  const currency = useSelector(state => state.currency?.currency) || '$';

  // COGS loading (Top Things to Fix "add product costs" row) — the cost counts come from TotalSales.jsx
  // (costCoverage), which fetches the same Redux slice; no new fetch dispatched here.
  const cogsLoading = useSelector(state => state.cogs?.loading) || false;
  
  // Update selectedPeriod based on Redux state
  useEffect(() => {
    const calendarMode = dashboardInfo?.calendarMode || 'default';
    
    devLog('=== Dashboard: Calendar Mode Update ===');
    devLog('Calendar mode:', calendarMode);
    devLog('Start date:', dashboardInfo?.startDate);
    devLog('End date:', dashboardInfo?.endDate);

    const formatDate = (date) => {
      const dateObj = date instanceof Date ? date : new Date(date);
      return dateObj.toLocaleDateString('en-US', { 
        month: 'short', 
        day: 'numeric', 
        year: 'numeric' 
      });
    };

    // Only update selectedPeriod when we have actual dates from the database
    // This prevents showing incorrect calculated dates before Phase 1 data loads
    if (dashboardInfo?.startDate && dashboardInfo?.endDate) {
      // Parse date strings as local dates (YYYY-MM-DD format)
      const parseLocalDate = (dateString) => {
        const [year, month, day] = dateString.split('-').map(Number);
        return new Date(year, month - 1, day);
      };
      
      const startDateObj = parseLocalDate(dashboardInfo.startDate);
      const endDateObj = parseLocalDate(dashboardInfo.endDate);
      
      const period = `${formatDate(startDateObj)} - ${formatDate(endDateObj)}`;
      setSelectedPeriod(period);
      devLog('Dashboard showing date range from database:', period);
    }
    // If no dates from database yet, keep the default "Last 30 Days" label
    // The actual dates will be set once Phase 1 data loads from DataFetchTracking
  }, [dashboardInfo?.calendarMode, dashboardInfo?.startDate, dashboardInfo?.endDate]);
  
  // Fetch reimbursement data from Redux (cached for 5 minutes)
  // Note: Basic reimbursement summary is now included in dashboard summary
  // This fetch is only needed for detailed reimbursement breakdown
  useEffect(() => {
    const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes in milliseconds
    const now = Date.now();
    
    // Only fetch if:
    // 1. Data has never been fetched (lastFetched is null)
    // 2. Cache has expired (more than 5 minutes old)
    const shouldFetch = !reimbursementLastFetched || (now - reimbursementLastFetched) > CACHE_DURATION;
    
    // Asked for at once, beside the dashboard phases: it needs nothing from them (the range
    // is applied in the browser), and waiting for phase 1 first put its 0.2-0.7 s after
    // phase 1's 2 s on a big account.
    if (shouldFetch && !reimbursementLoading) {
      dispatch(fetchReimbursementSummary());
    }
  }, [dispatch, reimbursementLastFetched, reimbursementLoading])

  // Fetch PPC metrics from PPCMetrics model (cached for 5 minutes)
  // Note: Basic PPC summary is now included in dashboard summary
  // This fetch is for detailed PPC metrics if needed
  useEffect(() => {
    const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes in milliseconds
    const now = Date.now();
    
    const shouldFetch = !ppcMetricsLastFetched || (now - ppcMetricsLastFetched) > CACHE_DURATION;
    
    // Defer PPC fetch until Phase 1 is complete (don't block initial load)
    if (shouldFetch && !ppcMetricsLoading && runSingleFetches) {
      dispatch(fetchLatestPPCMetrics());
    }
  }, [dispatch, ppcMetricsLastFetched, ppcMetricsLoading, runSingleFetches])

  // Campaign Audit boxes: fetch the KPI summary for the selected calendar window (same
  // call the Campaign Audit page makes). The thunk caches per date range.
  useEffect(() => {
    if (!runSingleFetches) return;
    if (isDateRangeSelected) {
      dispatch(fetchPPCKPISummary({ startDate: dashboardInfo.startDate, endDate: dashboardInfo.endDate }));
    } else {
      dispatch(fetchPPCKPISummary());
    }
  }, [dispatch, runSingleFetches, isDateRangeSelected, dashboardInfo?.startDate, dashboardInfo?.endDate])

  // Calculate real data from backend
  
  // Calculate total issues from ProductChecker data
  const totalIssues = (
    (dashboardInfo?.totalProfitabilityErrors || 0) +
    (dashboardInfo?.totalSponsoredAdsErrors || 0) +
    (dashboardInfo?.totalInventoryErrors || 0) +
    (dashboardInfo?.TotalRankingerrors || 0) +
    (dashboardInfo?.totalErrorInConversion || 0) +
    (dashboardInfo?.totalErrorInAccount || 0)
  );

  // Full, comma-grouped, non-abbreviated dollar figure (e.g. "$6,841", never "$6.8K") —
  // used everywhere in the redesigned sections (KPI cards, Verdict Banner, Top Things to Fix).
  const formatFullCurrency = (value) => formatCurrencyWithLocale(value, currency, 2);

  // Money Wasted in Ads — Campaign Audit's wasted-spend total (fetched above). The server answers 0
  // (not "nothing") for a window without ads data, so a number here is always for the window on
  // screen. Phase 3 no longer computes a fallback copy (it cost seconds on every Dashboard load).
  const moneyWastedInAds = useMemo(() => {
    if (customRangeMoneyWasted != null) {
      return customRangeMoneyWasted;
    }
    return dashboardInfo?.ppcSummary?.moneyWastedInAds ?? 0;
  }, [
    customRangeMoneyWasted,
    dashboardInfo?.ppcSummary?.moneyWastedInAds,
  ]);

  const campaignAuditKpis = useCampaignAuditKpis({
    ppcKPISummary,
    ppcSummary,
    sponsoredAdsMetrics,
    info: dashboardInfo,
    currency,
    totalWastedSpend: moneyWastedInAds,
    wastedNoData: !wastedCampaigns.loading && wastedCampaigns.noData,
    wastedRecent: wastedCampaigns.recent,
    range: ppcKpi,
  })

  // PPC Sales / Spend / ACoS for the verdict banner and export: the very numbers the Ads boxes show
  // (one source, so the banner can never disagree with them).
  const acos = campaignAuditKpis.acos.toFixed(2);

  // --- Real data for the redesigned Verdict Banner + KPI row (§3.1) ---
  // Everything below reuses values already computed above — no new fetches, no invented numbers.

  const healthPercentage = dashboardInfo?.accountHealthPercentage?.Percentage || 0;
  // Amazon's own rating (0-1000); the percentage is only the band it falls in.
  const healthAhrScore = dashboardInfo?.accountHealthPercentage?.ahrScore;
  const healthStatusRaw = dashboardInfo?.accountHealthPercentage?.status || 'POOR';
  const healthPillStatus = (healthStatusRaw === 'GOOD' || healthStatusRaw === 'Healthy')
    ? STATUS.GOOD
    : (healthStatusRaw === 'FAIR' || healthStatusRaw === 'At Risk')
      ? STATUS.WATCH
      : STATUS.FIX;

  const acosNum = parseFloat(acos) || 0;
  // Thresholds follow the doc's own wording: "Healthy: under 25%", "Above 30% ... too costly".
  const acosStatus = acosNum <= 25 ? STATUS.GOOD : acosNum <= 30 ? STATUS.WATCH : STATUS.FIX;
  const ACOS_BAR_SCALE = 60; // normalizes ACoS onto the 0-100% benchmark bar width
  const acosBenchmark = {
    healthyText: 'Healthy: under 25%',
    valueText: `You: ${acos}%`,
    rangeStart: 0,
    rangeEnd: (25 / ACOS_BAR_SCALE) * 100,
    markerPosition: (Math.min(acosNum, ACOS_BAR_SCALE) / ACOS_BAR_SCALE) * 100,
  };

  const scrollToTotalSales = () => {
    totalSalesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const scrollToTopFixes = () => {
    topFixesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const formatRelativeTime = (timestamp) => {
    if (!timestamp) return null;
    const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    return `${hours}h ago`;
  };

  // Verdict Banner: which of the two evaluable KPIs (ACoS, Account Health) need attention.
  // (Superseded below by the AI-ranked opportunity count/status when that data is available.)
  const attentionItems = [];
  if (acosStatus !== STATUS.GOOD) attentionItems.push({ label: 'wasted ad spend', status: acosStatus });
  if (healthPillStatus !== STATUS.GOOD) attentionItems.push({ label: 'account health', status: healthPillStatus });

  // AI-ranked opportunities drive these figures when available. Falls back to the old
  // heuristic (ads waste + reimbursements) for accounts not synced since it shipped.
  const hasAiOpportunities = Array.isArray(topOpportunities?.opportunities) && topOpportunities.opportunities.length > 0;
  // Customer-facing account-wide profit impact. Prefer the per-product de-duplicated
  // rollup so overlapping tasks on the same ASIN cannot inflate the headline.
  // A real 0 stays 0: only a record that has no headline field at all falls back (older records).
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const taskRecoverableAmount = hasAiOpportunities
    ? (isNum(topOpportunities.potentialProfitImpact)
        ? topOpportunities.potentialProfitImpact
        : (isNum(topOpportunities.totalRecoverableAmount)
            ? topOpportunities.totalRecoverableAmount
            : topOpportunities.totalEstimatedRecovery))
    : moneyWastedInAds + expectedReimbursement;
  // Capital locked in unsellable stock — a different quantity, shown separately so
  // it can never inflate a profit figure.
  const capitalTiedUp = hasAiOpportunities ? (topOpportunities.capitalTiedUp || 0) : 0;
  // Lost sales (revenue, not profit) and one-time claims: reported beside the profit
  // headline, never inside it — the same split as the Tasks page.
  const lostSalesAtRisk = hasAiOpportunities ? (Number(topOpportunities.lostSalesAtRisk) || 0) : 0;
  const oneTimeRecoverable = hasAiOpportunities ? (Number(topOpportunities.oneTimeRecoverable) || 0) : 0;
  const separateFiguresNote = [
    lostSalesAtRisk > 0 ? `${formatFullCurrency(lostSalesAtRisk)} sales at risk` : null,
    oneTimeRecoverable > 0 ? `${formatFullCurrency(oneTimeRecoverable)} one-time claims` : null,
    capitalTiedUp > 0 ? `${formatFullCurrency(capitalTiedUp)} capital tied up` : null,
  ].filter(Boolean);
  // The verdict needs phase 2 (sales, health), the wasted-spend figure and the opportunities. The
  // reimbursement figure enters it only through the fallback estimate when there is no saved list
  // (taskRecoverableAmount above), so only then does it wait for that request, the slowest on the
  // page. It no longer waits for phase 3 (the sales chart) either.
  const verdictDataReady = isPhase2Complete && !customRangeMoneyWastedLoading && !topOpportunitiesLoading
    && (hasAiOpportunities || !reimbursementLoading);
  // The Potential Profit Impact box needs only the saved opportunities. The wasted-spend and
  // reimbursement figures matter to it only when there is no saved list and it falls back to
  // their sum; waiting for phase 2 and both of them held it back for nothing.
  const profitImpactReady = !topOpportunitiesLoading
    && (hasAiOpportunities || (!customRangeMoneyWastedLoading && !reimbursementLoading));

  // The "Loading your data" line: one entry per part of the page that loads on its own. A failed
  // request counts as settled, so the line never says "Loading" forever.
  const reimbursementError = reimbursementData?.error || null;
  const ppcKpiLoading = ppcKPISummaryLoading || ppcKpi.waiting;
  const loadingSections = [
    { key: 'overview', label: 'Account overview', ready: isPhase1Complete, failed: !!dashboardError && !isPhase1Complete },
    { key: 'core', label: 'Sales and account health', ready: isPhase2Complete, failed: !!dashboardError && !isPhase2Complete },
    { key: 'verdict', label: "Today's verdict", ready: verdictDataReady, failed: !!dashboardError && !verdictDataReady },
    { key: 'owed', label: 'Money Amazon owes you', ready: isPhase1Complete && !reimbursementLoading, failed: !!reimbursementError && !reimbursementLoading },
    { key: 'impact', label: 'Potential profit impact', ready: profitImpactReady },
    { key: 'wasted', label: 'Wasted ad spend', ready: !!runSingleFetches && !customRangeMoneyWastedLoading },
    { key: 'ads', label: 'Ads figures', ready: !!runSingleFetches && !ppcKpiLoading, failed: !!ppcKPISummaryError && !ppcKPISummaryLoading },
    { key: 'fees', label: 'Fees at risk', ready: !!runSingleFetches && !feesAtRiskLoading },
    { key: 'sales', label: 'Sales and profit', ready: !grossProfitData.loading },
  ];
  // After the first full load, loading again means the seller changed the date range.
  const firstLoadDoneRef = useRef(false);
  if (loadingSections.every((x) => x.ready || x.failed)) firstLoadDoneRef.current = true;

  // Badge per opportunity category — same destinations the
  // old category rows below already used, so "See issues" behaves identically either way.
  // Opportunities are groups of TASKS (see TaskOpportunityGroupsService), so every
  // category the Tasks page can carry needs an entry here — including ranking and
  // account health, which this card was previously blind to.
  const OPPORTUNITY_CATEGORY_META = {
    profitability: { badge: 'Profitability' },
    sponsoredAds: { badge: 'Sponsored Ads' },
    inventory: { badge: 'Inventory' },
    conversion: { badge: 'Conversion' },
    ranking: { badge: 'Ranking' },
    account: { badge: 'Account Health' },
  };

  // Overall banner status/color: a real AI-found opportunity means there's something
  // to act on even if ACoS/Account Health both look fine on their own — but "healthy
  // overall" framing (WATCH, not FIX) unless one of those two core KPIs is truly bad.
  const overallVerdictStatus = attentionItems.some((i) => i.status === STATUS.FIX)
    ? STATUS.FIX
    : (attentionItems.length > 0 || hasAiOpportunities)
      ? STATUS.WATCH
      : STATUS.GOOD;

  // One wording for the banner, the card and the export (utils/healthLabels.js).
  const healthMissing = healthDataMissing(healthStatusRaw, healthPercentage);
  const healthLevel = healthPillStatus === STATUS.GOOD ? 'good' : healthPillStatus === STATUS.WATCH ? 'watch' : 'fix';
  const healthDescriptor = healthWord(healthLevel, healthMissing);
  const healthPercentText = healthMissing ? '' : ` (${healthPercentage}%)`;

  // Top Things to Fix — AI-ranked opportunities when available (already ordered by
  // the AI, considering overlaps/priority, not just raw dollars — so this list is
  // NOT re-sorted, unlike the heuristic fallback below).
  const aiFixCandidates = hasAiOpportunities
    ? topOpportunities.opportunities.map((o) => {
        const meta = OPPORTUNITY_CATEGORY_META[o.category] || { badge: o.category };
        const hasAmount = (o.amount || 0) > 0;
        return {
          key: o.candidateId,
          status: o.isGrowthOpportunity ? STATUS.SETUP : (o.confidence === 'estimated' ? STATUS.WATCH : STATUS.FIX),
          title: o.title,
          amount: Number(o.amount) || 0,
          badge: meta.badge,
          why: o.why || o.action,
          value: hasAmount ? formatFullCurrency(o.amount) : (o.count || 0).toLocaleString(),
          valueLabel: hasAmount ? (o.confidence === 'estimated' ? 'est. group impact' : 'group impact') : (o.isGrowthOpportunity ? 'growth opportunity' : 'issues open'),
          // Land on the exact task rows that make up this figure, so the seller sees
          // the same problem broken down rather than a differently-scoped page.
          ctaLabel: 'See these tasks',
          onCta: () => navigate(
            `/seller-central-checker/tasks?category=${encodeURIComponent(o.category)}&type=${encodeURIComponent(o.issueType)}`
          ),
        };
      })
    : [];

  // Top Things to Fix (heuristic fallback): every row reuses a value already computed
  // above or already shown elsewhere on this page (same category counts ProductChecker.jsx
  // charts). Dollar-backed rows sort first (real impact ordering); count-only rows follow.
  const fixCandidates = [];

  if (moneyWastedInAds > 0) {
    fixCandidates.push({
      key: 'ads-waste',
      status: acosStatus,
      title: 'Wasted ad spend needs a look',
      badge: 'Sponsored Ads',
      why: 'Ad spend that is not converting into sales this period.',
      value: formatFullCurrency(moneyWastedInAds),
      valueLabel: 'wasted this period',
      sortValue: moneyWastedInAds,
      ctaLabel: 'Review waste',
      onCta: () => navigate('/seller-central-checker/ppc-dashboard'),
    });
  }

  if (expectedReimbursement > 0) {
    fixCandidates.push({
      key: 'reimbursement',
      status: STATUS.GOOD,
      title: 'Unclaimed FBA reimbursements',
      badge: 'Reimbursement',
      why: 'Amazon lost, damaged, or over-charged you — you still need to file the claim.',
      value: formatFullCurrency(expectedReimbursement),
      valueLabel: 'recoverable',
      sortValue: expectedReimbursement,
      ctaLabel: 'Review claims',
      onCta: () => navigate('/seller-central-checker/reimbursement-dashboard'),
    });
  }

  // Same count as the Gross Profit card and the Profitability page: products that sold in this period.
  const costCoverage = grossProfitData.costCoverage || { total: 0, withCogs: 0, missing: 0 };
  // Distinct products in this marketplace (phase 1; else what the cost popup loaded).
  const costMarkets = useSelector((state) => state.productCosts?.marketplaces)
  const selectedMarketplace = useSelector((state) => state.marketplace?.selected)
  const productsFromCatalog = Number(dashboardInfo?.uniqueProductCount) > 0 ? Number(dashboardInfo.uniqueProductCount) : null
  const productsFromCosts = costMarkets?.find((m) => m.country === selectedMarketplace?.country && m.region === selectedMarketplace?.region)?.products?.length
  // 0 means "no product list loaded", not "no products": fall through to the other source, else unknown.
  const productsInMarketplace = productsFromCatalog ?? (productsFromCosts > 0 ? productsFromCosts : null)
  if (!cogsLoading && !grossProfitData.loading && costCoverage.total > 0 && costCoverage.missing > 0) {
    fixCandidates.push({
      key: 'cogs-setup',
      status: STATUS.SETUP,
      title: `Add product costs for ${costCoverage.missing.toLocaleString()} products`,
      badge: 'Profitability',
      why: 'Without a cost per unit we cannot tell you which products actually lose money.',
      value: 'Unlocks',
      valueLabel: 'true profit',
      sortValue: -1,
      ctaLabel: 'Add costs',
      onCta: () => openCostsModal(),
    });
  }

  const categoryFixDefs = [
    { key: 'cat-ranking', label: 'Rankings', count: dashboardInfo?.TotalRankingerrors || 0, filter: 'Ranking' },
    { key: 'cat-conversion', label: 'Conversion', count: dashboardInfo?.totalErrorInConversion || 0, filter: 'Conversion' },
    { key: 'cat-inventory', label: 'Inventory', count: dashboardInfo?.totalInventoryErrors || 0, filter: 'Inventory' },
  ];
  categoryFixDefs.forEach((c) => {
    if (c.count > 0) {
      fixCandidates.push({
        key: c.key,
        status: STATUS.WATCH,
        title: `${c.count.toLocaleString()} ${c.label.toLowerCase()} issues need attention`,
        badge: c.label,
        why: 'Open issues in this category across your catalog.',
        value: c.count.toLocaleString(),
        valueLabel: 'issues open',
        sortValue: -1,
        ctaLabel: 'See issues',
        onCta: () => navigate(`/seller-central-checker/issues?tab=category&filter=${c.filter}`),
      });
    }
  });

  const accountIssueCount = dashboardInfo?.totalErrorInAccount || 0;
  if (accountIssueCount > 0) {
    fixCandidates.push({
      key: 'cat-account',
      status: STATUS.FIX,
      title: `${accountIssueCount.toLocaleString()} account & policy issues need attention`,
      badge: 'Account & Policy',
      why: 'These can put your selling privileges at risk if left open.',
      value: accountIssueCount.toLocaleString(),
      valueLabel: 'issues open',
      sortValue: -1,
      ctaLabel: 'See issues',
      onCta: () => navigate('/seller-central-checker/issues?tab=account'),
    });
  }

  // AI-ranked candidates keep the AI's own order (it already weighed overlaps and
  // priority) — only the heuristic fallback gets re-sorted by raw dollar value.
  const visibleFixes = hasAiOpportunities
    ? aiFixCandidates.filter((f) => !dismissedFixKeys.includes(f.key))
    : fixCandidates
        .filter((f) => !dismissedFixKeys.includes(f.key))
        .sort((a, b) => b.sortValue - a.sortValue)
        .slice(0, 5);

  // The banner talks about the TOP fixes only (the cards below it), so its dollar figure is theirs.
  // The account-wide task total (every open task) is said separately, so the two cannot be confused.
  const topFixesCount = visibleFixes.length;
  const topFixesSum = visibleFixes.reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
  const topFixesAmount = topFixesSum;

  // Gross Profit KPI card extras — same COGS-completion data already used for the
  // "Add product costs" row in Top Things to Fix, matching the mock's Net Profit card
  // (margin %, "Partial — Set up" pill, and the understated-profit footnote).
  const cogsIncomplete = costCoverage.total > 0 && costCoverage.missing > 0;
  const grossProfitMarginLabel = grossProfitData.hasFinanceData && grossProfitData.totalSales > 0
    ? `${((grossProfitData.grossProfitRaw / grossProfitData.totalSales) * 100).toFixed(1)}% margin`
    : undefined;
  const grossProfitStatus = !grossProfitData.hasFinanceData
    ? undefined
    : cogsIncomplete
      ? STATUS.WATCH
      : grossProfitData.grossProfitRaw >= 0
        ? STATUS.GOOD
        : STATUS.FIX;
  const costCoveragePct = costCoverage.total > 0 ? Math.round((costCoverage.withCogs / costCoverage.total) * 100) : 0;
  const grossProfitStatusLabel = cogsIncomplete
    ? (costCoverage.withCogs === 0 ? 'Costs not set up' : `${costCoveragePct}% costed`)
    : undefined;
  // One short line (kept compact so this card doesn't make the whole row taller).
  const grossProfitFootnote = grossProfitData.hasFinanceData && cogsIncomplete
    ? `Costs missing for ${costCoverage.missing.toLocaleString()} of ${costCoverage.total.toLocaleString()} products that sold in this period`
    : undefined;
  const marginPct = grossProfitData.hasFinanceData && grossProfitData.totalSales > 0
    ? (grossProfitData.grossProfitRaw / grossProfitData.totalSales) * 100
    : null;
  const marginBar = marginPct != null ? (
    <MiniBar
      pct={Math.max(0, marginPct)}
      color={marginPct >= 15 ? COLORS.good : marginPct >= 0 ? COLORS.watch : '#F87171'}
      leftLabel={marginPct >= 0 ? `${marginPct.toFixed(1)}% of sales kept` : `${Math.abs(marginPct).toFixed(1)}% loss on sales`}
      rightLabel={marginPct >= 0 ? `${(100 - marginPct).toFixed(1)}% went to costs` : undefined}
    />
  ) : null;

  // Data-driven footnotes for the Performance cards (computed from the same figures shown above).
  const reimbursementTopPart = [...reimbursementBreakdown.parts].sort((a, b) => b.amount - a.amount)[0];
  const reimbursementNote = expectedReimbursement > 0 && reimbursementTopPart?.amount > 0
    ? `Biggest share: ${reimbursementTopPart.label} (${formatFullCurrency(reimbursementTopPart.amount)})`
    : undefined;

  const adsShare = campaignAuditKpis.adsSharePct != null ? Math.min(100, campaignAuditKpis.adsSharePct) : null;
  const totalSalesNote = adsShare != null ? (
    <div className='flex flex-col gap-2'>
      <MiniBar
        pct={adsShare}
        color={COLORS.accent}
        leftLabel={`${adsShare.toFixed(0)}% from ads`}
        rightLabel={`${(100 - adsShare).toFixed(0)}% other sales`}
      />
      <span>Ad-driven vs. other sales this period</span>
    </div>
  ) : `Sales for ${grossProfitData.periodLabel || selectedPeriod}`;

  const biggestCostSlice = (grossProfitData.visibleSlices || [])
    .filter((slice) => slice.id !== 'grossProfit' && slice.value > 0)
    .sort((a, b) => b.value - a.value)[0];
  const biggestCostNote = biggestCostSlice && grossProfitData.totalSales > 0
    ? `Biggest cost: ${biggestCostSlice.label} (${Math.round((biggestCostSlice.value / grossProfitData.totalSales) * 100)}% of sales)`
    : undefined;

  const feesAtRiskAgedItems = Array.isArray(feesAtRisk?.agedSurcharge?.items)
    ? feesAtRisk.agedSurcharge.items.filter((item) => (Number(item?.amount) || 0) > 0)
    : [];
  const feesAtRiskAgedTotal = Number(feesAtRisk?.agedSurcharge?.amount) || 0;
  const feesAtRiskStorageAmount = Number(feesAtRisk?.storageUtilization?.amount) || 0;
  const feesAtRiskTotal = feesAtRisk?.agedSurcharge || feesAtRisk?.storageUtilization
    ? feesAtRiskAgedTotal + feesAtRiskStorageAmount
    : null;
  const feesAtRiskLowInventoryAsins = Array.isArray(feesAtRisk?.lowInventoryFee?.asins)
    ? feesAtRisk.lowInventoryFee.asins
    : [];

  // Export report — every value and sentence below is the one rendered on this
  // page (verdict banner, KPI cards, Top things to fix, Where your money goes,
  // account health, issue mix, QMate noticed), so the file matches the screen.
  const prepareDashboardExportData = () => {
    const stillLoading = !isPhase1Complete || !isPhase2Complete || !isPhase3Complete ||
      !verdictDataReady || grossProfitData.loading || ppcMetricsLoading ||
      customRangeMoneyWastedLoading;
    if (stillLoading) {
      alert('The dashboard is still loading. Please export again once all figures are shown.');
      return null;
    }

    const pillLabel = (status, label) => label || getStatusConfig(status).label;
    const rows = [
      ['SellerQI Dashboard Report'],
      ['Period', selectedPeriod],
      ['Generated on', new Date().toLocaleDateString()],
      [],
    ];

    // Verdict banner — same sentence as the page
    let verdict = `Your account is ${healthDescriptor}${healthPercentText}`;
    if (hasAiOpportunities && visibleFixes.length > 0) {
      const n = visibleFixes.length;
      verdict += ` — but your top ${n === 1 ? '1 thing' : `${n} things`} to fix need${n === 1 ? 's' : ''} attention. `;
      if (topFixesAmount > 0) {
        verdict += `These shown fixes carry about ${formatFullCurrency(topFixesAmount)} in task-group impact`;
        if (taskRecoverableAmount > topFixesAmount + 0.5) verdict += ` (account-wide de-duplicated impact: ${formatFullCurrency(taskRecoverableAmount)})`;
        verdict += '. ';
      }
    } else if (attentionItems.length > 0) {
      verdict += ` — but ${attentionItems.map((i) => i.label).join(' and ')} need${attentionItems.length === 1 ? 's' : ''} attention`;
      if (taskRecoverableAmount > 0) verdict += ` and about ${formatFullCurrency(taskRecoverableAmount)} of profit may be in play this period.`;
    } else {
      verdict += ' — nothing urgent needs attention right now.';
    }
    rows.push(['Summary', verdict.trim()]);
    rows.push([]);

    // KPI row
    rows.push(['Key Metrics']);
    rows.push(['Card', 'Item', 'Value']);
    if (expectedReimbursement > 0) {
      rows.push(['Money Amazon Owes You', 'Unclaimed FBA reimbursements', formatFullCurrency(expectedReimbursement)]);
      rows.push(['Money Amazon Owes You', 'Status', 'Ready to claim']);
    } else {
      rows.push(['Money Amazon Owes You', 'Unclaimed FBA reimbursements', 'No unclaimed reimbursements found for this period.']);
    }

    rows.push(['Wasted Ad Spend', 'ACoS', `${acos}%`]);
    if (moneyWastedInAds > 0) rows.push(['Wasted Ad Spend', 'Wasted', `${formatFullCurrency(moneyWastedInAds)} wasted`]);
    rows.push(['Wasted Ad Spend', 'Status', pillLabel(acosStatus)]);
    rows.push(['Wasted Ad Spend', 'Benchmark', `${acosBenchmark.healthyText} · ${acosBenchmark.valueText}`]);

    if (grossProfitData.hasFinanceData) {
      rows.push(['Sales & Profit', 'Total Sales', formatFullCurrency(grossProfitData.totalSales)]);
      rows.push(['Sales & Profit', 'Gross Profit', formatFullCurrency(grossProfitData.grossProfitRaw)]);
      if (grossProfitMarginLabel) rows.push(['Sales & Profit', 'Margin', grossProfitMarginLabel]);
      if (grossProfitStatus) rows.push(['Sales & Profit', 'Status', pillLabel(grossProfitStatus, grossProfitStatusLabel)]);
      if (cogsIncomplete) rows.push(['Sales & Profit', 'Note', `Only ${costCoverage.withCogs} of ${costCoverage.total} products that sold in this period have costs added, so this is understated.`]);
    } else {
      rows.push(['Sales & Profit', 'Status', 'No finance data available for this period yet.']);
    }

    rows.push(['Account Health', 'Status', pillLabel(healthPillStatus)]);
    rows.push(['Account Health', 'Score', `${healthPercentage}%`]);
    if (Number.isFinite(Number(healthAhrScore)) && healthAhrScore !== null) rows.push(['Account Health', 'Amazon rating (0-1000)', String(healthAhrScore)]);
    rows.push(['Account Health', 'Summary', healthSummary(healthLevel, healthMissing)]);
    rows.push(['Account Health', 'Open issues', `${totalIssues.toLocaleString()} open issues (the same list as Tasks)`]);
    rows.push(['Potential Profit Impact', 'De-duplicated estimate from open tasks', formatFullCurrency(taskRecoverableAmount)]);
    if (lostSalesAtRisk > 0) rows.push(['Potential Profit Impact', 'Sales at risk (revenue, not included)', formatFullCurrency(lostSalesAtRisk)]);
    if (oneTimeRecoverable > 0) rows.push(['Potential Profit Impact', 'One-time claims (not included)', formatFullCurrency(oneTimeRecoverable)]);
    if (capitalTiedUp > 0) rows.push(['Potential Profit Impact', 'Capital tied up', `+ ${formatFullCurrency(capitalTiedUp)} capital tied up`]);
    rows.push([]);

    // Top things to fix — the same cards in the same order (snoozed ones excluded, as on screen)
    rows.push(['Top Things to Fix']);
    rows.push(['Shown task-group impact', formatFullCurrency(topFixesAmount)]);
    if (visibleFixes.length > 0) {
      rows.push(['Rank', 'Issue', 'Category', 'Value', 'Value Type', 'Why']);
      visibleFixes.forEach((fix, index) => {
        rows.push([String(index + 1).padStart(2, '0'), fix.title, fix.badge, fix.value, fix.valueLabel || '', fix.why || '']);
      });
      rows.push([`Amounts in ${currency} are task-group estimates. Some groups can overlap, so they may not add up to Potential Profit Impact.`]);
    } else {
      rows.push(['All clear for now — Nothing high-impact is outstanding right now.']);
    }
    rows.push([]);

    // Where your money goes — legend rows (amount + % of sales) and the hover breakdowns
    rows.push(['Where Your Money Goes']);
    if (grossProfitData.hasFinanceData) {
      const moneySlices = grossProfitData.visibleSlices || [];
      const salesForPct = grossProfitData.totalSales;
      const breakdownAmount = (amount) => `${amount < 0 ? '-' : ''}${currency}${Math.abs(amount).toFixed(2)}`;
      rows.push([`Where the ${formatFullCurrency(salesForPct)} you sold ${grossProfitData.periodLabel || 'this period'} went.`]);
      rows.push(['You keep', formatFullCurrency(grossProfitData.grossProfitRaw)]);
      rows.push(['Category', 'Item', 'Amount', '% of Sales']);
      moneySlices.forEach((slice) => {
        const pct = salesForPct > 0 ? Math.round((slice.value / salesForPct) * 100) : 0;
        rows.push([slice.label, 'Total', formatFullCurrency(slice.displayAmount), `${pct}%`]);
        (slice.breakdown || []).forEach((item) => {
          rows.push([slice.label, item.label, breakdownAmount(item.amount), '']);
        });
      });
    } else {
      rows.push(['No finance data available for this period. Run integration to sync finance data.']);
    }
    rows.push([]);

    return rows;
  };

  return (
    <div
      className='w-full min-h-full bg-[#0B0E14] text-[#F5F7FA] text-sm leading-5'
      style={{ fontFamily: "Geist, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif" }}
    >
      {/* Date range + refresh live in the global TopNav (beside the marketplace pill) on this route.
          Marketplace switcher and notifications are also already in TopNav — not duplicated here. */}

      {/* Main Content */}
      <div
        ref={contentRef}
        className='px-7 pt-[26px] pb-6 max-w-[1400px] w-full'
      >
          {/* A Fix it buyer who has not yet shared Seller Central access with the team. */}
          <EsfAccessReminder />
          {/* Page title row — exact match to the redesign mock (§3.1) */}
          <div className='flex items-end justify-between gap-6 flex-wrap mb-[22px]'>
            <div>
              <h1 className='m-0 mb-1 text-2xl leading-8 font-semibold tracking-[-0.02em] text-[#F5F7FA]'>Dashboard</h1>
              <p className='m-0 text-sm text-[#A5AEC0]'>Your account health, sales, and top issues — ranked by what needs attention first.</p>
            </div>
            <div className='flex items-center gap-2 flex-wrap'>
              <MarketplaceSwitcher allowAll={ALL_MARKETPLACES_DASHBOARD} />
              <DownloadReport
                buttonText="Export report"
                filename="SellerQI_Dashboard_Summary"
                description={`The cards on this page (Money Amazon Owes You, Wasted Ad Spend, Sales & Profit, Account Health, Potential Profit Impact), the top things to fix, and where your money goes, for ${selectedPeriod}. The first rows of the file name the period.`}
                showIcon={false}
                buttonClass="flex items-center gap-2 px-[14px] py-[9px] border border-[#252C3A] hover:border-[#3B4658] rounded-lg bg-[#151A23] text-[#F5F7FA] text-[13px] font-medium transition-colors"
                prepareDataFunc={prepareDashboardExportData}
              />
            </div>
          </div>

          <DashboardLoadingStatus
            sections={loadingSections}
            isUpdate={firstLoadDoneRef.current}
            rangeLabel={selectedPeriod}
          />

          {/* Verdict Banner — one-sentence takeaway, driven by real ACoS + Account Health status */}
          <div className='mb-[22px]'>
            {verdictDataReady ? (
              <VerdictBanner
                status={overallVerdictStatus}
                actionLabel="See top fixes"
                onAction={scrollToTopFixes}
              >
                Your account is{' '}
                <span style={{ color: getStatusConfig(healthPillStatus).color, fontWeight: 600 }}>
                  {healthDescriptor}{healthPercentText}
                </span>
                {hasAiOpportunities && visibleFixes.length > 0 ? (
                  <>
                    {' '}— but{' '}
                    <span style={{ color: getStatusConfig(overallVerdictStatus).color, fontWeight: 600 }}>
                      your top {topFixesCount === 1 ? '1 thing' : `${topFixesCount} things`} to fix need{topFixesCount === 1 ? 's' : ''} attention
                    </span>
                    {'. '}
                    {topFixesAmount > 0 && (
                      <>
                        Shown fixes carry about{' '}
                        <span style={{ fontWeight: 600 }}>{formatFullCurrency(topFixesAmount)}</span>
                        {' '}in task-group impact
                        {taskRecoverableAmount > topFixesAmount + 0.5 && (
                          <> (account-wide de-duplicated impact: {formatFullCurrency(taskRecoverableAmount)})</>
                        )}
                        {'. '}
                      </>
                    )}
                  </>
                ) : attentionItems.length > 0 ? (
                  <>
                    {' '}— but{' '}
                    <span style={{ color: getStatusConfig(overallVerdictStatus).color, fontWeight: 600 }}>
                      {attentionItems.map((i) => i.label).join(' and ')} need{attentionItems.length === 1 ? 's' : ''} attention
                    </span>
                    {taskRecoverableAmount > 0 && (
                      <>
                        {' '}and about{' '}
                        <span style={{ fontWeight: 600 }}>{formatFullCurrency(taskRecoverableAmount)}</span>
                        {' '}of profit may be in play this period.
                      </>
                    )}
                  </>
                ) : (
                  ' — nothing urgent needs attention right now.'
                )}
              </VerdictBanner>
            ) : (
              <div className='h-[92px] rounded-[14px] flex items-center px-5' style={{ background: COLORS.surface }} aria-busy='true'>
                <span className='text-sm animate-pulse' style={{ color: COLORS.textMuted }}>Working out today&apos;s verdict…</span>
              </div>
            )}
          </div>

          <div className='mb-3 mt-2 flex items-end justify-between gap-x-6 gap-y-2 flex-wrap'>
            <div>
              <h2 className='m-0 text-lg font-semibold tracking-[-0.01em]' style={{ color: COLORS.textPrimary }}>Performance</h2>
              <p className='m-0 mt-0.5 text-sm' style={{ color: COLORS.textMuted }}>Your profit, account health and money owed at a glance.</p>
            </div>
            <div className='flex items-center gap-3 flex-wrap'>
              <ProductCountsNote
                total={productsInMarketplace}
                listings={dashboardInfo?.totalProductCount}
                sold={grossProfitData.hasFinanceData && !grossProfitData.loading ? costCoverage.total : null}
              />
              <ProductCostsControl />
            </div>
          </div>
          {/* KPI row — real data: reimbursements owed, wasted ad spend, net profit, account health */}
          <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-[22px]'>
            <KPICard
              label="Money Amazon Owes You"
              meaning="Unclaimed FBA reimbursements"
              tooltip="Estimated amount Amazon may owe you for lost, damaged or over-charged items. Most claims must be filed within 60 days, and you still have to file each one."
              loading={!isPhase1Complete || reimbursementLoading}
              value={formatFullCurrency(expectedReimbursement)}
              status={expectedReimbursement > 0 ? STATUS.SETUP : undefined}
              statusLabel={expectedReimbursement > 0 ? 'Ready to claim' : undefined}
              noData={expectedReimbursement > 0 ? undefined : {
                message: 'No unclaimed reimbursements found for this period.',
                actionLabel: 'View reimbursements',
                href: '/seller-central-checker/reimbursement-dashboard',
              }}
              footnote={[reimbursementNote, formatRelativeTime(reimbursementLastFetched) ? `Updated ${formatRelativeTime(reimbursementLastFetched)}` : null].filter(Boolean).join(' · ') || undefined}
              onClick={() => navigate('/seller-central-checker/reimbursement-dashboard')}
            />

            <KPICard
              label="Total Sales"
              meaning="Everything you sold this period"
              tooltip="Total revenue in the selected date range, before Amazon fees, refunds, ad spend and product costs."
              loading={grossProfitData.loading}
              value={formatFullCurrency(grossProfitData.totalSales)}
              footnote={totalSalesNote}
              noData={grossProfitData.hasFinanceData ? undefined : {
                message: 'No finance data available for this period yet.',
                actionLabel: 'View breakdown',
                onAction: (e) => { e.preventDefault(); e.stopPropagation(); scrollToTotalSales(); },
              }}
              onClick={() => navigate('/seller-central-checker/profitibility-dashboard')}
            />

            <KPICard
              label="Gross Profit"
              meaning={grossProfitMarginLabel || 'What you kept after costs'}
              tooltip="Sales minus Amazon fees (referral, fulfilment, storage, aged inventory and low-inventory fees), ad spend, refunds, overhead and product cost where provided. The same figure shown in Where Your Money Goes below."
              loading={grossProfitData.loading}
              value={formatFullCurrency(grossProfitData.grossProfitRaw)}
              status={grossProfitStatus}
              statusLabel={grossProfitStatusLabel}
              footnote={(marginBar || biggestCostNote || grossProfitFootnote) ? (
                <div className='flex flex-col gap-2'>
                  {marginBar}
                  {biggestCostNote && <span>{biggestCostNote}</span>}
                  {grossProfitFootnote && (
                    <span>
                      {grossProfitFootnote}{' '}
                      <button
                        type='button'
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); openCostsModal(); }}
                        className='underline font-semibold'
                        style={{ color: COLORS.accent }}
                      >
                        Add costs
                      </button>
                    </span>
                  )}
                </div>
              ) : undefined}
              noData={grossProfitData.hasFinanceData ? undefined : {
                message: 'No finance data available for this period yet.',
                actionLabel: 'View breakdown',
                onAction: (e) => { e.preventDefault(); e.stopPropagation(); scrollToTotalSales(); },
              }}
              onClick={() => navigate('/seller-central-checker/profitibility-dashboard')}
            />

            <div className='rounded-2xl border flex items-center gap-4 p-5' style={{ background: COLORS.surface, borderColor: COLORS.border }}>
              <div className='flex-1 min-w-0 flex flex-col gap-2.5'>
                <div>
                  <div className='text-sm font-semibold uppercase tracking-wide' style={{ color: COLORS.textSecondary }} title={AHR_EXPLANATION}>Account Health</div>
                  <div className='text-xs mt-0.5' style={{ color: COLORS.textMuted }} title={AHR_EXPLANATION}>
                    {healthMissing ? 'Amazon-facing risk · Current' : `Amazon health rating ${ratingText(healthPercentage, healthAhrScore)} · Current`}
                  </div>
                </div>
                {isPhase2Complete ? (
                  <>
                    <StatusPill status={healthPillStatus} />
                    <div className='text-sm' style={{ color: COLORS.textSecondary }}>
                      {healthSummary(healthLevel, healthMissing)}
                    </div>
                    <div className='h-px' style={{ background: COLORS.border }} />
                    <div className='text-sm' style={{ color: COLORS.textMuted }}>{totalIssues.toLocaleString()} open issues (the same list as Tasks)</div>
                  </>
                ) : (
                  <>
                    <div className='h-5 w-20 rounded animate-pulse' style={{ background: COLORS.border }} />
                    <div className='h-8 w-full rounded animate-pulse' style={{ background: COLORS.border }} />
                  </>
                )}
              </div>
              {isPhase2Complete && (
                <HealthGauge percentage={healthPercentage} status={healthPillStatus} />
              )}
            </div>
          </div>

          <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-[22px]'>
            <KPICard
              label="Potential Profit Impact"
              meaning="Recurring monthly profit from open tasks · Same as Tasks"
              tooltip="Recurring monthly profit your open tasks could win back, based on the last 30 days. De-duplicated per product and per campaign, so overlapping fixes and the same ad spend are not counted twice. Lost sales (revenue, not profit) and one-time claims Amazon may owe you are shown separately and are not included. Task rows can show individual amounts that do not add up to this headline."
              loading={!profitImpactReady}
              value={formatFullCurrency(taskRecoverableAmount)}
              status={taskRecoverableAmount > 0 ? STATUS.GOOD : undefined}
              statusLabel={taskRecoverableAmount > 0 ? 'Impact estimate' : undefined}
              footnote={separateFiguresNote.length > 0 ? `Not included: ${separateFiguresNote.join(' · ')}` : undefined}
              className="min-h-[188px]"
            />
            {runSingleFetches && (
              <KPICard
                label="Fees at Risk"
                meaning="Fees you can still avoid this month · Current"
                tooltip="Amazon's estimate of fees you can still avoid this month: aged inventory surcharge, low-inventory fee and storage utilization surcharge. It is separate from Potential Profit Impact. Returns processing fees are not included yet."
                loading={feesAtRiskLoading}
                value={feesAtRiskTotal != null ? formatFullCurrency(feesAtRiskTotal) : undefined}
                secondaryValue={feesAtRisk?.lowInventoryFee ? `${feesAtRisk.lowInventoryFee.products} low-inventory fee product${feesAtRisk.lowInventoryFee.products === 1 ? '' : 's'}` : undefined}
                status={(feesAtRisk?.agedSurcharge?.amount > 0 || feesAtRisk?.lowInventoryFee?.products > 0 || feesAtRisk?.storageUtilization?.amount > 0) ? STATUS.WATCH : undefined}
                statusLabel={(feesAtRisk?.available || feesAtRisk?.storageUtilization)
                  ? ((feesAtRisk?.agedSurcharge?.amount > 0 || feesAtRisk?.lowInventoryFee?.products > 0 || feesAtRisk?.storageUtilization?.amount > 0) ? 'Avoidable' : undefined)
                  : 'Waiting for data'}
                noData={(feesAtRisk?.available || feesAtRisk?.storageUtilization) ? undefined : {
                  // Nothing for the seller to set up: Amazon's report has to arrive (or be re-read).
                  message: feesAtRisk?.reason === 'stale'
                    ? 'Amazon\'s inventory planning report for this marketplace is out of date. Fees at risk appear after the next one is read.'
                    : feesAtRisk?.reason === 'columns_missing'
                      ? 'Fees at risk appear after the next daily read of Amazon\'s inventory planning report.'
                      : 'Fees at risk appear once Amazon\'s inventory planning report has been read for this marketplace.',
                }}
                footnote={(feesAtRisk?.available || feesAtRisk?.storageUtilization) ? 'Amazon estimates; returns fees not included.' : undefined}
                onClick={() => setFeesAtRiskModalOpen(true)}
                className="min-h-[188px]"
              />
            )}
          </div>

          <div className='mb-3 mt-2'>
            <h2 className='m-0 text-lg font-semibold tracking-[-0.01em]' style={{ color: COLORS.textPrimary }}>Ads</h2>
            <p className='m-0 mt-0.5 text-sm' style={{ color: COLORS.textMuted }}>How your ad campaigns are performing for this period.</p>
          </div>
          {/* Advertising — the same 10 PPC boxes as the Campaign Audit page */}
          <div className='mb-[22px]'>
            <CampaignAuditKpis kpiData={campaignAuditKpis} loading={ppcKPISummaryLoading || ppcKpi.waiting || customRangeMoneyWastedLoading} groupLabels variant='dashboard' />
          </div>

          <div className='mb-3 mt-2'>
            <h2 className='m-0 text-lg font-semibold tracking-[-0.01em]' style={{ color: COLORS.textPrimary }}>What to fix first</h2>
            <p className='m-0 mt-0.5 text-sm' style={{ color: COLORS.textMuted }}>The actions worth the most to your profit, in order.</p>
          </div>
          {/* Top Things to Fix — every row reuses a value already computed above, or already
              shown elsewhere on this page (ProductChecker.jsx's category counts). */}
          <div ref={topFixesSectionRef} className='rounded-2xl border overflow-hidden mb-[22px]' style={{ background: COLORS.surface, borderColor: COLORS.border }}>
            <div className='flex items-center gap-4 px-7 py-5 border-b flex-wrap' style={{ borderColor: COLORS.border }}>
              <div className='flex-1 min-w-[240px]'>
                <div className='flex items-center gap-2'>
                  <h2 className='m-0 text-xl font-semibold' style={{ color: COLORS.textPrimary }}>Top things to fix</h2>
                  <span className='text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full border' style={{ color: COLORS.textMuted, borderColor: COLORS.border }} title='These show your account as it is now; they do not change with the date range.'>Current</span>
                  <button
                    type='button'
                    onClick={() => askQMate?.()}
                    className='flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-full text-xs font-semibold border transition-colors'
                    style={{ background: 'rgba(59,130,246,.12)', borderColor: 'rgba(59,130,246,.35)', color: '#7EA8F8' }}
                    title='Ask QMate about these fixes'
                  >
                    <span className='w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold' style={{ background: COLORS.accent, color: '#061021' }}>Q</span>
                    QMate
                  </button>
                </div>
                <p className='m-0 mt-1 text-sm' style={{ color: COLORS.textSecondary }}>The top things to fix, ordered by estimated profit impact. Group amounts can overlap and may not add up to Potential Profit.</p>
              </div>
              <div className='text-right'>
                <div className='text-xs font-semibold uppercase tracking-wide' style={{ color: COLORS.textMuted }}>Shown group impact</div>
                <div className='text-xl font-bold tabular-nums' style={{ color: getStatusConfig(STATUS.GOOD).color }}>{formatFullCurrency(topFixesAmount)}</div>
              </div>
            </div>

            {!verdictDataReady ? (
              <div className='p-7 flex flex-col gap-3'>
                {[0, 1, 2].map((i) => (
                  <div key={i} className='h-16 rounded-lg animate-pulse' style={{ background: COLORS.border }} />
                ))}
              </div>
            ) : visibleFixes.length > 0 ? (
              visibleFixes.map((fix, index) => (
                <ActionCard
                  key={fix.key}
                  rank={index + 1}
                  status={fix.status}
                  title={fix.title}
                  badge={fix.badge}
                  why={fix.why}
                  value={fix.value}
                  valueLabel={fix.valueLabel}
                  ctaLabel={fix.ctaLabel}
                  onCta={fix.onCta}
                  onLater={() => setDismissedFixKeys((prev) => [...prev, fix.key])}
                />
              ))
            ) : (
              <div className='py-11 px-7 text-center'>
                <div className='text-3xl mb-2' style={{ color: getStatusConfig(STATUS.GOOD).color }}>✓</div>
                <div className='text-base font-semibold mb-1' style={{ color: COLORS.textPrimary }}>All clear for now</div>
                <div className='text-sm' style={{ color: COLORS.textSecondary }}>Nothing high-impact is outstanding right now.</div>
                {dismissedFixKeys.length > 0 && (
                  <button
                    type='button'
                    onClick={() => setDismissedFixKeys([])}
                    className='mt-4 px-3.5 py-1.5 rounded-md text-xs font-medium border'
                    style={{ borderColor: COLORS.border, color: COLORS.textSecondary }}
                  >
                    Restore snoozed
                  </button>
                )}
              </div>
            )}

            {verdictDataReady && visibleFixes.length > 0 && (
              <div className='flex items-center justify-between gap-4 flex-wrap px-7 py-4'>
                <button
                  type='button'
                  onClick={() => navigate('/seller-central-checker/issues')}
                  className='text-sm font-medium'
                  style={{ color: COLORS.textSecondary }}
                >
                  See all {totalIssues.toLocaleString()} issues →
                </button>
                <span className='text-xs' style={{ color: COLORS.textMuted }}>Amounts in {currency} are estimates. These tips show your account as it is now, not for the selected period.</span>
              </div>
            )}
          </div>

          <div className='mb-3 mt-2'>
            <h2 className='m-0 text-lg font-semibold tracking-[-0.01em]' style={{ color: COLORS.textPrimary }}>Sales & profit</h2>
            <p className='m-0 mt-0.5 text-sm' style={{ color: COLORS.textMuted }}>What you sold and where the money goes.</p>
          </div>
          {/* Where your money goes */}
          <motion.div ref={totalSalesSectionRef} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className='rounded-2xl border overflow-visible mb-[22px]' style={{ background: COLORS.surface, borderColor: COLORS.border }}>
            {/* Phase 1 is all it needs (the date window). Waiting for phase 3 — the slowest
                request on the page — used to hold Total Sales / Gross Profit back for seconds. */}
            {!isPhase1Complete ? (
              <div className="p-5"><SkeletonChart height={220} /></div>
            ) : (
              <ErrorBoundary title="Sales Data Unavailable" message="Unable to load sales data.">
                <TotalSales onGrossProfitChange={setGrossProfitData} />
              </ErrorBoundary>
            )}
          </motion.div>

      </div>
      <AnimatePresence>
        {feesAtRiskModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center px-4 py-6"
            style={{ background: 'rgba(2,6,23,.72)' }}
            onClick={() => setFeesAtRiskModalOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-3xl max-h-[86vh] overflow-hidden rounded-2xl border shadow-2xl"
              style={{ background: COLORS.surface, borderColor: COLORS.border }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4 px-6 py-5 border-b" style={{ borderColor: COLORS.border }}>
                <div>
                  <h2 className="m-0 text-xl font-semibold" style={{ color: COLORS.textPrimary }}>Fees at Risk details</h2>
                  <p className="m-0 mt-1 text-sm" style={{ color: COLORS.textSecondary }}>
                    Amazon fee estimates behind the Dashboard card. Dollar rows add up to the Fees at Risk total.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFeesAtRiskModalOpen(false)}
                  className="w-8 h-8 rounded-lg border text-lg leading-none"
                  style={{ borderColor: COLORS.border, color: COLORS.textSecondary, background: 'transparent' }}
                  aria-label="Close Fees at Risk details"
                >
                  ×
                </button>
              </div>

              <div className="overflow-y-auto max-h-[calc(86vh-88px)] px-6 py-5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
                  <div className="rounded-xl border p-3" style={{ borderColor: COLORS.border, background: 'rgba(255,255,255,.03)' }}>
                    <div className="text-[11px] uppercase tracking-wide font-semibold" style={{ color: COLORS.textMuted }}>Fees at Risk total</div>
                    <div className="mt-1 text-2xl font-bold tabular-nums" style={{ color: COLORS.textPrimary }}>{formatFullCurrency(feesAtRiskTotal || 0)}</div>
                  </div>
                  <div className="rounded-xl border p-3" style={{ borderColor: COLORS.border, background: 'rgba(255,255,255,.03)' }}>
                    <div className="text-[11px] uppercase tracking-wide font-semibold" style={{ color: COLORS.textMuted }}>Aged surcharge</div>
                    <div className="mt-1 text-lg font-bold tabular-nums" style={{ color: COLORS.textPrimary }}>{formatFullCurrency(feesAtRiskAgedTotal)}</div>
                    <div className="text-xs mt-0.5" style={{ color: COLORS.textMuted }}>{feesAtRiskAgedItems.length} product{feesAtRiskAgedItems.length === 1 ? '' : 's'} listed below</div>
                  </div>
                  <div className="rounded-xl border p-3" style={{ borderColor: COLORS.border, background: 'rgba(255,255,255,.03)' }}>
                    <div className="text-[11px] uppercase tracking-wide font-semibold" style={{ color: COLORS.textMuted }}>Storage utilization</div>
                    <div className="mt-1 text-lg font-bold tabular-nums" style={{ color: COLORS.textPrimary }}>{formatFullCurrency(feesAtRiskStorageAmount)}</div>
                    <div className="text-xs mt-0.5" style={{ color: COLORS.textMuted }}>
                      {feesAtRisk?.storageUtilization?.ratio != null ? `${feesAtRisk.storageUtilization.ratio} weeks of stock` : 'No surcharge estimate'}
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border overflow-hidden" style={{ borderColor: COLORS.border }}>
                  <div className="grid grid-cols-[1fr_auto] gap-3 px-4 py-2.5 text-[11px] uppercase tracking-wide font-semibold" style={{ color: COLORS.textMuted, background: 'rgba(255,255,255,.03)' }}>
                    <span>Fee item</span>
                    <span>Amount</span>
                  </div>

                  {feesAtRiskStorageAmount > 0 && (
                    <div className="grid grid-cols-[1fr_auto] gap-3 px-4 py-3 border-t" style={{ borderColor: COLORS.border }}>
                      <div>
                        <div className="font-semibold" style={{ color: COLORS.textPrimary }}>Storage utilization surcharge</div>
                        <div className="text-xs mt-0.5" style={{ color: COLORS.textMuted }}>
                          {feesAtRisk?.storageUtilization?.ratio != null ? `${feesAtRisk.storageUtilization.ratio} weeks of stock` : 'Storage utilization'}{feesAtRisk?.storageUtilization?.month ? ` · ${feesAtRisk.storageUtilization.month}` : ''}
                        </div>
                      </div>
                      <div className="font-semibold tabular-nums" style={{ color: COLORS.textPrimary }}>{formatFullCurrency(feesAtRiskStorageAmount)}</div>
                    </div>
                  )}

                  {feesAtRiskAgedItems.map((item) => (
                    <div key={item.asin} className="grid grid-cols-[1fr_auto] gap-3 px-4 py-3 border-t" style={{ borderColor: COLORS.border }}>
                      <div>
                        <div className="font-semibold" style={{ color: COLORS.textPrimary }}>{item.asin || 'Unknown ASIN'}</div>
                        <div className="text-xs mt-0.5" style={{ color: COLORS.textMuted }}>Aged inventory surcharge estimate</div>
                      </div>
                      <div className="font-semibold tabular-nums" style={{ color: COLORS.textPrimary }}>{formatFullCurrency(item.amount || 0)}</div>
                    </div>
                  ))}

                  {feesAtRiskAgedItems.length === 0 && feesAtRiskStorageAmount <= 0 && (
                    <div className="px-4 py-5 text-sm" style={{ color: COLORS.textSecondary }}>No dollar fee details are available for this marketplace yet.</div>
                  )}
                </div>

                <div className="mt-4 rounded-xl border p-4" style={{ borderColor: COLORS.border, background: 'rgba(255,255,255,.03)' }}>
                  <div className="flex items-center justify-between gap-4 text-sm">
                    <span style={{ color: COLORS.textSecondary }}>Dollar rows total</span>
                    <strong className="tabular-nums" style={{ color: COLORS.textPrimary }}>{formatFullCurrency(feesAtRiskTotal || 0)}</strong>
                  </div>
                  <p className="m-0 mt-2 text-xs" style={{ color: COLORS.textMuted }}>
                    Low-inventory fee is shown as a product count only because Amazon does not provide a dollar amount in this report.
                    {feesAtRiskLowInventoryAsins.length > 0 ? ` Affected ASINs: ${feesAtRiskLowInventoryAsins.join(', ')}.` : ' No low-inventory-fee products are reported.'}
                  </p>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export default Dashboard
