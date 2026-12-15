import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { DateRange } from 'react-date-range';
import 'react-date-range/dist/styles.css';
import 'react-date-range/dist/theme/default.css';
import './Calendar.css';
import axios from 'axios'
import {useDispatch, useSelector} from 'react-redux'
import {UpdateDashboardInfo, setDashboardInfo, setCalendarMode, setDashboardDateRange} from '../../redux/slices/DashboardSlice.js'
import { fetchProfitabilityDateRange, setProfitabilityDateRange } from '../../redux/slices/PageDataSlice.js'
import { addBrand } from '../../redux/slices/authSlice.js'
// PPC metrics are now filtered locally in Dashboard based on ppcDateWiseMetrics
// No need to fetch filtered metrics from API
import PulseLoader from "react-spinners/PulseLoader";
import { useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Check } from 'lucide-react';

import {
  subDays,
  subMonths,
  addMonths,
  addYears,
  setMonth,
  setYear,
  startOfMonth,
  startOfWeek,
  startOfYear,
  endOfMonth,
  endOfWeek,
  isSameDay,
  format,
} from 'date-fns';
import { parseLocalDate } from '../../utils/dateUtils.js';
import { resolveLatestSelectableDate } from '../../utils/calendarBounds.js';

/** Use in mousedown handlers so portaled dropdown clicks don’t close the picker */
export function isClickInsideGaCalDropdown(target) {
  return Boolean(target?.closest?.('[data-ga-cal-dropdown="true"]'));
}

const gaCalLayoutSpring = {
  type: 'spring',
  stiffness: 320,
  damping: 30,
  mass: 0.92,
};

/** Match react-date-range Calendar visible months (forwards / backwards). */
function visibleMonthAtIndex(focus, index, monthsShown, calendarFocus) {
  if (calendarFocus === 'backwards') {
    return subMonths(focus, monthsShown - 1 - index);
  }
  return addMonths(focus, index);
}

function readPortalStyle(anchorRef, dropdownEl) {
  if (!anchorRef?.current || typeof window === 'undefined') return null;
  const r = anchorRef.current.getBoundingClientRect();
  const gap = 8;
  const edge = 8; // minimum distance from the viewport edges
  const viewportWidth = document.documentElement.clientWidth;
  const base = { position: 'fixed', top: r.bottom + gap, zIndex: 10050 };
  const width = dropdownEl?.offsetWidth;
  if (!width) {
    // First paint, before the dropdown has been measured: already centred.
    return { ...base, left: 0, right: 0, marginInline: 'auto', width: 'max-content' };
  }
  // Centred in the window, like Bid Bison's picker, and never past either edge.
  const preferredLeft = (viewportWidth - width) / 2;
  const maxLeft = Math.max(edge, viewportWidth - width - edge);
  const left = Math.min(Math.max(edge, preferredLeft), maxLeft);
  return { ...base, left, right: 'auto' };
}

// Only the newest range's background reply may write to the store: an older reply arriving after
// the seller picked another range would put the old window back.
let rangeRequestSeq = 0;

export default function DateFilter({ setOpenCalender, setSelectedPeriod, anchorRef }) {
  const navigate=useNavigate();
  const location = useLocation();
  const dispatch=useDispatch()
  const [Loader,setLoader]=useState(false);
  const isDemoRoute = location.pathname.includes('/seller-central-checker-demo');
  const isProfitabilityRoute = location.pathname.includes('profitibility');
  // The main Dashboard: every card fetches its own figures for the window, and the page reads only
  // the dates from the Redux state. So a new range is applied at once and the cards start loading;
  // the old request (getDataFromDate, or /pagewise/dashboard for "Last 30 days", 13 MB on a big
  // account) still runs, in the background, for the pages that read its other fields (Reports, the
  // PPC dashboard, the issues product table).
  const isMainDashboardRoute = /\/seller-central-checker\/dashboard\/?$/.test(location.pathname);
  const phase1Window = useSelector(state => state.pageData?.dashboardPhase1?.data);
  
  // Get createdAccountDate from Redux
  const dashboardInfo = useSelector(state => state.Dashboard?.DashBoardInfo);
  const createdAccountDate = dashboardInfo?.createdAccountDate;
  
  // Calculate minimum selectable date (one month before account creation date)
  const getMinimumDate = () => {
    if (createdAccountDate) {
      const accountCreationDate = new Date(createdAccountDate.createdAt);
      return subMonths(accountCreationDate, 1);
    }
    // Fallback to 6 months ago if no account date is available
    return subMonths(new Date(), 6);
  };
  
  const minimumDate = getMinimumDate();

  // The last day with data: the default window's end, not the end of the range applied now (which
  // would stop you picking or extending a range past what you picked last time).
  const defaultEndFromPhase1 = useSelector(state => state.pageData?.dashboardPhase1?.data?.endDate);
  const profitabilityDefaultEnd = useSelector(state =>
    state.pageData?.profitabilityDates?.calendarMode === 'default' ? state.pageData?.profitabilityDates?.endDate : null);
  const latestSelectableYmd = resolveLatestSelectableDate({
    defaultEndDate: defaultEndFromPhase1 || profitabilityDefaultEnd,
    appliedEndDate: dashboardInfo?.endDate,
    calendarMode: dashboardInfo?.calendarMode,
  });
  
  // Initialize state based on current Redux calendar mode
  const initializeCalendarState = () => {
    const calendarMode = dashboardInfo?.calendarMode || 'default';
    
    if (calendarMode === 'custom') {
      // Custom range is selected - initialize with those dates
      return {
        selectedRange: {
          startDate: parseLocalDate(dashboardInfo.startDate),
          endDate: parseLocalDate(dashboardInfo.endDate),
          key: 'selection',
        },
        thirtyDaysActive: false,
        sevenDaysActive: false,
        fourteenDaysActive: false,
        customActive: true
      };
    } else if (calendarMode === 'last7') {
      // Last 7 days: Use backend's endDate as reference (no calculation from current date)
      // startDate = endDate - 6 days (gives 7 days total)
      const hasBackendDates = dashboardInfo?.startDate && dashboardInfo?.endDate;
      const backendEndDate = hasBackendDates ? parseLocalDate(dashboardInfo.endDate) : subDays(new Date(), 1);
      return {
        selectedRange: {
          startDate: subDays(backendEndDate, 6), // 6 days before backend endDate
          endDate: backendEndDate,               // backend endDate
          key: 'selection',
        },
        thirtyDaysActive: false,
        sevenDaysActive: true,
        fourteenDaysActive: false,
        customActive: false
      };
    } else if (calendarMode === 'last14') {
      const hasBackendDates = dashboardInfo?.startDate && dashboardInfo?.endDate;
      const backendEndDate = hasBackendDates ? parseLocalDate(dashboardInfo.endDate) : subDays(new Date(), 1);
      return {
        selectedRange: {
          startDate: subDays(backendEndDate, 13),
          endDate: backendEndDate,
          key: 'selection',
        },
        thirtyDaysActive: false,
        sevenDaysActive: false,
        fourteenDaysActive: true,
        customActive: false
      };
    } else {
      // Default "Last 30 days" - use actual data range from backend if available
      // This ensures calendar shows the correct date range based on when data was actually fetched
      // Falls back to calculated dates only if backend dates are not available
      const hasBackendDates = dashboardInfo?.startDate && dashboardInfo?.endDate;
      return {
        selectedRange: {
          startDate: hasBackendDates ? parseLocalDate(dashboardInfo.startDate) : subDays(new Date(), 30),
          endDate: hasBackendDates ? parseLocalDate(dashboardInfo.endDate) : subDays(new Date(), 1),
          key: 'selection',
        },
        thirtyDaysActive: true,
        sevenDaysActive: false,
        fourteenDaysActive: false,
        customActive: false
      };
    }
  };
  
  const initialState = initializeCalendarState();
  
  const [selectedRange, setSelectedRange] = useState(initialState.selectedRange);
  const [thirtyDaysActive,setThirtyDaysActive]=useState(initialState.thirtyDaysActive);
  const [sevenDaysActive,setSevenDaysActive]=useState(initialState.sevenDaysActive);
  const [customActive,setCustomActive]=useState(initialState.customActive);
  const [fourteenDaysActive, setFourteenDaysActive] = useState(initialState.fourteenDaysActive || false);
  /** True only after user picks Custom — calendar + apply show on the right.
   * Always starts closed: reopening the dropdown should show the preset menu first,
   * even if Custom is the currently-applied mode (its row still shows a checkmark). */
  const [customPanelOpen, setCustomPanelOpen] = useState(false);
  /** Keeps split popover layout until custom panel exit animation finishes (avoids layout jump) */
  const [splitLayout, setSplitLayout] = useState(true);

  const dropdownRef = useRef(null);
  const [portalPosition, setPortalPosition] = useState(() => readPortalStyle(anchorRef));

  useEffect(() => {
    if (customPanelOpen) setSplitLayout(true);
  }, [customPanelOpen]);

  const updatePortalPosition = useCallback(() => {
    setPortalPosition(readPortalStyle(anchorRef, dropdownRef.current));
  }, [anchorRef]);

  useLayoutEffect(() => {
    if (!anchorRef) {
      setPortalPosition(null);
      return undefined;
    }
    updatePortalPosition();
    window.addEventListener('resize', updatePortalPosition);
    document.addEventListener('scroll', updatePortalPosition, true);
    // Re-clamp whenever the dropdown's own size changes (Custom pane opening/closing).
    let resizeObserver;
    if (typeof ResizeObserver !== 'undefined' && dropdownRef.current) {
      resizeObserver = new ResizeObserver(() => updatePortalPosition());
      resizeObserver.observe(dropdownRef.current);
    }
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', updatePortalPosition);
      document.removeEventListener('scroll', updatePortalPosition, true);
    };
  }, [anchorRef, updatePortalPosition, customPanelOpen, splitLayout]);

  // NOTE: We no longer sync with Redux state changes while the calendar is open.
  // The calendar initializes from Redux state when it mounts (via initializeCalendarState),
  // and user interactions control the state from that point forward.
  // This prevents the calendar from resetting or closing when the user is switching between filters.

  const formatPillDate = (date) =>
    date?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) || '';

  const handleActive=(btnValue)=>{
    switch(btnValue){
      case 'last30':
        setThirtyDaysActive(true);
        setSevenDaysActive(false);
        setFourteenDaysActive(false);
        setCustomActive(false);
        break;
      case 'last7':
        setThirtyDaysActive(false);
        setSevenDaysActive(true);
        setFourteenDaysActive(false);
        setCustomActive(false);
        break;
      case 'custom':
        setThirtyDaysActive(false);
        setSevenDaysActive(false);
        setFourteenDaysActive(false);
        setCustomActive(true);
        break;
      case 'last14':
        setThirtyDaysActive(false);
        setSevenDaysActive(false);
        setFourteenDaysActive(true);
        setCustomActive(false);
        break;
      default:
        setThirtyDaysActive(false);
        setSevenDaysActive(false);
        setFourteenDaysActive(false);
        setCustomActive(false);
        break;
    }
  }

  const submitdateRange = async (e) => {
    e.preventDefault();
    
    // Update selected period text for custom range
    if (customActive && setSelectedPeriod) {
      const formatDate = (date) => date.toLocaleDateString('en-US', { 
        month: 'short', 
        day: 'numeric', 
        year: 'numeric' 
      });
      setSelectedPeriod(`${formatDate(selectedRange.startDate)} - ${formatDate(selectedRange.endDate)}`);
    }

    await applyDateRange(selectedRange, 'custom');
    // Interaction flag will be reset in applyDateRange's finally block
  }

  const handlePreset = async (type) => {
    const today = new Date();

    switch (type) {
      case 'last30':
        setCustomPanelOpen(false);
        handleActive('last30');
        // Use existing backend dates if available, otherwise fallback to calculated dates
        // This prevents showing incorrect dates before the API call returns
        const hasExistingBackendDates = dashboardInfo?.startDate && dashboardInfo?.endDate;
        const defaultRange = {
          startDate: hasExistingBackendDates ? parseLocalDate(dashboardInfo.startDate) : subDays(today, 30),
          endDate: hasExistingBackendDates ? parseLocalDate(dashboardInfo.endDate) : subDays(today, 1),
          key: 'selection',
        };
        setSelectedRange(defaultRange);
        if (setSelectedPeriod) setSelectedPeriod('Last 30 Days');
        
        // Set calendar mode to default
        dispatch(setCalendarMode('default'));

        if (isDemoRoute) {
          await applyDateRange(defaultRange, 'last30');
        } else if (isProfitabilityRoute) {
          dispatch(setCalendarMode('default'));
          try {
            const result = await dispatch(fetchProfitabilityDateRange()).unwrap();
            if (result?.startDate && result?.endDate) {
              setSelectedRange({
                startDate: parseLocalDate(result.startDate),
                endDate: parseLocalDate(result.endDate),
                key: 'selection',
              });
              dispatch(setDashboardDateRange({
                startDate: result.startDate,
                endDate: result.endDate,
                calendarMode: 'default',
              }));
            }
          } catch (err) {
            console.error('Profitability date range reset failed:', err);
          }
          setOpenCalender(false);
        } else {
          await applyDefaultDateRange();
        }
        break;
      case 'last7':
        setCustomPanelOpen(false);
        handleActive('last7');
        // Last 7 days: Use backend's endDate as reference (no calculation from current date)
        // endDate = from backend, startDate = endDate - 6 days (gives 7 days total)
        const backendEndDateFor7 = parseLocalDate(latestSelectableYmd);
        const last7Range = {
          startDate: subDays(backendEndDateFor7, 6), // 6 days before backend endDate
          endDate: backendEndDateFor7,               // backend endDate
          key: 'selection',
        };
        setSelectedRange(last7Range);
        if (setSelectedPeriod) setSelectedPeriod('Last 7 Days');
        
        // Set calendar mode to last7
        dispatch(setCalendarMode('last7'));
        
        // Make API call with last 7 days range (relative to backend endDate)
        await applyDateRange(last7Range, 'last7');
        break;
      case 'last14':
        setCustomPanelOpen(false);
        handleActive('last14');
        const backendEndDateFor14 = parseLocalDate(latestSelectableYmd);
        const last14Range = {
          startDate: subDays(backendEndDateFor14, 13),
          endDate: backendEndDateFor14,
          key: 'selection',
        };
        setSelectedRange(last14Range);
        if (setSelectedPeriod) setSelectedPeriod('Last 14 Days');
        dispatch(setCalendarMode('last14'));
        await applyDateRange(last14Range, 'last14');
        break;
      case 'custom':
        handleActive('custom');
        break;
      case 'yesterday':
      case 'thisWeek':
      case 'lastWeek':
      case 'thisMonth':
      case 'lastMonth':
      case 'yearToDate':
      case 'lifeTime': {
        const [from, to] = presetRangeOf(type);
        const range = { startDate: clampStart(from), endDate: to, key: 'selection' };
        handleActive('custom');
        setSelectedRange(range);
        if (setSelectedPeriod) setSelectedPeriod(presetDefs.find((p) => p.id === type)?.label || 'Custom');
        await applyDateRange(range, 'custom');
        break;
      }
      default:
        break;
    }
  };

  const applyDefaultDateRange = async () => {
    const seq = ++rangeRequestSeq;
    if (isMainDashboardRoute && phase1Window?.startDate && phase1Window?.endDate) {
      dispatch(setDashboardDateRange({
        startDate: phase1Window.startDate,
        endDate: phase1Window.endDate,
        calendarMode: 'default',
      }));
      setSelectedRange({
        startDate: parseLocalDate(phase1Window.startDate),
        endDate: parseLocalDate(phase1Window.endDate),
        key: 'selection',
      });
      setOpenCalender(false);
      axios.get(`${import.meta.env.VITE_BASE_URI}/api/pagewise/dashboard`, { withCredentials: true })
        .then((response) => {
          if (seq !== rangeRequestSeq || response.status !== 200) return;
          const dashboardData = response.data?.data?.dashboardData;
          if (!dashboardData) return;
          const existingDashboard = dashboardInfo || {};
          dispatch(setDashboardInfo({
            ...dashboardData,
            // The window was set above; keep it even if this reply's dates are formatted differently.
            startDate: phase1Window.startDate,
            endDate: phase1Window.endDate,
            calendarMode: 'default',
            first: existingDashboard.first ?? dashboardData?.first ?? null,
            second: existingDashboard.second ?? dashboardData?.second ?? null,
            third: existingDashboard.third ?? dashboardData?.third ?? null,
            fourth: existingDashboard.fourth ?? dashboardData?.fourth ?? null,
            topPriorityProductsSales: existingDashboard.topPriorityProductsSales ?? []
          }));
          if (dashboardData?.Brand) dispatch(addBrand(dashboardData.Brand));
        })
        .catch((error) => console.warn('Background dashboard refresh failed:', error?.message));
      return;
    }

    setLoader(true);
    
    try {
      // NEW: Fetch pre-calculated dashboard data from the page-wise endpoint
      // The backend now handles all calculations
      const response = await axios.get(`${import.meta.env.VITE_BASE_URI}/api/pagewise/dashboard`, {
        withCredentials: true
      });

      if (response.status !== 200) {
        navigate(`/error/${response.status}`);
        return;
      }

      // Dashboard data is now pre-calculated by the backend
      const dashboardData = response.data?.data?.dashboardData;

      // Update Redux store with complete dashboard data while preserving
      // phase-4 top-products fields that are loaded separately.
      const existingDashboard = dashboardInfo || {};
      dispatch(setDashboardInfo({
        ...dashboardData,
        first: existingDashboard.first ?? dashboardData?.first ?? null,
        second: existingDashboard.second ?? dashboardData?.second ?? null,
        third: existingDashboard.third ?? dashboardData?.third ?? null,
        fourth: existingDashboard.fourth ?? dashboardData?.fourth ?? null,
        topPriorityProductsSales: existingDashboard.topPriorityProductsSales ?? []
      }));

      // PPC metrics are now filtered locally in Dashboard
      // When calendarMode is 'default', Dashboard will use ppcSummaryLatest
      console.log('=== Calendar: Last 30 days selected, Dashboard will use latest PPC metrics ===');
      
      // Update the calendar's selected range to match the actual backend dates
      // This ensures the calendar displays the correct date range based on when data was actually fetched
      if (dashboardData?.startDate && dashboardData?.endDate) {
        setSelectedRange({
          startDate: parseLocalDate(dashboardData.startDate),
          endDate: parseLocalDate(dashboardData.endDate),
          key: 'selection',
        });
        console.log('Calendar: Updated selectedRange from backend dates:', dashboardData.startDate, 'to', dashboardData.endDate);
      }
      
      // Dispatch brand name if available
      if (dashboardData?.Brand) {
        dispatch(addBrand(dashboardData.Brand));
      }

    } catch (error) {
      console.error('Error fetching default dashboard data:', error);
      navigate('/error/500');
    } finally {
      setLoader(false);
      setOpenCalender(false);
    }
  };

  const applyDateRange = async (range, periodType = null) => {
    setLoader(true);
    const startDate = range.startDate;
    const endDate = range.endDate;

    // Format dates properly for URL (ISO format: YYYY-MM-DD)
    const formatDateForURL = (date) => {
      const d = new Date(date);
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };

    const formattedStartDate = formatDateForURL(startDate);
    const formattedEndDate = formatDateForURL(endDate);

    // Profitability page: update isolated date slice only (no legacy analyse / TotalSales refresh)
    if (isProfitabilityRoute) {
      try {
        let calendarMode = 'custom';
        if (periodType === 'last7') calendarMode = 'last7';
        else if (periodType === 'last14') calendarMode = 'last14';
        else if (periodType === 'last30' || periodType === 'last31') calendarMode = 'default';

        dispatch(setProfitabilityDateRange({
          startDate: formattedStartDate,
          endDate: formattedEndDate,
          calendarMode,
        }));
        dispatch(setDashboardDateRange({
          startDate: formattedStartDate,
          endDate: formattedEndDate,
          calendarMode,
        }));
        dispatch(setCalendarMode(calendarMode));
      } catch (error) {
        console.error('Profitability calendar update failed:', error);
      } finally {
        setLoader(false);
        setOpenCalender(false);
      }
      return;
    }
    
    const seq = ++rangeRequestSeq;
    const rangeUrl = `${import.meta.env.VITE_BASE_URI}/app/analyse/getDataFromDate?startDate=${encodeURIComponent(formattedStartDate)}&endDate=${encodeURIComponent(formattedEndDate)}${periodType ? `&periodType=${periodType}` : ''}`;

    if (isMainDashboardRoute) {
      let calendarMode = 'custom';
      if (periodType === 'last7') calendarMode = 'last7';
      else if (periodType === 'last14') calendarMode = 'last14';
      else if (periodType === 'last30' || periodType === 'last31') calendarMode = 'default';
      dispatch(setDashboardDateRange({ startDate: formattedStartDate, endDate: formattedEndDate, calendarMode }));
      dispatch(setCalendarMode(calendarMode));
      setLoader(false);
      setOpenCalender(false);
      axios.get(rangeUrl, { withCredentials: true })
        .then((dateResponse) => {
          if (seq !== rangeRequestSeq || dateResponse.status !== 200) return;
          const d = dateResponse.data?.data || {};
          dispatch(UpdateDashboardInfo({
            // The window the cards already use: the reply only adds the other fields.
            startDate: formattedStartDate,
            endDate: formattedEndDate,
            financeData: d.FinanceData,
            reimburstmentData: d.reimburstmentData,
            WeeklySales: d.TotalSales?.totalSales ?? null,
            TotalSales: d.TotalSales?.dateWiseSales,
            GetOrderData: d.GetOrderData,
            calendarMode,
            createdAccountDate: createdAccountDate
          }));
        })
        .catch((error) => console.warn('Background range refresh failed:', error?.message));
      return;
    }

    try {
      // Add periodType as query parameter - properly encode dates
      const url = rangeUrl;
      const dateResponse = await axios.get(url, {withCredentials: true});

      if (dateResponse.status !== 200) {
        navigate(`/error/${dateResponse.status}`);
      }

      // Determine calendar mode based on periodType
      let calendarMode = 'custom'; // default
      if (periodType === 'last7') {
        calendarMode = 'last7';
      } else if (periodType === 'last14') {
        calendarMode = 'last14';
      } else if (periodType === 'last30' || periodType === 'last31') {
        calendarMode = 'default';
      } else if (periodType === 'custom') {
        calendarMode = 'custom';
      }

      const responseStartDate = dateResponse?.data?.data?.startDate;
      const responseEndDate = dateResponse?.data?.data?.endDate;
      const resolvedStartDate = responseStartDate || formattedStartDate;
      const resolvedEndDate = responseEndDate || formattedEndDate;
      
      dispatch(UpdateDashboardInfo({
        startDate: resolvedStartDate,
        endDate: resolvedEndDate,
        financeData: dateResponse.data.data.FinanceData,
        reimburstmentData: dateResponse.data.data.reimburstmentData,
        // totalSales is null when the range has no finance data — kept null (not available), not 0
        WeeklySales: dateResponse.data.data.TotalSales?.totalSales ?? null,
        TotalSales: dateResponse.data.data.TotalSales?.dateWiseSales,
        GetOrderData: dateResponse.data.data.GetOrderData,
        calendarMode: calendarMode, // Use determined calendar mode
        createdAccountDate: createdAccountDate
      }));
      
      // PPC metrics are now filtered locally in Dashboard based on ppcDateWiseMetrics
      // No need for separate API call - Dashboard will recalculate when dates change

    } catch (error) {
      console.error('Calendar API Error:', error);
      navigate('/error/500');
    } finally {
      setLoader(false);
      setOpenCalender(false);
    }
  };

  const handleRangeChange = (item) => {
    // Picking dates in the calendar (always shown beside the presets, like Bid Bison) makes it a custom range.
    setSelectedRange(item.selection);
    if (!customActive) handleActive('custom');
  };

  // The same nine presets as Bid Bison, every one counted back from the latest day that has data.
  const latestDay = parseLocalDate(latestSelectableYmd);
  const clampStart = (d) => (d < minimumDate ? minimumDate : d);
  const presetRangeOf = (id) => {
    const l = latestDay;
    switch (id) {
      case 'yesterday': return [l, l];
      case 'last7': return [subDays(l, 6), l];
      case 'thisWeek': return [startOfWeek(l), l];
      case 'lastWeek': { const p = subDays(startOfWeek(l), 1); return [startOfWeek(p), endOfWeek(p)]; }
      case 'last30': return [subDays(l, 29), l];
      case 'thisMonth': return [startOfMonth(l), l];
      case 'lastMonth': { const p = subMonths(l, 1); return [startOfMonth(p), endOfMonth(p)]; }
      case 'yearToDate': return [startOfYear(l), l];
      case 'lifeTime': return [minimumDate, l];
      default: return null;
    }
  };
  const matchesPreset = (id) => {
    const r = presetRangeOf(id);
    if (!r || !selectedRange?.startDate || !selectedRange?.endDate) return false;
    return isSameDay(clampStart(r[0]), selectedRange.startDate) && isSameDay(r[1], selectedRange.endDate);
  };
  const presetDefs = [
    { id: 'yesterday', label: 'Yesterday' },
    { id: 'last7', label: 'Last 7 days' },
    { id: 'thisWeek', label: 'This week' },
    { id: 'lastWeek', label: 'Last week' },
    { id: 'last30', label: 'Last 30 days' },
    { id: 'thisMonth', label: 'This month' },
    { id: 'lastMonth', label: 'Last month' },
    { id: 'yearToDate', label: 'Year to date' },
    { id: 'lifeTime', label: 'Life Time' },
  ];
  const presets = presetDefs.map((p) => ({
    ...p,
    active: p.id === 'last30' ? thirtyDaysActive
      : p.id === 'last7' ? sevenDaysActive
        : customActive && matchesPreset(p.id),
  }));
  presets.push({ id: 'custom', label: 'Custom range', active: customActive && !presets.some((p) => p.active) });

  /** Apply in the same row as month/year dropdowns + arrows (navigatorRenderer API) */
  const customNavigatorRenderer = useCallback(
    (focusedDate, changeShownDate, calProps) => {
      const {
        showMonthArrow,
        minDate: navMinDate,
        maxDate: navMaxDate,
        showMonthAndYearPickers,
        ariaLabels = {},
        months: monthsProp = 1,
        calendarFocus = 'forwards',
        direction = 'vertical',
        monthDisplayFormat = 'MMM yyyy',
        locale: navLocale,
      } = calProps;
      const monthsShown = Math.max(1, monthsProp);
      const isDualHeader =
        monthsShown >= 2 && direction === 'horizontal';
      const dateFmtOpts = { locale: navLocale };

      const upperYearLimit = (navMaxDate || addYears(new Date(), 20)).getFullYear();
      const lowerYearLimit = (navMinDate || addYears(new Date(), -100)).getFullYear();
      const monthNames = [...Array(12).keys()].map((i) => calProps.locale.localize.month(i));

      const applyPickerChange = (columnIndex, monthDate, mode, value) => {
        const v = Number(value);
        const updated =
          mode === 'month'
            ? startOfMonth(setMonth(monthDate, v))
            : startOfMonth(setYear(monthDate, v));
        if (isDualHeader && columnIndex === 1) {
          changeShownDate(subMonths(updated, 1), 'set');
        } else {
          changeShownDate(updated, 'set');
        }
      };

      const renderMonthYearSelects = (columnIndex) => {
        const monthDate = isDualHeader
          ? visibleMonthAtIndex(focusedDate, columnIndex, monthsShown, calendarFocus)
          : focusedDate;
        const monthAria =
          columnIndex === 0
            ? ariaLabels.monthPicker
            : ariaLabels.monthPickerSecond || 'Second visible month';
        const yearAria =
          columnIndex === 0
            ? ariaLabels.yearPicker
            : ariaLabels.yearPickerSecond || 'Second visible month year';

        return (
          <span
            key={columnIndex}
            className="rdrMonthAndYearPickers ga-cal__monthNavPickers"
          >
            <span className="rdrMonthPicker">
              <select
                value={monthDate.getMonth()}
                onChange={(e) => applyPickerChange(columnIndex, monthDate, 'month', e.target.value)}
                aria-label={monthAria}
              >
                {monthNames.map((monthName, i) => (
                  <option key={i} value={i}>
                    {monthName}
                  </option>
                ))}
              </select>
            </span>
            <span className="rdrMonthAndYearDivider ga-cal__monthNavDivider" aria-hidden />
            <span className="rdrYearPicker">
              <select
                value={monthDate.getFullYear()}
                onChange={(e) => applyPickerChange(columnIndex, monthDate, 'year', e.target.value)}
                aria-label={yearAria}
              >
                {new Array(upperYearLimit - lowerYearLimit + 1)
                  .fill(upperYearLimit)
                  .map((val, i) => {
                    const year = val - i;
                    return (
                      <option key={year} value={year}>
                        {year}
                      </option>
                    );
                  })}
              </select>
            </span>
          </span>
        );
      };

      const renderTextMonthLabels = () => {
        if (isDualHeader) {
          const m0 = visibleMonthAtIndex(focusedDate, 0, monthsShown, calendarFocus);
          const m1 = visibleMonthAtIndex(focusedDate, 1, monthsShown, calendarFocus);
          return (
            <span className="rdrMonthAndYearPickers ga-cal__monthNavPickers ga-cal__monthNavPickers--labels">
              <span className="ga-cal__monthNavLabel">{format(m0, monthDisplayFormat, dateFmtOpts)}</span>
              <span className="ga-cal__monthNavBetweenPickers" aria-hidden />
              <span className="ga-cal__monthNavLabel">{format(m1, monthDisplayFormat, dateFmtOpts)}</span>
            </span>
          );
        }
        return (
          <span className="rdrMonthAndYearPickers ga-cal__monthNavPickers ga-cal__monthNavPickers--labels">
            <span className="ga-cal__monthNavLabel">
              {monthNames[focusedDate.getMonth()]} {focusedDate.getFullYear()}
            </span>
          </span>
        );
      };

      return (
        <div
          onMouseUp={(e) => e.stopPropagation()}
          className="rdrMonthAndYearWrapper ga-cal__monthNavRow"
        >
          <div className="ga-cal__monthNavLeft">
            <div
              className={`ga-cal__monthNavCluster${isDualHeader ? ' ga-cal__monthNavCluster--dual' : ''}`}
              role="group"
              aria-label={isDualHeader ? 'Visible calendar months' : 'Calendar month and year'}
            >
              {showMonthArrow ? (
                <button
                  type="button"
                  className="rdrNextPrevButton rdrPprevButton ga-cal__monthNavArrow"
                  onClick={() => changeShownDate(-1, 'monthOffset')}
                  aria-label={ariaLabels.prevButton}
                >
                  <i />
                </button>
              ) : null}
              {showMonthAndYearPickers ? (
                isDualHeader ? (
                  <>
                    {renderMonthYearSelects(0)}
                    <span className="ga-cal__monthNavBetweenPickers" aria-hidden />
                    {renderMonthYearSelects(1)}
                  </>
                ) : (
                  renderMonthYearSelects(0)
                )
              ) : (
                renderTextMonthLabels()
              )}
              {showMonthArrow ? (
                <button
                  type="button"
                  className="rdrNextPrevButton rdrNextButton ga-cal__monthNavArrow"
                  onClick={() => changeShownDate(+1, 'monthOffset')}
                  aria-label={ariaLabels.nextButton}
                >
                  <i />
                </button>
              ) : null}
            </div>
          </div>
          <div className="ga-cal__monthNavRight">
            <button
              type="button"
              onClick={submitdateRange}
              className="ga-cal__btn ga-cal__btn--primary ga-cal__btn--navApply"
              disabled={Loader}
            >
              {Loader ? (
                <span className="ga-cal__btnLoading">
                  <PulseLoader color="#ffffff" size={4} />
                  <span>Applying…</span>
                </span>
              ) : (
                'Apply'
              )}
            </button>
          </div>
        </div>
      );
    },
    [Loader, submitdateRange]
  );

  const fixedPortalStyle = anchorRef
    ? (portalPosition ?? readPortalStyle(anchorRef, dropdownRef.current))
    : undefined;

  const dropdown = (
    <motion.div
      ref={dropdownRef}
      data-ga-cal-dropdown="true"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: 'easeOut' }}
      className={`ga-cal-dropdown${anchorRef ? ' ga-cal-dropdown--portal' : ''}`}
      style={fixedPortalStyle}
      onClick={(e) => e.stopPropagation()}
    >
      <motion.div
        layout
        layoutDependency={customPanelOpen}
        role="listbox"
        aria-label="Date range"
        className={`ga-cal-popover ${splitLayout ? 'ga-cal-popover--split' : ''}`}
        transition={{ layout: gaCalLayoutSpring }}
        style={{ borderRadius: 7.2 }}
      >
        {(
          <div className="ga-cal-menu">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={p.active}
                onClick={() => handlePreset(p.id)}
                disabled={Loader}
                className={`ga-cal-menuItem ${p.active ? 'is-active' : ''}`}
              >
                <span className="ga-cal-menuItemLabel">{p.label}</span>
                <span className="ga-cal-menuItemAffix">
                  {p.active ? (
                    <Check className="w-4 h-4" aria-hidden />
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        )}

        {(
            <div className="ga-cal-customPane">
              <div className="ga-cal__rangePills ga-cal__rangePills--compact">
                <div className="ga-cal__pill is-active">
                  <div className="ga-cal__pillLabel">From</div>
                  <div className="ga-cal__pillValue">{formatPillDate(selectedRange?.startDate)}</div>
                </div>
                <div className="ga-cal__pill is-active">
                  <div className="ga-cal__pillLabel">To</div>
                  <div className="ga-cal__pillValue">{formatPillDate(selectedRange?.endDate)}</div>
                </div>
              </div>

              <div className="calendar-container ga-cal__calendar ga-cal__calendar--embedded">
                <DateRange
                  ranges={[selectedRange]}
                  onChange={handleRangeChange}
                  moveRangeOnFirstSelection={false}
                  editableDateInputs
                  rangeColors={['#E5484D']}
                  color="#E5484D"
                  months={2}
                  direction="horizontal"
                  // Keep both months where they are while a range is being picked. Without this the
                  // calendars re-centre on the first clicked day, so the second click lands elsewhere.
                  calendarFocus="forwards"
                  preventSnapRefocus
                  minDate={minimumDate}
                  maxDate={parseLocalDate(latestSelectableYmd)}
                  showDateDisplay={false}
                  className="modern-calendar"
                  navigatorRenderer={customNavigatorRenderer}
                />
              </div>

            </div>
          )}
      </motion.div>
    </motion.div>
  );

  if (anchorRef) {
    return createPortal(dropdown, document.body);
  }
  return dropdown;
}
