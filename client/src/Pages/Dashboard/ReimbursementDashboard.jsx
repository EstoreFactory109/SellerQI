import React, { useState, useMemo, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  DollarSign, AlertCircle, Package, 
  Download, Filter, Search, ChevronDown, ChevronRight,
  FileText, CheckCircle, XCircle, HelpCircle, ExternalLink
} from 'lucide-react';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { useReimbursementData } from '../../hooks/usePageData';
import { AMAZON_CONNECTION_PATH, REIMBURSEMENT_PROMPTS, refunzoDaysTotal, reimbursementWindowFilter } from '../../utils/reimbursementWindow.js';
import { PageSkeleton } from '../../Components/Skeleton/PageSkeletons.jsx';
import { COLORS, TabPills } from '../../Components/Shared/index.js';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'
import useDashboardWindow from '../../hooks/useDashboardWindow.js';
import { formatWindowLabel } from '../../utils/dateUtils.js';

const ReimbursementDashboard = () => {
  const currency = useSelector(state => state.currency?.currency) || '$';
  const navigate = useNavigate();
  
  // Use Redux hook to fetch and get reimbursement data
  const { data, loading, error } = useReimbursementData(true);
  
  // Extract summary and reimbursements from Redux data
  const summary = data?.summary || null;
  const reimbursements = Array.isArray(data?.reimbursements) ? data.reimbursements : [];
  
  // Filter state
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterType, setFilterType] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState('date');
  const [showFilters, setShowFilters] = useState(false);
  const [showUnderpaidOnly, setShowUnderpaidOnly] = useState(false);

  // Tab state for reimbursement types
  const [activeTab, setActiveTab] = useState('shipment');
  const tabsSectionRef = useRef(null);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  // Scroll to top when component mounts to prevent content going under nav bar
  useEffect(() => {
    // Find the scrollable container (MainPagesLayout's overflow-y-auto div)
    const scrollContainer = document.querySelector('section.flex-1.overflow-y-auto');
    if (scrollContainer) {
      scrollContainer.scrollTop = 0;
    }
    // Also try the scrollbar-hide class as fallback
    const altContainer = document.querySelector('.scrollbar-hide');
    if (altContainer) {
      altContainer.scrollTop = 0;
    }
    // Fallback: scroll window to top
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, []);

  // Format currency
  const formatCurrency = (value) => {
    if (!value) return `${currency}0.00`;
    return `${currency}${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  // Format date
  const formatDate = (date) => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('en-US', { 
      month: 'short', 
      day: 'numeric', 
      year: 'numeric' 
    });
  };

  // Format MM/YYYY date as month name (e.g., "12/2025" -> "December 2025")
  const formatMonthName = (dateValue) => {
    if (!dateValue || dateValue === 'N/A' || dateValue === '') {
      return 'N/A';
    }

    // Check if it's MM/YYYY format (e.g., "12/2025" or "01/2026")
    const mmYYYYMatch = dateValue.match(/^(\d{1,2})\/(\d{4})$/);
    if (mmYYYYMatch) {
      const month = parseInt(mmYYYYMatch[1], 10);
      const year = parseInt(mmYYYYMatch[2], 10);
      
      // Create a date object for the first day of that month
      const date = new Date(year, month - 1, 1);
      
      // Format as "Month Year" (e.g., "December 2025")
      return date.toLocaleDateString('en-US', { 
        month: 'long', 
        year: 'numeric' 
      });
    }

    // For other date formats, try to parse and format as month name
    try {
      const date = new Date(dateValue);
      if (isNaN(date.getTime())) {
        return dateValue; // Return original if parsing fails
      }
      return date.toLocaleDateString('en-US', { 
        month: 'long', 
        year: 'numeric' 
      });
    } catch {
      return dateValue; // Return original if error
    }
  };

  // The window the Dashboard is showing: the last 30 days by default, or the picked range (same rule
  // and same helper as the Dashboard's "Money Amazon Owes You" card).
  // The Dashboard's window or the picked range, or (this page opened before the Dashboard) the same default
  // window fetched on its own: the dates the top bar shows are the dates counted here.
  const { calendarMode, startDate: windowStart, endDate: windowEnd } = useDashboardWindow();
  const { inWindow, startDate: countedStart, endDate: countedEnd } = useMemo(
    () => reimbursementWindowFilter({ calendarMode, startDate: windowStart, endDate: windowEnd }),
    [calendarMode, windowStart, windowEnd]
  );
  const windowLabel = countedStart && countedEnd ? formatWindowLabel(countedStart, countedEnd) : 'last 30 days';
  const filterByWindow = (data, dateField = 'date') => (Array.isArray(data) ? data.filter((item) => inWindow(item[dateField])) : []);

  // Refunzo mode (eStore Factory setting): every amount is Refunzo's own finding, never more than Refunzo has.
  // Totals and counts come from Refunzo's per-day figures inside the window, so they stay exact even when the
  // item list is cut at 5,000; every category, shipments included, is dated by the day Refunzo found the claim.
  const isRefunzo = summary?.source === 'refunzo';
  const refunzoPrompt = isRefunzo ? REIMBURSEMENT_PROMPTS[summary?.refunzo?.status] || null : null;
  const refunzoFigures = (block) => refunzoDaysTotal(block, countedStart, countedEnd);
  const positiveInWindow = (items) => filterByWindow(items, 'date').filter((item) => (item.expectedAmount || 0) > 0);

  // Export to CSV - includes summary totals and all table data
  const exportToCSV = () => {
    const csvRows = [];

    // Calculate totals for summary boxes. Refunzo mode: the totals and items on screen (the window).
    const csv = isRefunzo ? {
      shipment: shipmentTotal, lost: lostInventoryTotal, damaged: damagedInventoryTotal, disposed: disposedInventoryTotal,
      refunds: 0, missing: missingInventoryTotal, underpaid: underpaidTotal,
    } : {
      shipment: summary?.feeProtector?.backendShipmentItems?.totalExpectedAmount || 0,
      lost: summary?.backendLostInventory?.totalExpectedAmount || 0,
      damaged: summary?.backendDamagedInventory?.totalExpectedAmount || 0,
      disposed: summary?.backendDisposedInventory?.totalExpectedAmount || 0,
      refunds: summary?.refundsNotReturned?.totalExpectedAmount || 0,
      missing: 0, underpaid: 0,
    };
    const totalReimbursement = Object.values(csv).reduce((sum, v) => sum + v, 0);

    // Add Summary Section
    csvRows.push('REIMBURSEMENT SUMMARY');
    csvRows.push('');
    csvRows.push('Category,Total Amount');
    csvRows.push(`Total Reimbursement,${totalReimbursement.toFixed(2)}`);
    csvRows.push(`Shipment Discrepancy,${csv.shipment.toFixed(2)}`);
    csvRows.push(`Lost Inventory,${csv.lost.toFixed(2)}`);
    csvRows.push(`Damaged Inventory,${csv.damaged.toFixed(2)}`);
    csvRows.push(`Disposed Inventory,${csv.disposed.toFixed(2)}`);
    if (isRefunzo) {
      csvRows.push(`Missing Inventory,${csv.missing.toFixed(2)}`);
      csvRows.push(`Underpaid Reimbursements,${csv.underpaid.toFixed(2)}`);
    } else {
      csvRows.push(`Refunds Not Returned,${csv.refunds.toFixed(2)}`);
    }
    csvRows.push('');
    csvRows.push('');

    // Shipment Discrepancy Data
    const shipmentData = isRefunzo ? shipmentItems : (summary?.feeProtector?.backendShipmentItems?.data || []);
    if (shipmentData.length > 0) {
      csvRows.push('SHIPMENT DISCREPANCY DETAILS');
      csvRows.push('Date,Shipment ID,Shipment Name,ASIN,SKU,Shipped,Units Received,Already Reimbursed,Discrepancy,Expected Amount');
      shipmentData.forEach(item => {
        csvRows.push([
          formatDate(item.date),
          `"${(item.shipmentId || '').replace(/"/g, '""')}"`,
          `"${(item.shipmentName || '').replace(/"/g, '""')}"`,
          item.asin || '',
          `"${(item.sku || '').replace(/"/g, '""')}"`,
          item.quantityShipped || 0,
          item.quantityReceived || 0,
          item.unitsReimbursed || 0,
          item.discrepancyUnits || 0,
          (item.expectedAmount || 0).toFixed(2)
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }

    // Lost Inventory Data
    const lostData = isRefunzo ? filteredLostInventoryData : (summary?.backendLostInventory?.data || []);
    if (lostData.length > 0) {
      csvRows.push('LOST INVENTORY DETAILS');
      csvRows.push('Month,ASIN,SKU,FNSKU,Lost Units,Found Units,Reimbursed Units,Discrepancy Units,Expected Amount,Underpaid Amount,Status');
      lostData.forEach(item => {
        csvRows.push([
          formatMonthName(item.date),
          item.asin || '',
          `"${(item.sku || '').replace(/"/g, '""')}"`,
          item.fnsku || '',
          item.lostUnits || 0,
          item.foundUnits || 0,
          item.reimbursedUnits || 0,
          item.discrepancyUnits || 0,
          (item.expectedAmount || 0).toFixed(2),
          (item.underpaidExpectedAmount || 0).toFixed(2),
          item.isUnderpaid ? 'Underpaid' : 'Normal'
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }

    // Damaged Inventory Data
    const damagedData = isRefunzo ? filteredDamagedInventoryData : (summary?.backendDamagedInventory?.data || []);
    if (damagedData.length > 0) {
      csvRows.push('DAMAGED INVENTORY DETAILS');
      csvRows.push('Date,ASIN,SKU,FNSKU,Damaged Units,Sales Price,Fees,Reimbursement Per Unit,Expected Amount');
      damagedData.forEach(item => {
        csvRows.push([
          formatDate(item.date),
          item.asin || '',
          `"${(item.sku || '').replace(/"/g, '""')}"`,
          item.fnsku || '',
          item.damagedUnits || 0,
          (item.salesPrice || 0).toFixed(2),
          (item.fees || 0).toFixed(2),
          (item.reimbursementPerUnit || 0).toFixed(2),
          (item.expectedAmount || 0).toFixed(2)
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }

    // Disposed Inventory Data
    const disposedData = isRefunzo ? filteredDisposedInventoryData : (summary?.backendDisposedInventory?.data || []);
    if (disposedData.length > 0) {
      csvRows.push('DISPOSED INVENTORY DETAILS');
      csvRows.push('Date,ASIN,SKU,FNSKU,Disposed Units,Sales Price,Fees,Reimbursement Per Unit,Expected Amount');
      disposedData.forEach(item => {
        csvRows.push([
          formatDate(item.date),
          item.asin || '',
          `"${(item.sku || '').replace(/"/g, '""')}"`,
          item.fnsku || '',
          item.disposedUnits || 0,
          (item.salesPrice || 0).toFixed(2),
          (item.fees || 0).toFixed(2),
          (item.reimbursementPerUnit || 0).toFixed(2),
          (item.expectedAmount || 0).toFixed(2)
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }

    // Refunzo mode: missing inventory and underpaid reimbursements
    if (isRefunzo && filteredMissingData.length > 0) {
      csvRows.push('MISSING INVENTORY DETAILS');
      csvRows.push('Date,ASIN,SKU,FNSKU,Missing Units,Sales Price,Fees,Reimbursement Per Unit,Expected Amount');
      filteredMissingData.forEach(item => {
        csvRows.push([
          formatDate(item.date),
          item.asin || '',
          `"${(item.sku || '').replace(/"/g, '""')}"`,
          item.fnsku || '',
          item.missingUnits || 0,
          (item.salesPrice || 0).toFixed(2),
          (item.fees || 0).toFixed(2),
          (item.reimbursementPerUnit || 0).toFixed(2),
          (item.expectedAmount || 0).toFixed(2)
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }
    if (isRefunzo && filteredUnderpaidData.length > 0) {
      csvRows.push('UNDERPAID REIMBURSEMENT DETAILS');
      csvRows.push('Date,Reimbursement ID,ASIN,SKU,FNSKU,Reimbursed Units,Paid Per Unit,Should Be Per Unit,Expected Amount');
      filteredUnderpaidData.forEach(item => {
        csvRows.push([
          formatDate(item.date),
          `"${(item.reimbursementId || '').replace(/"/g, '""')}"`,
          item.asin || '',
          `"${(item.sku || '').replace(/"/g, '""')}"`,
          item.fnsku || '',
          item.reimbursedUnits || 0,
          (item.amountPerUnitReimbursed || 0).toFixed(2),
          (item.amountPerUnitActual || 0).toFixed(2),
          (item.expectedAmount || 0).toFixed(2)
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }

    // Refunds where the item never came back
    const refundData = isRefunzo ? [] : (summary?.refundsNotReturned?.data || []);
    if (refundData.length > 0) {
      csvRows.push('REFUNDS NOT RETURNED DETAILS');
      csvRows.push('ASIN,Product,Refunds,Orders,First Refund,Claim Deadline,Expected Amount');
      refundData.forEach(item => {
        csvRows.push([
          item.asin || '',
          `"${(item.productName || '').replace(/"/g, '""')}"`,
          item.refundCount || 0,
          `"${(item.orders || []).join(' ')}"`,
          `"${formatDate(item.firstRefund)}"`,
          `"${formatDate(item.claimDeadline)}"`,
          (item.expectedAmount || 0).toFixed(2)
        ].join(','));
      });
      csvRows.push('');
      csvRows.push('');
    }

    // Check if there's any data to export
    if (csvRows.length <= 10) { // Only summary headers and empty rows
      alert('No data available to export');
      return;
    }

    // Create CSV content
    const csvContent = csvRows.join('\n');

    // Create blob and download
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    
    link.setAttribute('href', url);
    link.setAttribute('download', `reimbursement-dashboard-${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Filter and sort reimbursements
  const filteredReimbursements = useMemo(() => {
    let filtered = [...reimbursements];

    // Filter by status
    if (filterStatus !== 'all') {
      filtered = filtered.filter(r => r.status === filterStatus.toUpperCase());
    }

    // Filter by type
    if (filterType !== 'all') {
      filtered = filtered.filter(r => r.reimbursementType === filterType.toUpperCase());
    }

    // Search
    if (searchTerm) {
      filtered = filtered.filter(r => 
        r.asin?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.sku?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        r.reimbursementId?.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }

    // Sort
    filtered.sort((a, b) => {
      switch (sortBy) {
        case 'date':
          return new Date(b.reimbursementDate || b.discoveryDate) - new Date(a.reimbursementDate || a.discoveryDate);
        case 'amount':
          return (b.amount || 0) - (a.amount || 0);
        case 'status':
          return (a.status || '').localeCompare(b.status || '');
        default:
          return 0;
      }
    });

    return filtered;
  }, [reimbursements, filterStatus, filterType, searchTerm, sortBy]);

  // Paginate
  const paginatedReimbursements = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredReimbursements.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredReimbursements, currentPage]);

  const totalPages = Math.ceil(filteredReimbursements.length / itemsPerPage);

  // Filter inventory data to the window on screen for display in tables
  // Also exclude negative expected amounts (as per Refunds system)
  // Note: Shipment data is NOT filtered (as requested)
  const filteredLostInventoryData = useMemo(() => {
    const rawData = summary?.backendLostInventory?.data || [];
    const dateFiltered = filterByWindow(rawData, 'date');
    // Exclude negative or zero expected amounts (matching Refunds system behavior)
    return dateFiltered.filter(item => (item.expectedAmount || 0) > 0);
  }, [summary?.backendLostInventory?.data, inWindow]);

  const filteredDamagedInventoryData = useMemo(() => {
    const rawData = summary?.backendDamagedInventory?.data || [];
    const dateFiltered = filterByWindow(rawData, 'date');
    // Exclude negative or zero expected amounts (matching Refunds system behavior)
    return dateFiltered.filter(item => (item.expectedAmount || 0) > 0);
  }, [summary?.backendDamagedInventory?.data, inWindow]);

  const filteredDisposedInventoryData = useMemo(() => {
    const rawData = summary?.backendDisposedInventory?.data || [];
    const dateFiltered = filterByWindow(rawData, 'date');
    // Exclude negative or zero expected amounts (matching Refunds system behavior)
    return dateFiltered.filter(item => (item.expectedAmount || 0) > 0);
  }, [summary?.backendDisposedInventory?.data, inWindow]);


  // Refunzo mode only: shipments in the window, missing inventory and underpaid reimbursements.
  const shipmentItems = useMemo(
    () => (isRefunzo ? positiveInWindow(summary?.feeProtector?.backendShipmentItems?.data) : (summary?.feeProtector?.backendShipmentItems?.data || [])),
    [isRefunzo, summary?.feeProtector?.backendShipmentItems?.data, inWindow],
  );
  const filteredMissingData = useMemo(
    () => (isRefunzo ? positiveInWindow(summary?.backendMissingInventory?.data) : []),
    [isRefunzo, summary?.backendMissingInventory?.data, inWindow],
  );
  const filteredUnderpaidData = useMemo(
    () => (isRefunzo ? positiveInWindow(summary?.backendUnderpaid?.data) : []),
    [isRefunzo, summary?.backendUnderpaid?.data, inWindow],
  );
  const fig = useMemo(() => (isRefunzo ? {
    shipment: refunzoFigures(summary?.feeProtector?.backendShipmentItems),
    lost: refunzoFigures(summary?.backendLostInventory),
    damaged: refunzoFigures(summary?.backendDamagedInventory),
    disposed: refunzoFigures(summary?.backendDisposedInventory),
    missing: refunzoFigures(summary?.backendMissingInventory),
    underpaid: refunzoFigures(summary?.backendUnderpaid),
  } : null), [isRefunzo, summary, countedStart, countedEnd]);
  // Items listed per kind when Refunzo cut the list (only the newest 5,000 come over; the totals stay exact).
  const listedNote = (shown, total) => (isRefunzo && total > shown ? ` Showing the newest ${shown.toLocaleString()} of ${total.toLocaleString()}.` : '');

  // Calculate totals for each reimbursement type
  // Shipment: Use backend all-time total (no filtering); Refunzo mode: the window
  const shipmentTotal = fig ? fig.shipment.amount : (summary?.feeProtector?.backendShipmentItems?.totalExpectedAmount || 0);
  
  // Lost, Damaged, Disposed: Calculate from filtered data (the window on screen)
  const lostInventoryTotal = useMemo(() => {
    if (fig) return fig.lost.amount;
    return filteredLostInventoryData.reduce((sum, item) => sum + (item.expectedAmount || 0), 0);
  }, [filteredLostInventoryData, fig]);

  const damagedInventoryTotal = useMemo(() => {
    if (fig) return fig.damaged.amount;
    return filteredDamagedInventoryData.reduce((sum, item) => sum + (item.expectedAmount || 0), 0);
  }, [filteredDamagedInventoryData, fig]);

  const disposedInventoryTotal = useMemo(() => {
    if (fig) return fig.disposed.amount;
    return filteredDisposedInventoryData.reduce((sum, item) => sum + (item.expectedAmount || 0), 0);
  }, [filteredDisposedInventoryData, fig]);

  const missingInventoryTotal = fig ? fig.missing.amount : 0;
  const underpaidTotal = fig ? fig.underpaid.amount : 0;
  
  // Refunds where the item never came back: the open cases the Dashboard shows (same amounts),
  // listed until each is filed or resolved, so not filtered by the date window. Not in Refunzo mode.
  const refundCases = isRefunzo ? [] : (summary?.refundsNotReturned?.data || []);
  const refundsTotal = isRefunzo ? 0 : (summary?.refundsNotReturned?.totalExpectedAmount || 0);
  const refundCount = isRefunzo ? 0 : (summary?.refundsNotReturned?.count ?? refundCases.length);

  // Calculate total reimbursement (sum of all types)
  const totalReimbursement = Math.round((shipmentTotal + lostInventoryTotal + damagedInventoryTotal + disposedInventoryTotal + refundsTotal
    + missingInventoryTotal + underpaidTotal) * 100) / 100;

  // Real case/unit counts for KPI captions (no fabricated numbers)
  const shipmentCount = fig ? fig.shipment.count : (summary?.feeProtector?.backendShipmentItems?.data?.length || 0);
  const lostCount = fig ? fig.lost.count : filteredLostInventoryData.length;
  const damagedCount = fig ? fig.damaged.count : filteredDamagedInventoryData.length;
  const disposedCount = fig ? fig.disposed.count : filteredDisposedInventoryData.length;
  const missingCount = fig ? fig.missing.count : 0;
  const underpaidCount = fig ? fig.underpaid.count : 0;
  const totalCases = shipmentCount + lostCount + damagedCount + disposedCount + refundCount + missingCount + underpaidCount;
  const lostUnitsTotal = useMemo(() => filteredLostInventoryData.reduce((sum, item) => sum + (item.lostUnits || 0), 0), [filteredLostInventoryData]);
  const damagedUnitsTotal = useMemo(() => filteredDamagedInventoryData.reduce((sum, item) => sum + (item.damagedUnits || 0), 0), [filteredDamagedInventoryData]);
  const disposedUnitsTotal = useMemo(() => filteredDisposedInventoryData.reduce((sum, item) => sum + (item.disposedUnits || 0), 0), [filteredDisposedInventoryData]);

  // Summary boxes data - One hero total + one per type
  const summaryBoxes = [
    {
      label: 'Total Reimbursement',
      value: formatCurrency(totalReimbursement),
      icon: DollarSign,
      hero: true,
      subtitle: `${totalCases} case${totalCases === 1 ? '' : 's'} · estimated until Amazon confirms`
    },
    {
      label: 'Shipment Discrepancy',
      value: formatCurrency(shipmentTotal),
      icon: Package,
      subtitle: `${shipmentCount} shipment${shipmentCount === 1 ? '' : 's'}`
    },
    {
      label: 'Lost Inventory',
      value: formatCurrency(lostInventoryTotal),
      icon: AlertCircle,
      subtitle: `${lostUnitsTotal} unit${lostUnitsTotal === 1 ? '' : 's'}`
    },
    {
      label: 'Damaged Inventory',
      value: formatCurrency(damagedInventoryTotal),
      icon: AlertCircle,
      subtitle: `${damagedUnitsTotal} unit${damagedUnitsTotal === 1 ? '' : 's'}`
    },
    {
      label: 'Disposed Inventory',
      value: formatCurrency(disposedInventoryTotal),
      icon: Package,
      subtitle: `${disposedUnitsTotal} unit${disposedUnitsTotal === 1 ? '' : 's'}`
    },
    ...(isRefunzo ? [
      {
        label: 'Missing Inventory',
        value: formatCurrency(missingInventoryTotal),
        icon: AlertCircle,
        subtitle: `${missingCount} case${missingCount === 1 ? '' : 's'}`
      },
      {
        label: 'Underpaid Reimbursements',
        value: formatCurrency(underpaidTotal),
        icon: DollarSign,
        subtitle: `${underpaidCount} reimbursement${underpaidCount === 1 ? '' : 's'}`
      },
    ] : [{
      label: 'Refunds Not Returned',
      value: formatCurrency(refundsTotal),
      icon: AlertCircle,
      subtitle: `${refundCount} product${refundCount === 1 ? '' : 's'}`
    }])
  ];


  // Status badge component
  const StatusBadge = ({ status }) => {
    const configs = {
      APPROVED: { bg: 'bg-emerald-100', text: 'text-emerald-800', label: 'Approved' },
      PENDING: { bg: 'bg-orange-100', text: 'text-orange-800', label: 'Pending' },
      POTENTIAL: { bg: 'bg-blue-100', text: 'text-blue-800', label: 'Potential' },
      DENIED: { bg: 'bg-red-100', text: 'text-red-800', label: 'Denied' },
      EXPIRED: { bg: 'bg-gray-100', text: 'text-gray-800', label: 'Expired' }
    };

    const config = configs[status] || configs.POTENTIAL;

    return (
      <span className={`px-2 py-1 rounded-full text-xs font-medium ${config.bg} ${config.text}`}>
        {config.label}
      </span>
    );
  };

  // Error state
  if (error) {
    return (
        <div className="min-h-screen flex items-center justify-center" style={{ background: '#0E1116' }}>
          <div className="text-center">
          <AlertCircle className="w-6 h-6 mx-auto mb-2" style={{ color: '#F2686C' }} />
          <p className="font-semibold mb-2 text-sm" style={{ color: '#F8FAFC' }}>Error loading reimbursement data</p>
          <p className="text-xs" style={{ color: '#9AA4B2' }}>{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen" style={{ background: COLORS.bgBase, padding: '9px', fontFamily: 'Inter, Helvetica, sans-serif' }}>
      <div className="w-full">
        <div>
          {/* Header */}
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            style={{ marginBottom: '9px' }}
          >
            <div style={{ padding: '9px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '7.2px' }}>
              <div className="flex items-center gap-2.5">
                <DollarSign className="w-5 h-5" style={{ color: COLORS.good }} />
                <div>
                  <h1 style={{ margin: '0 0 3.6px', fontSize: '1.5rem', lineHeight: '28.8px', fontWeight: 600, letterSpacing: '-0.02em', color: COLORS.textPrimary }}>
                    Reimbursement
                  </h1>
                  <p style={{ margin: 0, fontSize: '0.875rem', color: COLORS.textSecondary }}>{isRefunzo
                    ? <>Money Amazon may owe you for what happened in {windowLabel}. Lost inventory and shipments without a date are running balances, so they always count. You still have to file each claim.</>
                    : <>Money Amazon may owe you. Lost, damaged and disposed items: {windowLabel}. Short shipments and refund cases: every open case. You still have to file each claim.</>}</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <MarketplaceSwitcher />
                <button
                  onClick={() => setShowFilters(!showFilters)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all text-xs font-medium"
                  style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                  onMouseEnter={(e) => e.target.style.borderColor = COLORS.accent}
                  onMouseLeave={(e) => e.target.style.borderColor = COLORS.border}
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span>Filters</span>
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showFilters ? 'rotate-180' : ''}`} />
                </button>

                <button
                  onClick={exportToCSV}
                  className="bb-btn-gray flex items-center gap-1.5 px-3 py-1.5 text-xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* Filters Panel */}
            <AnimatePresence>
              {showFilters && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mt-2 p-3 rounded-lg"
                  style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}` }}
                >
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium mb-1.5" style={{ color: COLORS.textSecondary }}>Status</label>
                      <select
                        value={filterStatus}
                        onChange={(e) => setFilterStatus(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg text-xs"
                        style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        onFocus={(e) => e.target.style.borderColor = COLORS.accent}
                        onBlur={(e) => e.target.style.borderColor = COLORS.border}
                      >
                        <option value="all" style={{ background: COLORS.surfaceElevated }}>All Statuses</option>
                        <option value="approved" style={{ background: COLORS.surfaceElevated }}>Approved</option>
                        <option value="pending" style={{ background: COLORS.surfaceElevated }}>Pending</option>
                        <option value="potential" style={{ background: COLORS.surfaceElevated }}>Potential</option>
                        <option value="denied" style={{ background: COLORS.surfaceElevated }}>Denied</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium mb-1.5" style={{ color: COLORS.textSecondary }}>Type</label>
                      <select
                        value={filterType}
                        onChange={(e) => setFilterType(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg text-xs"
                        style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        onFocus={(e) => e.target.style.borderColor = COLORS.accent}
                        onBlur={(e) => e.target.style.borderColor = COLORS.border}
                      >
                        <option value="all" style={{ background: COLORS.surfaceElevated }}>All Types</option>
                        <option value="lost" style={{ background: COLORS.surfaceElevated }}>Lost</option>
                        <option value="damaged" style={{ background: COLORS.surfaceElevated }}>Damaged</option>
                        <option value="customer_return" style={{ background: COLORS.surfaceElevated }}>Customer Return</option>
                        <option value="inbound_shipment" style={{ background: COLORS.surfaceElevated }}>Inbound Shipment</option>
                        <option value="fee_correction" style={{ background: COLORS.surfaceElevated }}>Fee Correction</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium mb-1.5" style={{ color: COLORS.textSecondary }}>Sort By</label>
                      <select
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-lg text-xs"
                        style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        onFocus={(e) => e.target.style.borderColor = COLORS.accent}
                        onBlur={(e) => e.target.style.borderColor = COLORS.border}
                      >
                        <option value="date" style={{ background: COLORS.surfaceElevated }}>Date (Newest)</option>
                        <option value="amount" style={{ background: COLORS.surfaceElevated }}>Amount (Highest)</option>
                        <option value="status" style={{ background: COLORS.surfaceElevated }}>Status</option>
                      </select>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>

          {/* Only data area is skeleton when loading; header above is always real */}
          {loading ? (
            <PageSkeleton statCards={4} sections={2} />
          ) : (
          <>
          {/* Refunzo mode, nothing to show yet: say why, and where to connect or reconnect Amazon. */}
          {refunzoPrompt && (
            <div className="flex items-center gap-4 flex-wrap" style={{ border: `1px solid ${COLORS.border}`, borderRadius: '10px', background: COLORS.surface, padding: '12.6px 16.2px', marginBottom: '9px' }}>
              <AlertCircle className="w-4 h-4 flex-shrink-0" style={{ color: '#FDB022' }} />
              <p className="text-[0.8125rem]" style={{ color: COLORS.textPrimary, margin: 0, flex: 1 }}>{refunzoPrompt.long}</p>
              {refunzoPrompt.action && (
                <button
                  type="button"
                  onClick={() => navigate(AMAZON_CONNECTION_PATH)}
                  className="flex-shrink-0 rounded-lg text-[0.8125rem] font-semibold"
                  style={{ padding: '7.2px 12.6px', background: COLORS.accent, color: '#fff' }}
                >
                  {refunzoPrompt.action}
                </button>
              )}
            </div>
          )}

          {/* Summary Boxes — hero "Total Reimbursement" card (wider, green-tinted) + 5 standard cards */}
          <div className="grid" style={{ gridTemplateColumns: `1.35fr repeat(${summaryBoxes.length - 1}, minmax(0, 1fr))`, gap: '10.8px', marginBottom: '9px' }}>
            {summaryBoxes.map((box, index) => {
              const Icon = box.icon;

              return (
                <motion.div
                  key={box.label}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: index * 0.1 }}
                  className="rounded-xl transition-all w-full flex flex-col"
                  style={box.hero ? {
                    background: `linear-gradient(140deg, rgba(18, 183, 106,.10), transparent 65%), ${COLORS.surface}`,
                    border: '1px dashed rgba(18, 183, 106,.45)',
                    padding: '10.8px 14.4px',
                  } : {
                    background: COLORS.surface, border: '1px dashed #3A4352', padding: '9px 12.6px',
                  }}
                  onMouseEnter={(e) => { if (!box.hero) e.currentTarget.style.borderColor = COLORS.accent; }}
                  onMouseLeave={(e) => { if (!box.hero) e.currentTarget.style.borderColor = '#3A4352'; }}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <Icon className="w-4 h-4 flex-shrink-0" style={{ color: COLORS.textMuted }} />
                    <div className="text-[0.6875rem] font-semibold uppercase tracking-wide" style={{ color: COLORS.textSecondary }}>
                      {box.label}
                    </div>
                  </div>
                  <div className={`font-bold transition-colors duration-200 truncate ${box.hero ? 'text-[1.75rem]' : 'text-[1.1875rem]'}`} style={{ color: box.hero ? COLORS.good : COLORS.textPrimary }}>
                    {box.value}
                  </div>
                  {box.subtitle && (
                    <div className="text-xs mt-1" style={{ color: COLORS.textSecondary }}>{box.subtitle}</div>
                  )}
                </motion.div>
              );
            })}
          </div>

          {/* Action banner — real total, only shown when there's something to file */}
          {totalReimbursement > 0 && (
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} style={{ marginBottom: '9px' }}>
              <div className="relative overflow-hidden flex items-center gap-5 flex-wrap" style={{ border: '1px solid rgba(18, 183, 106,.25)', borderRadius: '10px', background: COLORS.surface, padding: '14.4px 18px 14.4px 19.8px' }}>
                <div className="absolute left-0 top-0 bottom-0" style={{ width: '2.7px', background: COLORS.good }} />
                <div style={{ flex: 1 }} className="min-w-0">
                  <div className="text-[0.9375rem] font-semibold" style={{ color: COLORS.textPrimary, marginBottom: '3.6px' }}>
                    You may be owed {formatCurrency(totalReimbursement)} — here&rsquo;s how to file
                  </div>
                  <p className="text-[0.8125rem]" style={{ color: COLORS.textSecondary, margin: 0, maxWidth: '86ch' }}>
                    Each one needs its own case in Seller Central with the shipment or order ID. Amazon only accepts claims for a limited time (a refund claim, 60 to 120 days after the refund), so file the oldest first.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => tabsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="flex-shrink-0 rounded-lg text-[0.8125rem] font-semibold transition-colors"
                  style={{ padding: '9px 14.4px', background: COLORS.accent, color: '#fff' }}
                >
                  View cases
                </button>
              </div>
            </motion.div>
          )}

          {/* Reimbursement Types Tabs — sits directly on the page, no card wrapper (matches mock) */}
            <motion.div
              ref={tabsSectionRef}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              style={{ marginBottom: '9px' }}
            >
              <TabPills
                ariaLabel="Reimbursement types"
                value={activeTab}
                onChange={setActiveTab}
                tabs={[
                  { key: 'shipment', label: 'Shipment Discrepancy', count: isRefunzo ? shipmentCount : (summary?.feeProtector?.backendShipmentItems?.data?.length || 0) },
                  { key: 'lost', label: 'Lost Inventory', count: isRefunzo ? lostCount : filteredLostInventoryData.length },
                  { key: 'damaged', label: 'Damaged Inventory', count: isRefunzo ? damagedCount : filteredDamagedInventoryData.length },
                  { key: 'disposed', label: 'Disposed Inventory', count: isRefunzo ? disposedCount : filteredDisposedInventoryData.length },
                  ...(isRefunzo ? [
                    { key: 'missing', label: 'Missing Inventory', count: missingCount },
                    { key: 'underpaid', label: 'Underpaid Reimbursements', count: underpaidCount },
                  ] : [{ key: 'refunds', label: 'Refunds Not Returned', count: refundCount }]),
                ]}
              />
            </motion.div>

            {/* Reimbursement table box */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="rounded-lg overflow-hidden"
              style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}` }}
            >
              <div>
              {/* Shipment Discrepancy Tab */}
              {activeTab === 'shipment' && (
                      <div>
                  {shipmentItems.length > 0 ? (
                    <>
                      <div className="flex items-baseline justify-between gap-4" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {isRefunzo
                            ? `${shipmentCount} shipment discrepancies — ${windowLabel}. All amounts are estimates until Amazon confirms.${listedNote(shipmentItems.length, shipmentCount)}`
                            : `${summary.feeProtector.backendShipmentItems.count || summary.feeProtector.backendShipmentItems.data.length} shipment discrepancies — all-time. All amounts are estimates until Amazon confirms.`}
                        </span>
                        <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(shipmentTotal)}</span>
                    </div>
                    <div className="w-full overflow-x-auto">
                      <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                        <colgroup>
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '15%' }} />
                          <col style={{ width: '15%' }} />
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '8%' }} />
                          <col style={{ width: '8%' }} />
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '12%' }} />
                        </colgroup>
                        <thead>
                          <tr>
                            <th className="text-left">Date</th>
                            <th className="text-left">Shipment ID</th>
                            <th className="text-left">Shipment Name</th>
                            <th className="text-left">ASIN</th>
                            <th className="text-left">SKU</th>
                            <th className="text-left">Shipped</th>
                            <th className="text-left">Units received</th>
                            <th className="text-left">Discrepancy</th>
                            <th className="text-left">Expected Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {shipmentItems.map((item, index) => (
                            <tr key={index} className="transition-colors">
                              <td className="text-sm font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatDate(item.date)}</td>
                              <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textPrimary }}>{item.shipmentId || 'N/A'}</td>
                              <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textPrimary }}>{item.shipmentName || 'N/A'}</td>
                              <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                              <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.sku || 'N/A'}</td>
                              <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{item.quantityShipped || 0}</td>
                              <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>
                                {item.quantityReceived || 0}
                                {item.unitsOnOtherSku > 0 && (
                                  <div className="text-[0.6875rem] font-normal" style={{ color: COLORS.textMuted }}>
                                    incl. {item.unitsOnOtherSku} received on another SKU of this product
                                  </div>
                                )}
                              </td>
                              <td className="text-[0.8125rem] font-semibold align-top" style={{ color: '#F2686C' }}>
                                {item.discrepancyUnits || 0}
                                {item.unitsReimbursed > 0 && (
                                  <div className="text-[0.6875rem] font-normal" style={{ color: COLORS.textMuted }}>
                                    {item.unitsReimbursed} more short, already reimbursed (not counted)
                                  </div>
                                )}
                              </td>
                              <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>{formatCurrency(item.expectedAmount || 0)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No shipment discrepancy data found
                    </div>
                  )}
                  </div>
                )}

              {/* Lost Inventory Tab */}
              {activeTab === 'lost' && (
                  <div>
                  {filteredLostInventoryData.length > 0 ? (
                    <>
                    <div className="flex items-center justify-between gap-4 flex-wrap" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {filteredLostInventoryData.length} items — {windowLabel}, ordered by value. All amounts are estimates until Amazon confirms.{listedNote(filteredLostInventoryData.length, lostCount)}
                          {filteredLostInventoryData.filter(item => item.isUnderpaid).length > 0 && (
                            <span className="ml-2 font-medium" style={{ color: COLORS.watch }}>
                              · {filteredLostInventoryData.filter(item => item.isUnderpaid).length} underpaid
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-3">
                          <button
                            onClick={() => setShowUnderpaidOnly(!showUnderpaidOnly)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded-md border transition-all"
                            style={showUnderpaidOnly ? { background: 'rgba(247, 144, 9,0.16)', borderColor: 'rgba(247, 144, 9,0.35)', color: COLORS.watch } : { background: COLORS.bgBase, borderColor: COLORS.border, color: COLORS.textPrimary }}
                            onMouseEnter={(e) => !showUnderpaidOnly && (e.target.style.borderColor = COLORS.accent)}
                            onMouseLeave={(e) => !showUnderpaidOnly && (e.target.style.borderColor = COLORS.border)}
                          >
                            {showUnderpaidOnly ? 'Show All' : 'Show Underpaid Only'}
                          </button>
                          <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(lostInventoryTotal)}</span>
                        </div>
                    </div>
                    <div className="w-full overflow-x-auto">
                      <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                        <colgroup>
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '8%' }} />
                          <col style={{ width: '8%' }} />
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '13%' }} />
                          <col style={{ width: '15%' }} />
                        </colgroup>
                        <thead>
                          <tr>
                            <th className="text-left">Month</th>
                            <th className="text-left">ASIN</th>
                            <th className="text-left">SKU</th>
                            <th className="text-left">Lost</th>
                            <th className="text-left">Found</th>
                            <th className="text-left">Reimbursed</th>
                            <th className="text-left">Discrepancy</th>
                            <th className="text-left">Expected Amount</th>
                            <th className="text-left">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                            {filteredLostInventoryData
                              .filter(item => !showUnderpaidOnly || item.isUnderpaid)
                              .map((item, index) => (
                              <tr key={index} className={`transition-colors ${item.isUnderpaid ? '[&>td]:!bg-[rgba(245,165,36,0.08)]' : ''}`}>
                                <td className="text-sm font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatMonthName(item.date)}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.sku || 'N/A'}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{item.lostUnits || 0}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{item.foundUnits || 0}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{item.reimbursedUnits || 0}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: '#F2686C' }}>{item.discrepancyUnits || 0}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>
                                  {item.isUnderpaid && item.underpaidExpectedAmount ? (
                                    <div>
                                      <div>{formatCurrency(item.expectedAmount || 0)}</div>
                                      <div className="text-xs font-medium" style={{ color: COLORS.watch }}>Underpaid: {formatCurrency(item.underpaidExpectedAmount)}</div>
                                    </div>
                                  ) : (
                                    formatCurrency(item.expectedAmount || 0)
                                  )}
                                </td>
                                <td className="align-top">
                                  {item.isUnderpaid ? (
                                    <span className="px-1.5 py-0.5 rounded text-[0.6875rem] font-medium" style={{ background: 'rgba(247, 144, 9,0.16)', color: COLORS.watch }}>
                                      Underpaid
                                    </span>
                                  ) : (
                                    <span className="px-1.5 py-0.5 rounded text-[0.6875rem] font-medium" style={{ background: 'rgba(154, 164, 178,0.14)', color: COLORS.textSecondary }}>
                                      Normal
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No lost inventory data found
                    </div>
                  )}
                </div>
              )}

              {/* Damaged Inventory Tab */}
              {activeTab === 'damaged' && (
                  <div>
                  {filteredDamagedInventoryData.length > 0 ? (
                    <>
                      <div className="flex items-baseline justify-between gap-4" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {filteredDamagedInventoryData.length} items — {windowLabel}, ordered by value. All amounts are estimates until Amazon confirms.{listedNote(filteredDamagedInventoryData.length, damagedCount)}
                        </span>
                        <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(damagedInventoryTotal)}</span>
                    </div>
                    <div className="w-full overflow-x-auto">
                      <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                        <colgroup>
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '12%' }} />
                          <col style={{ width: '10%' }} />
                          <col style={{ width: '11%' }} />
                          <col style={{ width: '11%' }} />
                          <col style={{ width: '11%' }} />
                          <col style={{ width: '11%' }} />
                        </colgroup>
                        <thead>
                          <tr>
                            <th className="text-left">Date</th>
                            <th className="text-left">ASIN</th>
                            <th className="text-left">SKU</th>
                            <th className="text-left">FNSKU</th>
                            <th className="text-left">Damaged Units</th>
                            <th className="text-left">Sales Price</th>
                            <th className="text-left">Fees</th>
                            <th className="text-left">Reimbursement/Unit</th>
                            <th className="text-left">Expected Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                            {filteredDamagedInventoryData.map((item, index) => (
                              <tr key={index} className="transition-colors">
                                <td className="text-sm font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatDate(item.date)}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.sku || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.fnsku || 'N/A'}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: '#F2686C' }}>{item.damagedUnits || 0}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.salesPrice || 0)}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.fees || 0)}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.reimbursementPerUnit || 0)}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>{formatCurrency(item.expectedAmount || 0)}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No damaged inventory data found
                    </div>
                  )}
                </div>
              )}

              {/* Disposed Inventory Tab */}
              {activeTab === 'disposed' && (
                <div>
                  {filteredDisposedInventoryData.length > 0 ? (
                    <>
                      <div className="flex items-baseline justify-between gap-4" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {filteredDisposedInventoryData.length} items — {windowLabel}, ordered by value. All amounts are estimates until Amazon confirms.{listedNote(filteredDisposedInventoryData.length, disposedCount)}
                        </span>
                        <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(disposedInventoryTotal)}</span>
            </div>
            <div className="w-full overflow-x-auto">
              <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                <colgroup>
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '12%' }} />
                  <col style={{ width: '10%' }} />
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '11%' }} />
                  <col style={{ width: '11%' }} />
                </colgroup>
                <thead>
                  <tr>
                              <th className="text-left">Date</th>
                              <th className="text-left">ASIN</th>
                              <th className="text-left">SKU</th>
                              <th className="text-left">FNSKU</th>
                              <th className="text-left">Disposed Units</th>
                              <th className="text-left">Sales Price</th>
                              <th className="text-left">Fees</th>
                              <th className="text-left">Reimbursement/Unit</th>
                              <th className="text-left">Expected Amount</th>
                  </tr>
                </thead>
                <tbody>
                            {filteredDisposedInventoryData.map((item, index) => (
                      <tr key={index} className="transition-colors">
                                <td className="text-sm font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatDate(item.date)}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.sku || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.fnsku || 'N/A'}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: '#F2686C' }}>{item.disposedUnits || 0}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.salesPrice || 0)}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.fees || 0)}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.reimbursementPerUnit || 0)}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>{formatCurrency(item.expectedAmount || 0)}</td>
                      </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No disposed inventory data found
                    </div>
                  )}
                </div>
              )}

              {/* Missing Inventory Tab (Refunzo mode) */}
              {activeTab === 'missing' && (
                <div>
                  {filteredMissingData.length > 0 ? (
                    <>
                      <div className="flex items-baseline justify-between gap-4" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {filteredMissingData.length} items — {windowLabel}, ordered by value. All amounts are estimates until Amazon confirms.{listedNote(filteredMissingData.length, missingCount)}
                        </span>
                        <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(missingInventoryTotal)}</span>
                      </div>
                      <div className="w-full overflow-x-auto">
                        <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                          <colgroup>
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '11%' }} />
                            <col style={{ width: '11%' }} />
                            <col style={{ width: '11%' }} />
                            <col style={{ width: '11%' }} />
                          </colgroup>
                          <thead>
                            <tr>
                              <th className="text-left">Date</th>
                              <th className="text-left">ASIN</th>
                              <th className="text-left">SKU</th>
                              <th className="text-left">FNSKU</th>
                              <th className="text-left">Missing Units</th>
                              <th className="text-left">Sales Price</th>
                              <th className="text-left">Fees</th>
                              <th className="text-left">Reimbursement/Unit</th>
                              <th className="text-left">Expected Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredMissingData.map((item, index) => (
                              <tr key={item.id || index} className="transition-colors">
                                <td className="text-sm font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatDate(item.date)}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.sku || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.fnsku || 'N/A'}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: '#F2686C' }}>{item.missingUnits || 0}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.salesPrice || 0)}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.fees || 0)}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.reimbursementPerUnit || 0)}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>{formatCurrency(item.expectedAmount || 0)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No missing inventory found
                    </div>
                  )}
                </div>
              )}

              {/* Underpaid Reimbursements Tab (Refunzo mode) */}
              {activeTab === 'underpaid' && (
                <div>
                  {filteredUnderpaidData.length > 0 ? (
                    <>
                      <div className="flex items-baseline justify-between gap-4" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {filteredUnderpaidData.length} items — {windowLabel}, ordered by value. All amounts are estimates until Amazon confirms.{listedNote(filteredUnderpaidData.length, underpaidCount)}
                        </span>
                        <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(underpaidTotal)}</span>
                      </div>
                      <div className="w-full overflow-x-auto">
                        <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                          <colgroup>
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '16%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '14%' }} />
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '14%' }} />
                          </colgroup>
                          <thead>
                            <tr>
                              <th className="text-left">Date</th>
                              <th className="text-left">Reimbursement ID</th>
                              <th className="text-left">ASIN</th>
                              <th className="text-left">SKU</th>
                              <th className="text-left">Units</th>
                              <th className="text-left">Paid / Unit</th>
                              <th className="text-left">Should Be / Unit</th>
                              <th className="text-left">Expected Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredUnderpaidData.map((item, index) => (
                              <tr key={item.id || index} className="transition-colors">
                                <td className="text-sm font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatDate(item.date)}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textPrimary }}>{item.reimbursementId || 'N/A'}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textSecondary }}>{item.sku || 'N/A'}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{item.reimbursedUnits || 0}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{formatCurrency(item.amountPerUnitReimbursed || 0)}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.textPrimary }}>{formatCurrency(item.amountPerUnitActual || 0)}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>{formatCurrency(item.expectedAmount || 0)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No underpaid reimbursements found
                    </div>
                  )}
                </div>
              )}

              {/* Refunds Not Returned Tab */}
              {activeTab === 'refunds' && (
                <div>
                  {refundCases.length > 0 ? (
                    <>
                      <div className="flex items-baseline justify-between gap-4" style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}` }}>
                        <span className="text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                          {refundCount} product{refundCount === 1 ? '' : 's'} where a customer was refunded more than 60 days ago, the item never came back, and Amazon has not reimbursed you. File a claim per order in Seller Central before its deadline.
                        </span>
                        <span className="text-[0.9375rem] font-bold flex-shrink-0" style={{ color: COLORS.good, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(refundsTotal)}</span>
                      </div>
                      <div className="w-full overflow-x-auto">
                        <table className="bb-table w-full table-fixed" style={{ tableLayout: 'fixed' }}>
                          <colgroup>
                            <col style={{ width: '12%' }} />
                            <col style={{ width: '26%' }} />
                            <col style={{ width: '8%' }} />
                            <col style={{ width: '22%' }} />
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '10%' }} />
                            <col style={{ width: '12%' }} />
                          </colgroup>
                          <thead>
                            <tr>
                              <th className="text-left">ASIN</th>
                              <th className="text-left">Product</th>
                              <th className="text-left">Refunds</th>
                              <th className="text-left">Orders</th>
                              <th className="text-left">First Refund</th>
                              <th className="text-left">Claim By</th>
                              <th className="text-left">Expected Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {refundCases.map((item) => (
                              <tr key={item.taskId || item.asin} className="transition-colors">
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{item.asin || 'N/A'}</td>
                                <td className="text-[0.8125rem] break-words align-top" style={{ color: COLORS.textPrimary }}>{item.productName || 'N/A'}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: '#F2686C' }}>{item.refundCount || 0}</td>
                                <td className="text-[0.8125rem] font-mono break-words align-top" style={{ color: COLORS.textSecondary }}>{(item.orders || []).join(', ') || 'N/A'}</td>
                                <td className="text-[0.8125rem] align-top" style={{ color: COLORS.textSecondary }}>{item.firstRefund ? formatDate(item.firstRefund) : 'N/A'}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.textPrimary }}>{item.claimDeadline ? formatDate(item.claimDeadline) : 'N/A'}</td>
                                <td className="text-[0.8125rem] font-semibold align-top" style={{ color: COLORS.good }}>{formatCurrency(item.expectedAmount || 0)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-10 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
                      No refunds waiting on a return
                    </div>
                  )}
                </div>
              )}

            </div>
          </motion.div>
          </>
          )}
        </div>
      </div>
    </div>
  );
};

export default ReimbursementDashboard;

