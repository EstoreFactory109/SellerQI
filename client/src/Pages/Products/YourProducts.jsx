import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Search,
  CheckCircle,
  XCircle,
  Info,
  Star,
  ChevronDown,
  Filter,
  Award,
  AlertTriangle,
  AlertCircle,
  Check,
  X,
  ImageOff,
  ChevronRight
} from 'lucide-react';
import { LazyLoadImage } from 'react-lazy-load-image-component';
import { 
  // V3 optimized endpoints
  fetchYourProductsSummaryV3,
  fetchYourProductsActiveV3,
  fetchYourProductsNonSellableV3,
  fetchYourProductsWithoutAPlusV3,
  fetchYourProductsNotTargetedInAdsV3,
  fetchOptimizationProductsV3
} from '../../redux/slices/PageDataSlice.js';
import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js';
import { SkeletonTableBody } from '../../Components/Skeleton/PageSkeletons.jsx';
import AmazonFbaInventoryCell from '../../Components/Products/AmazonFbaInventoryCell.jsx';
import { COLORS, KPICard, STATUS, ProductsToFixList } from '../../Components/Shared/index.js';
import { PRODUCTS_VS_LISTINGS_EXPLANATION } from '../../utils/productCounts.js';
import { formatPeriod } from '../../utils/formatPeriod.js';
import ProductCountsNote from '../../Components/Costs/ProductCountsNote.jsx';
import { useQMate } from '../../contexts/QMateContext.js';
import { useTopProducts } from '../../hooks/useTopProducts.js';
import axiosInstance from '../../config/axios.config.js';
import DownloadReport from '../../Components/DownloadReport/DownloadReport.jsx';
import useBackgroundExport from '../../hooks/useBackgroundExport.js';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'
import BulkStockUpdate from '../../Components/Products/BulkStockUpdate.jsx';
import NewListingButton from '../../Components/Listings/NewListingButton.jsx';
import ChangeHistoryPanel from '../../Components/Actions/ChangeHistoryPanel.jsx';
import PendingReportsPanel from '../../Components/Actions/PendingReportsPanel.jsx';

// Exactly 6 columns: 4 fixed (ASIN/SKU, Name, Issues or Recommendation, View) + 2 chosen from dropdown.
// Product tabs: pick 2 from this list to fill columns 5 and 6.
// NOTE: A+ Content and Targeted in Ads columns REMOVED for Active tab (V3 optimization)
// Sales is a permanent fixed column (not pickable) on every tab that has real sales data.
const PRODUCT_SELECTABLE_COLUMNS = [
  { id: 'price', label: 'Price' },
  { id: 'quantity', label: 'FBA Inventory' },
  { id: 'starRating', label: 'Ratings ⭐' },
  { id: 'video', label: 'Videos' },
  { id: 'b2b', label: 'B2B Pricing' },
  { id: 'reviews', label: 'Reviews' }
];

// Optimization tab: pick 2 from this list.
const OPTIMIZATION_SELECTABLE_COLUMNS = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'pageViews', label: 'Page Views' },
  { id: 'conversionRate', label: 'Conv %' },
  { id: 'ppcSpend', label: 'PPC Spend' },
  { id: 'acos', label: 'ACOS %' }
];

const COLUMN_STORAGE_KEY_PRODUCT = 'yourProducts_selectedProductColumns';
const COLUMN_STORAGE_KEY_OPTIMIZATION = 'yourProducts_selectedOptimizationColumns';

const DEFAULT_PRODUCT_SELECTED = ['price', 'quantity'];

// V3 endpoint per product tab — the export pulls every page from the same
// endpoint the table uses, so it contains all rows, not just the loaded ones.
const V3_TAB_ENDPOINTS = {
  active: '/api/pagewise/your-products-v3/active',
  nonSellable: '/api/pagewise/your-products-v3/non-sellable',
  withoutAPlus: '/api/pagewise/your-products-v3/without-aplus',
  notTargetedInAds: '/api/pagewise/your-products-v3/not-targeted-in-ads',
  optimization: '/api/pagewise/your-products-v3/optimization'
};

// Sorting shared by the tables and the export so both list rows in the same order.
function sortProductList(products, sortConfig) {
  const list = [...products];
  if (sortConfig.key) {
    list.sort((a, b) => {
      let aValue = a[sortConfig.key];
      let bValue = b[sortConfig.key];
      if (sortConfig.key === 'price' || sortConfig.key === 'numRatings' || sortConfig.key === 'starRatings' || sortConfig.key === 'quantity' || sortConfig.key === 'sales') {
        aValue = parseFloat(aValue) || 0;
        bValue = parseFloat(bValue) || 0;
      } else {
        aValue = (aValue || '').toString().toLowerCase();
        bValue = (bValue || '').toString().toLowerCase();
      }
      if (sortConfig.direction === 'asc') {
        return aValue > bValue ? 1 : -1;
      } else {
        return aValue < bValue ? 1 : -1;
      }
    });
  }
  return list;
}

function sortOptimizationList(products, sortConfig) {
  const list = [...products];
  if (sortConfig.key) {
    list.sort((a, b) => {
      const perfA = a.performance || {};
      const perfB = b.performance || {};
      let aVal, bVal;
      switch (sortConfig.key) {
        case 'sessions': aVal = perfA.sessions ?? 0; bVal = perfB.sessions ?? 0; break;
        case 'pageViews': aVal = perfA.pageViews ?? 0; bVal = perfB.pageViews ?? 0; break;
        case 'conversionRate': aVal = perfA.conversionRate ?? 0; bVal = perfB.conversionRate ?? 0; break;
        case 'sales': aVal = perfA.sales ?? 0; bVal = perfB.sales ?? 0; break;
        case 'ppcSpend': aVal = perfA.ppcSpend ?? 0; bVal = perfB.ppcSpend ?? 0; break;
        case 'acos': aVal = perfA.acos ?? 0; bVal = perfB.acos ?? 0; break;
        case 'asin': aVal = (a.asin || '').toLowerCase(); bVal = (b.asin || '').toLowerCase(); break;
        case 'title': aVal = (a.name || a.title || '').toLowerCase(); bVal = (b.name || b.title || '').toLowerCase(); break;
        default: aVal = (a[sortConfig.key] ?? '').toString(); bVal = (b[sortConfig.key] ?? '').toString();
      }
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return sortConfig.direction === 'asc' ? aVal - bVal : bVal - aVal;
      }
      const cmp = String(aVal).localeCompare(String(bVal));
      return sortConfig.direction === 'asc' ? cmp : -cmp;
    });
  }
  return list;
}

// Issue text can carry HTML links — the export wants plain text.
const stripHtml = (text) => (text || '').toString().replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const DEFAULT_OPTIMIZATION_SELECTED = ['sessions', 'conversionRate'];

function loadSelectedProductColumns() {
  try {
    const s = localStorage.getItem(COLUMN_STORAGE_KEY_PRODUCT);
    if (s) {
      const arr = JSON.parse(s);
      const validIds = new Set(PRODUCT_SELECTABLE_COLUMNS.map(c => c.id));
      if (Array.isArray(arr) && arr.length >= 2 && validIds.has(arr[0]) && validIds.has(arr[1])) {
        let c1 = arr[0], c2 = arr[1];
        if (c1 === c2) c2 = PRODUCT_SELECTABLE_COLUMNS.find(c => c.id !== c1)?.id ?? c2;
        return [c1, c2];
      }
    }
  } catch (_) {}
  return [...DEFAULT_PRODUCT_SELECTED];
}

function loadSelectedOptimizationColumns() {
  try {
    const s = localStorage.getItem(COLUMN_STORAGE_KEY_OPTIMIZATION);
    if (s) {
      const arr = JSON.parse(s);
      const validIds = new Set(OPTIMIZATION_SELECTABLE_COLUMNS.map(c => c.id));
      if (Array.isArray(arr) && arr.length >= 2 && validIds.has(arr[0]) && validIds.has(arr[1])) {
        let c1 = arr[0], c2 = arr[1];
        if (c1 === c2) c2 = OPTIMIZATION_SELECTABLE_COLUMNS.find(c => c.id !== c1)?.id ?? c2;
        return [c1, c2];
      }
    }
  } catch (_) {}
  return [...DEFAULT_OPTIMIZATION_SELECTED];
}

// Helper function to format text with numbered points on separate lines
const formatNumberedPoints = (text) => {
  if (!text) return [];
  if (!text.match(/(\s+|^)(\d+\)\s+|\(\d+\)\s+)/)) {
    return [text];
  }
  let processedText = text;
  const parenMatches = [];
  let parenIndex = 0;
  processedText = processedText.replace(/\(\d+\)\s+/g, (match) => {
    const marker = `__PAREN_MARKER_${parenIndex}__`;
    parenMatches[parenIndex] = match;
    parenIndex++;
    return marker;
  });
  const parts = processedText.split(/(?=\s+\d+\)\s+)/);
  const formatted = [];
  for (const part of parts) {
    let restored = part;
    for (let i = 0; i < parenMatches.length; i++) {
      restored = restored.replace(`__PAREN_MARKER_${i}__`, parenMatches[i]);
    }
    const trimmed = restored.trim();
    if (trimmed) {
      formatted.push(trimmed);
    }
  }
  return formatted.length > 0 ? formatted : [text];
};

// Component to render text with numbered points on separate lines
const FormattedIssueText = ({ text, hasHTML, processedHTML, onClick }) => {
  if (hasHTML) {
    const formattedPoints = formatNumberedPoints(processedHTML);
    if (formattedPoints.length > 1) {
      return (
        <div className="space-y-1.5 issues-content [&_a]:text-blue-400 [&_a]:hover:text-blue-300 [&_a]:underline [&_a]:font-medium [&_strong]:text-gray-100 [&_strong]:font-semibold">
          {formattedPoints.map((point, index) => (
            <div 
              key={index}
              className="text-sm text-gray-200 leading-relaxed break-words whitespace-normal"
              dangerouslySetInnerHTML={{ __html: point }}
            />
          ))}
        </div>
      );
    }
    return (
      <div 
        className="text-sm text-gray-200 leading-relaxed flex-1 break-words whitespace-normal min-w-0 issues-content [&_a]:text-blue-400 [&_a]:hover:text-blue-300 [&_a]:underline [&_a]:font-medium [&_strong]:text-gray-100 [&_strong]:font-semibold"
        dangerouslySetInnerHTML={{ __html: processedHTML }}
      />
    );
  }
  const formattedPoints = formatNumberedPoints(processedHTML);
  if (formattedPoints.length > 1) {
    return (
      <div className="space-y-1">
        {formattedPoints.map((point, index) => (
            <p key={index} className="text-sm text-gray-200 leading-relaxed break-words whitespace-normal">
              {point}
            </p>
        ))}
      </div>
    );
  }
  return (
            <p className="text-sm text-gray-200 leading-relaxed flex-1 break-words whitespace-normal min-w-0 issues-content [&_strong]:text-gray-100 [&_strong]:font-semibold">
              {processedHTML}
            </p>
  );
};

// Real product photo (same underlying data as the Product Details page's MainImage,
// sourced server-side from Amazon's product_photos). Falls back to a placeholder icon
// when a product has no synced photo yet.
const ProductThumb = ({ src }) => (
  <div
    className="w-9 h-9 rounded-md shrink-0 overflow-hidden flex items-center justify-center"
    style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}` }}
  >
    {src ? (
      <LazyLoadImage
        src={src}
        alt=""
        className="w-full h-full object-cover"
        effect="blur"
        threshold={100}
        wrapperClassName="w-full h-full"
      />
    ) : (
      <ImageOff size={14} style={{ color: COLORS.textMuted }} />
    )}
  </div>
);

const YourProducts = () => {
  // Bumped after a bulk stock update is sent, so the history panel reloads.
  const [changesRefresh, setChangesRefresh] = useState(0);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { askQMate } = useQMate();
  const [searchQuery, setSearchQuery] = useState('');
  // Opens on the ranked list — "where do I start" before the raw inventory.
  const [activeTab, setActiveTab] = useState('topProductsToFix');
  const [sortConfig, setSortConfig] = useState({ key: 'title', direction: 'asc' });
  const [loadingMore, setLoadingMore] = useState(false);
  const itemsPerPage = 20;
  const [optimizationDisplayLimit, setOptimizationDisplayLimit] = useState(20);
  const fetchingRef = useRef(false);

  const [selectedProductColumns, setSelectedProductColumns] = useState(loadSelectedProductColumns);
  const [selectedOptimizationColumns, setSelectedOptimizationColumns] = useState(loadSelectedOptimizationColumns);
  // Row-expand ASINs (Optimization + Non-Sellable tabs only — the only two with real per-product detail to show)
  const [expandedRows, setExpandedRows] = useState(new Set());
  const toggleExpand = (asin) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(asin)) next.delete(asin); else next.add(asin);
      return next;
    });
  };
  const [columnDropdownOpen, setColumnDropdownOpen] = useState(false);
  const columnDropdownRef = useRef(null);
  const searchDebounceRef = useRef(null);
  /** Last debounced search string per tab — used to detect “clear search” and bypass Redux client cache */
  const lastDebouncedSearchByTabRef = useRef({});

  useEffect(() => {
    try {
      localStorage.setItem(COLUMN_STORAGE_KEY_PRODUCT, JSON.stringify(selectedProductColumns));
    } catch (_) {}
  }, [selectedProductColumns]);
  useEffect(() => {
    try {
      localStorage.setItem(COLUMN_STORAGE_KEY_OPTIMIZATION, JSON.stringify(selectedOptimizationColumns));
    } catch (_) {}
  }, [selectedOptimizationColumns]);

  // Collapse any open row detail when switching tabs
  useEffect(() => {
    setExpandedRows(new Set());
  }, [activeTab]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (columnDropdownRef.current && !columnDropdownRef.current.contains(e.target)) {
        setColumnDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Get current marketplace and currency from Redux
  // The marketplace this page shows is the one picked in the switcher (state.marketplace.selected);
  // the currency slice only follows it after a reload.
  const selectedMarketplace = useSelector((state) => state.marketplace?.selected);
  const currencyCountry = useSelector((state) => state.currency?.country) || '';
  const currentCountry = selectedMarketplace?.country || currencyCountry;
  const currentRegion = useSelector((state) => state.currency?.region) || '';
  const currency = useSelector((state) => state.currency?.currency) || '$';

  // Products ranked by profit impact — same task source as the Dashboard's
  // "Top things to fix" and the Tasks page, so the surfaces cannot disagree.
  const {
    products: topProducts,
    loading: topProductsLoading,
    capitalTiedUp: topProductsCapital
  } = useTopProducts();

  // Optimization tab: V3 self-contained endpoint (backend generates recommendations)
  const v3Optimization = useSelector((state) => state.pageData?.yourProductsV3?.optimization);
  const optimizationProductsRaw = v3Optimization?.products || [];
  const optimizationLoading = v3Optimization?.loading || false;
  const optimizationPagination = v3Optimization?.pagination || {};
  
  // Backend now generates recommendations - just use products directly
  const optimizationProducts = optimizationProductsRaw;

  // ========== V3 OPTIMIZED: Separate endpoints, parallel calls ==========
  const v3Summary = useSelector((state) => state.pageData?.yourProductsV3?.summary);
  const v3Active = useSelector((state) => state.pageData?.yourProductsV3?.active);
  const v3NonSellable = useSelector((state) => state.pageData?.yourProductsV3?.nonSellable);
  const v3WithoutAPlus = useSelector((state) => state.pageData?.yourProductsV3?.withoutAPlus);
  const v3NotTargetedInAds = useSelector((state) => state.pageData?.yourProductsV3?.notTargetedInAds);

  // Summary from v3
  const summary = useMemo(() => {
    return v3Summary?.data || {};
  }, [v3Summary?.data]);
  // Two numbers, defined once for the whole app: products = distinct ASINs, listings = SKU rows.
  // (summary.totalProducts is the listing count - the status tiles and tabs below count listings.)
  const productsCount = summary.products ?? summary.totalProducts ?? 0;
  const listingsCount = summary.listings ?? summary.totalProducts ?? 0;
  // Products that sold in the marketplace's own data window (the Dashboard's default window), counted as the
  // Dashboard counts them. Absent when it could not be read: then nothing is said about sold.
  const soldProducts = Number.isFinite(Number(summary.soldProducts)) && summary.soldProducts !== undefined && summary.soldProducts !== null ? Number(summary.soldProducts) : null;
  const soldPeriod = formatPeriod(summary.soldWindow?.startDate, summary.soldWindow?.endDate);

  // Get current tab's data
  const currentTabData = useMemo(() => {
    switch (activeTab) {
      case 'active': return v3Active;
      case 'nonSellable': return v3NonSellable;
      case 'withoutAPlus': return v3WithoutAPlus;
      case 'notTargetedInAds': return v3NotTargetedInAds;
      default: return null;
    }
  }, [activeTab, v3Active, v3NonSellable, v3WithoutAPlus, v3NotTargetedInAds]);

  const products = currentTabData?.products || [];
  const pagination = currentTabData?.pagination || {};
  const loading = currentTabData?.loading || false;
  const error = currentTabData?.error || null;

  // Initial load: fetch summary + active products in parallel
  useEffect(() => {
    const summaryLoaded = v3Summary?.data && v3Summary.lastFetched;
    const activeLoaded = v3Active?.products?.length > 0 && v3Active.lastFetched;
    
    if (!summaryLoaded && !v3Summary?.loading && !fetchingRef.current) {
      dispatch(fetchYourProductsSummaryV3());
    }
    if (!activeLoaded && !v3Active?.loading && !fetchingRef.current) {
      dispatch(fetchYourProductsActiveV3({ limit: itemsPerPage }));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Server-side search (debounced): when searchQuery is present, fetch from backend
  // This avoids client-only filtering on the currently loaded page.
  useEffect(() => {
    const normalizedSearch = (searchQuery || '').toString().trim();

    // Only apply server search for tabs that are backed by V3 endpoints
    const supportedTabs = new Set(['active', 'nonSellable', 'withoutAPlus', 'notTargetedInAds', 'optimization']);
    if (!supportedTabs.has(activeTab)) return;

    // Debounce to avoid firing on every keystroke
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      const prev = (lastDebouncedSearchByTabRef.current[activeTab] ?? '').toString().trim();
      lastDebouncedSearchByTabRef.current[activeTab] = normalizedSearch;
      const clearingSearch = prev.length > 0 && normalizedSearch.length === 0;
      const opts = {
        page: 1,
        limit: itemsPerPage,
        append: false,
        search: normalizedSearch,
        forceRefresh: clearingSearch
      };
      switch (activeTab) {
        case 'active':
          dispatch(fetchYourProductsActiveV3(opts));
          break;
        case 'nonSellable':
          dispatch(fetchYourProductsNonSellableV3(opts));
          break;
        case 'withoutAPlus':
          dispatch(fetchYourProductsWithoutAPlusV3(opts));
          break;
        case 'notTargetedInAds':
          dispatch(fetchYourProductsNotTargetedInAdsV3(opts));
          break;
        case 'optimization':
          dispatch(fetchOptimizationProductsV3(opts));
          break;
      }
    }, 300);

    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [dispatch, activeTab, searchQuery]); // intentionally omit itemsPerPage (constant)

  // Tab switch: lazy load data for other tabs
  useEffect(() => {
    if (activeTab === 'active') return; // Already loaded initially
    
    if (activeTab === 'optimization') {
      const lastFetched = v3Optimization?.lastFetched;
      const isStale = lastFetched && (Date.now() - lastFetched) > 15 * 60 * 1000;
      
      if ((!lastFetched || isStale) && !optimizationLoading) {
        dispatch(fetchOptimizationProductsV3({ limit: itemsPerPage }));
      }
      return;
    }
    
    // For other tabs, fetch if not cached
    const tabData = currentTabData;
    const lastFetched = tabData?.lastFetched;
    const isStale = lastFetched && (Date.now() - lastFetched) > 15 * 60 * 1000;
    
    if (!lastFetched || isStale) {
      if (!tabData?.loading) {
        switch (activeTab) {
          case 'nonSellable':
            dispatch(fetchYourProductsNonSellableV3({ limit: itemsPerPage }));
            break;
          case 'withoutAPlus':
            dispatch(fetchYourProductsWithoutAPlusV3({ limit: itemsPerPage }));
            break;
          case 'notTargetedInAds':
            dispatch(fetchYourProductsNotTargetedInAdsV3({ limit: itemsPerPage }));
            break;
        }
      }
    }
  }, [dispatch, activeTab, currentTabData, optimizationProductsRaw, optimizationLoading, v3Optimization?.lastFetched]);

  // Handle loading more products
  const handleLoadMoreFromBackend = async () => {
    if (loadingMore || loading) return;
    const normalizedSearch = (searchQuery || '').toString().trim();
    
    // For optimization tab, use its own pagination
    if (activeTab === 'optimization') {
      const totalItems = optimizationPagination.totalItems || 0;
      if (optimizationProductsRaw.length >= totalItems) return;
      
      setLoadingMore(true);
      try {
        const currentPage = optimizationPagination.page || 1;
        const nextPage = currentPage + 1;
        await dispatch(fetchOptimizationProductsV3({ page: nextPage, limit: itemsPerPage, append: true, search: normalizedSearch })).unwrap();
        // After successfully loading more products, increase display limit to show them
        setOptimizationDisplayLimit(prev => prev + itemsPerPage);
      } catch (err) {
        console.error('[v3] Error loading more optimization products:', err);
      } finally {
        setLoadingMore(false);
      }
      return;
    }
    
    if (!pagination.hasMore) return;
    
    setLoadingMore(true);
    try {
      const currentPage = pagination.page || 1;
      const nextPage = currentPage + 1;
      
      switch (activeTab) {
        case 'active':
          await dispatch(fetchYourProductsActiveV3({ page: nextPage, limit: itemsPerPage, append: true, search: normalizedSearch })).unwrap();
          break;
        case 'nonSellable':
          await dispatch(fetchYourProductsNonSellableV3({ page: nextPage, limit: itemsPerPage, append: true, search: normalizedSearch })).unwrap();
          break;
        case 'withoutAPlus':
          await dispatch(fetchYourProductsWithoutAPlusV3({ page: nextPage, limit: itemsPerPage, append: true, search: normalizedSearch })).unwrap();
          break;
        case 'notTargetedInAds':
          await dispatch(fetchYourProductsNotTargetedInAdsV3({ page: nextPage, limit: itemsPerPage, append: true, search: normalizedSearch })).unwrap();
          break;
      }
    } catch (err) {
      console.error('[v3] Error loading more products:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  // Show table skeleton
  const showTableSkeleton = useMemo(() => {
    if (activeTab === 'optimization') return optimizationLoading;
    return loading && products.length === 0;
  }, [activeTab, optimizationLoading, loading, products.length]);

  // Helper function to process HTML content in issues
  const processIssueHTML = useMemo(() => (issueText) => {
    if (!issueText || typeof issueText !== 'string') {
      return { hasHTML: false, processedHTML: issueText || '' };
    }
    const htmlTagPattern = /<[a-z][\s\S]*?>/i;
    const hasHTMLTags = htmlTagPattern.test(issueText);
    const urlPattern = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;
    const hasURLs = urlPattern.test(issueText);
    if (!hasHTMLTags && !hasURLs) {
      return { hasHTML: false, processedHTML: issueText };
    }
    let processedHTML = issueText;
    processedHTML = processedHTML.replace(/<a\s+([^>]*?)>(.*?)<\/a>/gi, (match, attributes, linkText) => {
      const hrefMatch = attributes.match(/href=["']([^"']+)["']/i);
      const href = hrefMatch ? hrefMatch[1] : '#';
      const isCompleteUrl = href && (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('//'));
      if (!isCompleteUrl && href !== '#') {
        return `<strong>${href}</strong>`;
      }
      const hasTarget = /target\s*=/i.test(attributes);
      const hasRel = /rel\s*=/i.test(attributes);
      const hasClass = /class\s*=/i.test(attributes);
      let newAttributes = attributes.trim();
      if (!hasTarget) newAttributes += ' target="_blank"';
      if (!hasRel) newAttributes += ' rel="noopener noreferrer"';
      newAttributes += ' data-external-link="true"';
      if (!hasClass) {
        newAttributes += ' class="text-blue-600 hover:text-blue-800 underline font-medium"';
      } else {
        newAttributes = newAttributes.replace(/class=["']([^"']+)["']/i, 'class="$1 text-blue-600 hover:text-blue-800 underline font-medium"');
      }
      return `<a ${newAttributes}>${linkText}</a>`;
    });
    processedHTML = processedHTML.replace(/<br\s*\/?>/gi, '<br />');
    processedHTML = processedHTML.replace(/<hr\s*\/?>/gi, '<hr />');
    processedHTML = processedHTML.replace(/(<p[^>]*>)/gi, '<br />$1');
    processedHTML = processedHTML.replace(/(<\/p>)/gi, '$1<br />');
    const tagPlaceholders = [];
    let placeholderIndex = 0;
    processedHTML = processedHTML.replace(/<(a|strong)[^>]*>.*?<\/(a|strong)>/gi, (match) => {
      const placeholder = `__TAG_PLACEHOLDER_${placeholderIndex}__`;
      tagPlaceholders[placeholderIndex] = match;
      placeholderIndex++;
      return placeholder;
    });
    processedHTML = processedHTML.replace(/(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi, (match) => {
      let fullUrl = match;
      if (match.startsWith('www.')) fullUrl = 'https://' + match;
      return `<a href="${fullUrl}" target="_blank" rel="noopener noreferrer" data-external-link="true" class="text-blue-600 hover:text-blue-800 underline font-medium">${match}</a>`;
    });
    tagPlaceholders.forEach((originalTag, index) => {
      processedHTML = processedHTML.replace(`__TAG_PLACEHOLDER_${index}__`, originalTag);
    });
    return { hasHTML: true, processedHTML };
  }, [currentRegion]);

  // Sort products (search is handled server-side for large catalogs)
  const sortedProducts = useMemo(() => sortProductList(products, sortConfig), [products, sortConfig]);

  // Optimization tab sorting (search handled server-side)
  const sortedOptimizationProducts = useMemo(() => {
    if (activeTab !== 'optimization' || !optimizationProducts.length) return [];
    return sortOptimizationList(optimizationProducts, sortConfig);
  }, [activeTab, optimizationProducts, sortConfig]);

  const displayedOptimizationProducts = useMemo(() => {
    if (activeTab !== 'optimization') return [];
    return sortedOptimizationProducts.slice(0, optimizationDisplayLimit);
  }, [activeTab, sortedOptimizationProducts, optimizationDisplayLimit]);

  const prevActiveTabRef = useRef(activeTab);
  const prevSearchQueryRef = useRef(searchQuery);
  useEffect(() => {
    const switchedToOptimization = prevActiveTabRef.current !== 'optimization' && activeTab === 'optimization';
    const searchChanged = prevSearchQueryRef.current !== searchQuery;
    prevActiveTabRef.current = activeTab;
    prevSearchQueryRef.current = searchQuery;
    if (switchedToOptimization || (activeTab === 'optimization' && searchChanged)) {
      setOptimizationDisplayLimit(20);
    }
  }, [activeTab, searchQuery]);

  const displayedProducts = activeTab === 'optimization' ? displayedOptimizationProducts : sortedProducts;
  
  // Optimization: client-side display limit (for already loaded products)
  const hasMoreOptimizationClientSide = activeTab === 'optimization' && optimizationDisplayLimit < sortedOptimizationProducts.length;
  const loadMoreOptimization = () => setOptimizationDisplayLimit(prev => prev + itemsPerPage);
  
  // Optimization: backend pagination (when server has more products)
  // Show backend Load More when: we've displayed all loaded products AND there are more on server
  const optimizationTotalItems = optimizationPagination.totalItems || 0;
  const allLoadedProductsDisplayed = optimizationDisplayLimit >= sortedOptimizationProducts.length;
  const hasMoreOptimizationFromBackend = activeTab === 'optimization' && allLoadedProductsDisplayed && optimizationProductsRaw.length < optimizationTotalItems;

  const productTableColCount = 8; // + expand-caret + sales column
  const optimizationTableColCount = 8; // + expand-caret + sales column
  const nonSellableTableColCount = 8; // + expand-caret + price + stock + view columns
  const withoutAPlusTableColCount = 10; // + expand-caret + sales + issues + price + stock columns
  const chosenColumnWidth = '14%';
  const CARET_COL_WIDTH = '32px';
  const productFixedWidths = { asin: '11%', title: '24%', issues: '14%', sales: '12%', view: '9%' };
  const optimizationFixedWidths = { asin: '11%', title: '22%', recommendation: '16%', sales: '11%', view: '8%' };
  
  const hasMoreFromBackend = pagination.hasMore;

  const handleSort = (key) => {
    setSortConfig(prev => ({
      key,
      direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
    }));
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case 'Active':
        return { bg: '#d1fae5', color: '#065f46', icon: <CheckCircle size={12} /> };
      case 'Inactive':
        return { bg: '#fee2e2', color: '#991b1b', icon: <XCircle size={12} /> };
      case 'Incomplete':
        return { bg: '#fef3c7', color: '#92400e', icon: <AlertCircle size={12} /> };
      default:
        return { bg: '#f1f5f9', color: '#475569', icon: null };
    }
  };

  const getIssuesBadge = (totalIssues) => {
    if (totalIssues === null || totalIssues === undefined) {
      return { bg: '#f1f5f9', color: '#94a3b8', text: '—' };
    }
    if (totalIssues === 0) {
      return { bg: '#d1fae5', color: '#065f46', text: '0' };
    }
    if (totalIssues >= 5) {
      return { bg: '#fee2e2', color: '#991b1b', text: totalIssues.toString() };
    }
    if (totalIssues >= 2) {
      return { bg: '#fef3c7', color: '#92400e', text: totalIssues.toString() };
    }
    return { bg: '#dbeafe', color: '#1e40af', text: totalIssues.toString() };
  };

  // Every page of a V3 tab (the table only holds what "Load More" has fetched so far).
  const fetchAllTabProducts = async (url) => {
    const all = [];
    const seen = new Set();
    for (let page = 1; page <= 500; page++) {
      const response = await axiosInstance.get(url, {
        params: { page, limit: 100 }
      });
      const payload = response.data?.data || {};
      const pageProducts = payload.products || [];
      pageProducts.forEach((p) => {
        const key = `${p.asin}-${p.sku}`;
        if (!seen.has(key)) {
          seen.add(key);
          all.push(p);
        }
      });
      const totalItems = payload.pagination?.totalItems;
      const hasMore = typeof payload.pagination?.hasMore === 'boolean'
        ? payload.pagination.hasMore
        : (totalItems != null && all.length < totalItems);
      if (pageProducts.length === 0 || !hasMore) break;
    }
    return all;
  };

  const money = (value) => formatCurrencyWithLocale(Number(value) || 0, currency, 2);
  const priceCell = (product) => (product.price ? money(parseFloat(product.price)) : '—');
  // Same text AmazonFbaInventoryCell shows: FBA "Available", else the listing quantity
  const fbaStockCell = (product) => {
    if (product.fbaInventory) return (Number(product.fbaInventory.available) || 0).toLocaleString();
    if (product.quantity === undefined || product.quantity === null) return '—';
    return (Number(product.quantity) || 0).toLocaleString();
  };
  const productColumnCell = (product, colId) => {
    switch (colId) {
      case 'price': return priceCell(product);
      case 'quantity': return fbaStockCell(product);
      case 'video': return product.hasVideo ? 'Yes' : 'No';
      case 'b2b': return product.has_b2b_pricing ? 'Yes' : 'No';
      case 'reviews': return product.numRatings ? parseInt(product.numRatings).toLocaleString() : '0';
      case 'starRating':
        return product.starRatings != null && product.starRatings !== ''
          ? `${typeof product.starRatings === 'number' ? product.starRatings.toFixed(1) : String(product.starRatings)} ⭐`
          : '—';
      default: return '—';
    }
  };
  const optimizationColumnCell = (perf, colId) => {
    switch (colId) {
      case 'sessions': return (perf.sessions ?? 0).toLocaleString();
      case 'pageViews': return (perf.pageViews ?? 0).toLocaleString();
      case 'conversionRate': return `${(perf.conversionRate ?? 0).toFixed(1)}%`;
      case 'ppcSpend': return perf.ppcSpend != null ? money(perf.ppcSpend) : '—';
      case 'acos': return perf.acos != null ? `${Number(perf.acos).toFixed(1)}%` : '—';
      default: return '—';
    }
  };
  const productColumnLabel = (colId) => PRODUCT_SELECTABLE_COLUMNS.find(c => c.id === colId)?.label ?? colId;
  const optimizationColumnLabel = (colId) => OPTIMIZATION_SELECTABLE_COLUMNS.find(c => c.id === colId)?.label ?? colId;
  const issueDetails = (product) => (Array.isArray(product.issues) ? product.issues.map(stripHtml).filter(Boolean).join(' | ') : '');

  // Per-tab export sections — same columns, formatting and sort order as each
  // tab's on-screen table. Each returns [headerRow, ...dataRows].
  const topProductsSection = () => {
    // Same fields ProductsToFixList renders for each card
    const listMoney = (value) => formatCurrencyWithLocale(value, currency);
    return [
      ['Rank', 'Product', 'ASIN', 'Not Listed', 'Why', 'Do This', 'Issues', 'Categories', 'Wasted Ad Spend (included)', 'Profit Impact', 'Capital Tied Up'],
      ...topProducts.map((p, index) => {
        const hasMoney = (p.profitImpact || 0) > 0;
        const issues = (p.taskCount || 0) + (p.adsTaskCount || 0);
        return [
          p.rank || index + 1,
          p.productName || p.asin,
          p.asin,
          p.notInCatalogue ? 'not listed' : '',
          p.why || '',
          p.action || '',
          `${issues} issue${issues === 1 ? '' : 's'}`,
          (p.categories || []).join(', '),
          (p.adWasteComponent || 0) > 0 && hasMoney ? `~${listMoney(p.adWasteComponent)}` : '',
          hasMoney ? `${listMoney(p.profitImpact)}${p.amountIsEstimated ? '*' : ''}` : 'to review',
          (p.capitalTiedUp || 0) > 0 ? listMoney(p.capitalTiedUp) : ''
        ];
      })
    ];
  };

  const activeSection = (list) => {
    const [col1, col2] = selectedProductColumns;
    return [
      ['Product', 'SKU', 'ASIN', 'Sales', 'Issues', productColumnLabel(col1), productColumnLabel(col2), 'Issue Details'],
      ...sortProductList(list, sortConfig).map((product) => [
        product.title || '—',
        product.sku || '—',
        product.asin || '—',
        product.sales != null ? money(product.sales) : '—',
        getIssuesBadge(product.issueCount || 0).text,
        productColumnCell(product, col1),
        productColumnCell(product, col2),
        issueDetails(product)
      ])
    ];
  };

  const optimizationSection = (list) => {
    const [col1, col2] = selectedOptimizationColumns;
    return [
      ['Product', 'SKU', 'ASIN', 'Sales', optimizationColumnLabel(col1), optimizationColumnLabel(col2), 'Recommendation', 'Recommendation Details'],
      ...sortOptimizationList(list, sortConfig).map((product) => {
        const perf = product.performance || {};
        return [
          product.name || product.title || '—',
          product.sku || '—',
          product.asin || '—',
          perf.sales != null ? money(perf.sales) : '—',
          optimizationColumnCell(perf, col1),
          optimizationColumnCell(perf, col2),
          product.primaryRecommendation?.shortLabel || '—',
          (product.recommendations || []).map(r => `${r.shortLabel}: ${r.message}`).join(' | ')
        ];
      })
    ];
  };

  // Without A+ / Not Targeted to Ads share one table layout
  const flagSection = (list, tabKey) => [
    ['Product', 'SKU', 'ASIN', 'Status', 'Sales', 'Issues', 'Price', 'FBA Stock', tabKey === 'withoutAPlus' ? 'A+' : 'Ads', 'Issue Details'],
    ...sortProductList(list, sortConfig).map((product) => [
      product.title || '—',
      product.sku || '—',
      product.asin || '—',
      product.status || '—',
      product.sales != null ? money(product.sales) : '—',
      getIssuesBadge(product.issueCount || 0).text,
      priceCell(product),
      fbaStockCell(product),
      (tabKey === 'withoutAPlus' ? product.hasAPlus : product.isTargetedInAds) ? 'Yes' : 'No',
      issueDetails(product)
    ])
  ];

  const nonSellableSection = (list) => [
    ['Product', 'SKU', 'ASIN', 'Status', 'Issues', 'Price', 'FBA Stock', 'Issue Details'],
    ...sortProductList(list, sortConfig).map((product) => {
      const issueCount = product.issues?.length || 0;
      return [
        product.title || '—',
        product.sku || '—',
        product.asin || '—',
        product.status || '—',
        issueCount === 0 ? 'None' : issueCount,
        priceCell(product),
        fbaStockCell(product),
        issueDetails(product)
      ];
    })
  ];

  // Summary tiles at the top of the page: shared by the browser-built export and the header rows
  // the server-built (background) export is given.
  const exportSummaryRows = () => {
    const nonSellableCount = (summary.inactiveProducts || 0) + (summary.incompleteProducts || 0) + (summary.zeroAvailabilityProducts || 0);
    return [
      ['Summary'],
      ['Products (distinct ASINs)', productsCount],
      ['Listings (SKUs)', listingsCount],
      ...(soldProducts !== null ? [['Products sold in period', soldProducts], ['Period', soldPeriod || '—']] : []),
      ['Sellable listings', summary.activeProducts || 0],
      ['Non-sellable listings', nonSellableCount],
      ['Without A+ Content', summary.productsWithoutAPlus || 0],
      ['Has Brand Story', summary.hasBrandStory ? 'Yes' : 'No'],
      [],
    ];
  };

  const topProductsCapitalNote = () => `A further ${formatCurrencyWithLocale(topProductsCapital, currency)} is capital locked in unsellable stock — shown per product, but not counted as profit. Amounts marked * include advertising spend attributed by campaign rather than measured per product.`;

  // What the server needs to build the same file in the background: the rows the page already holds
  // (summary + Top Products to Fix), plus the page's sort and currency. The tables themselves are read
  // by the server.
  const buildBackgroundExportParams = useCallback(() => {
    const header = [...exportSummaryRows(), [`Top Products to Fix - Total: ${topProducts.length}`]];
    if (topProducts.length > 0) header.push(...topProductsSection());
    else header.push(['No products in this tab.']);
    if (topProducts.length > 0 && topProductsCapital > 0) header.push([topProductsCapitalNote()]);
    header.push([]);
    return { currency, sort: sortConfig, preamble: header };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency, sortConfig, summary, productsCount, listingsCount, soldProducts, soldPeriod, topProducts, topProductsCapital]);

  // Rows the file will roughly have: the sellable, non-sellable, optimization, without-A+ and not-targeted tabs.
  const backgroundExport = useBackgroundExport({
    kind: 'your-products',
    getParams: buildBackgroundExportParams,
    estimatedRows: (summary.activeProducts || 0)
      + (summary.inactiveProducts || 0) + (summary.incompleteProducts || 0) + (summary.zeroAvailabilityProducts || 0)
      + (summary.productsWithoutAPlus || 0) + (summary.productsNotTargetedInAds || 0) + productsCount,
  });

  // Export — every tab, all of its data, in one file (same approach as the
  // Campaign Audit export). Each product tab is fetched in full from the same
  // endpoint its table uses, so the file isn't limited to what "Load More" loaded.
  const prepareYourProductsExport = async () => {
    if (v3Summary?.loading || topProductsLoading) {
      alert('Your Products is still loading. Please export again once all figures are shown.');
      return null;
    }

    const [activeRows, optimizationRows, withoutAPlusRows, notTargetedRows, nonSellableRows] = await Promise.all([
      fetchAllTabProducts(V3_TAB_ENDPOINTS.active),
      fetchAllTabProducts(V3_TAB_ENDPOINTS.optimization),
      fetchAllTabProducts(V3_TAB_ENDPOINTS.withoutAPlus),
      fetchAllTabProducts(V3_TAB_ENDPOINTS.notTargetedInAds),
      fetchAllTabProducts(V3_TAB_ENDPOINTS.nonSellable),
    ]);

    const rows = [
      ['Your Products Report'],
      ['Marketplace', currentCountry ? currentCountry.toUpperCase() : '—'],
      ['Generated on', new Date().toLocaleDateString()],
      [],
      ...exportSummaryRows(),
    ];

    // Same order as the tabs on the page
    const sections = [
      { label: 'Top Products to Fix', table: topProductsSection(), count: topProducts.length },
      { label: 'Sellable listings', table: activeSection(activeRows), count: activeRows.length },
      { label: 'Optimization', table: optimizationSection(optimizationRows), count: optimizationRows.length },
      { label: 'Without A+', table: flagSection(withoutAPlusRows, 'withoutAPlus'), count: withoutAPlusRows.length },
      { label: 'Not Targeted to Ads', table: flagSection(notTargetedRows, 'notTargetedInAds'), count: notTargetedRows.length },
      { label: 'Non-sellable listings', table: nonSellableSection(nonSellableRows), count: nonSellableRows.length },
    ];

    sections.forEach(({ label, table, count }) => {
      rows.push([`${label} - Total: ${count}`]);
      if (count > 0) {
        rows.push(...table);
      } else {
        rows.push(['No products in this tab.']);
      }
      if (label === 'Top Products to Fix' && count > 0 && topProductsCapital > 0) {
        rows.push([topProductsCapitalNote()]);
      }
      rows.push([]);
    });

    return rows;
  };

  if (error) {
    return (
      <div className="min-h-screen bg-[#0B0E14] flex items-center justify-center">
        <div className="text-center">
          <AlertCircle size={48} className="text-red-400 mx-auto mb-4" />
          <p className="text-red-400">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0E14] p-2 md:p-3 font-sans overflow-x-hidden" style={{ overflowY: 'visible' }}>
      <style>{`
        .issues-cell { max-width: 0; overflow: hidden; }
        .issues-content { min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
        .issues-content a { word-break: break-all; overflow-wrap: anywhere; }
        table { max-width: 100%; }
        table th, table td { word-wrap: break-word; overflow-wrap: break-word; overflow: visible; }
        table thead { position: relative; }
        table thead th { overflow: visible !important; position: relative; }
      `}</style>

      <div className="w-full mx-auto px-2 lg:px-3 py-1.5" style={{ overflowX: 'hidden', overflowY: 'visible' }}>
        {/* Header — matches the redesign mock's page header */}
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-2 mb-4">
          <div>
            <h1 className="m-0 mb-1 text-2xl leading-8 font-semibold tracking-[-0.02em]" style={{ color: COLORS.textPrimary }}>Your Products</h1>
            <p className="m-0 text-sm flex items-center gap-1.5 flex-wrap" style={{ color: COLORS.textSecondary }}>
              <ProductCountsNote
                total={productsCount}
                listings={listingsCount}
                sold={soldProducts}
                period={soldPeriod}
                notListed={summary.soldNotInListings}
              />
              {currentCountry ? <span className="text-xs">({currentCountry.toUpperCase()})</span> : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
          <MarketplaceSwitcher />
          <NewListingButton />
          <BulkStockUpdate onSent={() => setChangesRefresh((n) => n + 1)} />
          <DownloadReport
            prepareDataFunc={prepareYourProductsExport}
            backgroundExport={backgroundExport}
            filename="Your_Products_Report"
            buttonText="Export"
            showIcon={true}
            buttonClass="flex items-center gap-2 px-[14px] py-[9px] rounded-lg text-[13px] font-medium border border-[#252C3A] hover:border-[#3B4658] bg-[#151A23] text-[#F5F7FA] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          />
          </div>
        </div>

        {/* Bulk stock updates SellerQI sent to Amazon, and (team only) stuck report requests */}
        <ChangeHistoryPanel feature="feeds" title="Bulk stock updates" refreshKey={changesRefresh} />
        <PendingReportsPanel />

        {/* Summary tiles — real data, restyled with the shared KPICard/StatusPill components */}
        <div className="w-full grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3 mb-4">
          {v3Summary?.loading && !listingsCount ? (
            Array.from({ length: 7 }).map((_, idx) => (
              <KPICard key={idx} loading compact />
            ))
          ) : (
            <>
              <KPICard label="Products" tooltip={PRODUCTS_VS_LISTINGS_EXPLANATION} value={productsCount} compact tintBorder />
              <KPICard label="Listings" tooltip={PRODUCTS_VS_LISTINGS_EXPLANATION} value={listingsCount} compact tintBorder />
              {soldProducts !== null && (
                <KPICard
                  label="Sold in period"
                  tooltip={`Products that sold${soldPeriod ? ` between ${soldPeriod}` : ' in the data period'} - the same count as the Dashboard's "sold in this period". This page has no date picker; it uses the Dashboard's default period.${summary.soldNotInListings > 0 ? ` ${Number(summary.soldNotInListings).toLocaleString()} of them are not in your listings (deleted or not synced yet).` : ''}`}
                  value={soldProducts}
                  compact
                  tintBorder
                />
              )}
              <KPICard
                label="Sellable listings"
                tooltip="Active listings with stock. Counted per listing (SKU), so the same product can appear more than once."
                value={summary.activeProducts || 0}
                status={STATUS.GOOD}
                compact
                tintBorder
              />
              <KPICard
                label="Non-sellable listings"
                tooltip="Suppressed, inactive, or with no buy box — these earn nothing until fixed. Counted per listing (SKU)."
                value={(summary.inactiveProducts || 0) + (summary.incompleteProducts || 0) + (summary.zeroAvailabilityProducts || 0)}
                status={((summary.inactiveProducts || 0) + (summary.incompleteProducts || 0) + (summary.zeroAvailabilityProducts || 0)) > 0 ? STATUS.FIX : STATUS.GOOD}
                compact
                tintBorder
              />
              <KPICard
                label="Without A+ Content"
                value={summary.productsWithoutAPlus || 0}
                status={(summary.productsWithoutAPlus || 0) > 0 ? STATUS.WATCH : STATUS.GOOD}
                compact
                tintBorder
              />
              <KPICard
                label="Has Brand Story"
                tooltip="Whether Brand Story content is set up for this account."
                value={summary.hasBrandStory ? 'Yes' : 'No'}
                status={summary.hasBrandStory ? STATUS.GOOD : undefined}
                compact
                tintBorder
              />
            </>
          )}
        </div>

        {/* Info Box */}
        <div className="bg-blue-500/10 border-l-4 border-blue-500/40 p-2 mb-2 rounded-r space-y-3">
          <div className="flex items-start gap-2">
            <Info className="text-blue-400 flex-shrink-0 mt-0.5" size={16} />
            <div>
              <h3 className="text-xs font-semibold text-blue-300 mb-0.5">Customize table columns</h3>
              <p className="text-xs text-blue-400">
                Use the <strong>Columns</strong> dropdown next to the search bar (on Sellable listings and Optimization tabs) to choose up to 2 extra columns.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Info className="text-blue-400 flex-shrink-0 mt-0.5" size={16} />
            <div>
              <h3 className="text-xs font-semibold text-blue-300 mb-0.5">View button</h3>
              <p className="text-xs text-blue-400">
                Click <strong>View</strong> in any row to open that product's detail page.
              </p>
            </div>
          </div>
        </div>

        {/* Search and Filters — hidden on the ranked list, which isn't searchable;
            an inert search box reads as broken. */}
        {activeTab !== 'topProductsToFix' && (
        <div className="rounded-2xl border p-2.5 mb-3" style={{ background: COLORS.surface, borderColor: COLORS.border }}>
          <div className="flex flex-col md:flex-row gap-2 md:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2" size={15} style={{ color: COLORS.textMuted }} />
              <input
                type="text"
                placeholder="Search by ASIN, SKU, or Title..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-lg text-[13px] focus:outline-none transition-colors"
                style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                onFocus={(e) => { e.target.style.borderColor = COLORS.accent; }}
                onBlur={(e) => { e.target.style.borderColor = COLORS.border; }}
              />
            </div>
            {['active', 'optimization'].includes(activeTab) && (
              <div className="relative flex-shrink-0" ref={columnDropdownRef}>
                <button
                  type="button"
                  onClick={() => setColumnDropdownOpen(prev => !prev)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors"
                  style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}`, color: COLORS.textSecondary }}
                >
                  <Box size={15} style={{ color: COLORS.textMuted }} />
                  Columns
                  <ChevronDown size={14} className={`transition-transform ${columnDropdownOpen ? 'rotate-180' : ''}`} style={{ color: COLORS.textMuted }} />
                </button>
                {columnDropdownOpen && (
                  <div className="absolute right-0 top-full mt-1.5 z-50 min-w-[220px] rounded-xl shadow-lg py-3 px-3" style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}` }}>
                    <p className="text-xs mb-3" style={{ color: COLORS.textMuted }}>Choose up to 2 columns for the table.</p>
                    {activeTab === 'optimization' ? (
                      <div className="space-y-2">
                        <label className="block text-xs" style={{ color: COLORS.textMuted }}>Column 5</label>
                        <select
                          value={selectedOptimizationColumns[0]}
                          onChange={(e) => {
                            const v = e.target.value;
                            setSelectedOptimizationColumns(prev => [v, prev[1] === v ? OPTIMIZATION_SELECTABLE_COLUMNS.find(c => c.id !== v)?.id ?? prev[1] : prev[1]]);
                          }}
                          className="w-full px-2 py-1.5 rounded-lg text-sm focus:outline-none"
                          style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        >
                          {OPTIMIZATION_SELECTABLE_COLUMNS.map(({ id, label }) => (
                            <option key={id} value={id}>{label}</option>
                          ))}
                        </select>
                        <label className="block text-xs mt-2" style={{ color: COLORS.textMuted }}>Column 6</label>
                        <select
                          value={selectedOptimizationColumns[1]}
                          onChange={(e) => setSelectedOptimizationColumns(prev => [prev[0], e.target.value])}
                          className="w-full px-2 py-1.5 rounded-lg text-sm focus:outline-none"
                          style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        >
                          {OPTIMIZATION_SELECTABLE_COLUMNS.filter(c => c.id !== selectedOptimizationColumns[0]).map(({ id, label }) => (
                            <option key={id} value={id}>{label}</option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <label className="block text-xs" style={{ color: COLORS.textMuted }}>Column 5</label>
                        <select
                          value={selectedProductColumns[0]}
                          onChange={(e) => {
                            const v = e.target.value;
                            setSelectedProductColumns(prev => [v, prev[1] === v ? PRODUCT_SELECTABLE_COLUMNS.find(c => c.id !== v)?.id ?? prev[1] : prev[1]]);
                          }}
                          className="w-full px-2 py-1.5 rounded-lg text-sm focus:outline-none"
                          style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        >
                          {PRODUCT_SELECTABLE_COLUMNS.map(({ id, label }) => (
                            <option key={id} value={id}>{label}</option>
                          ))}
                        </select>
                        <label className="block text-xs mt-2" style={{ color: COLORS.textMuted }}>Column 6</label>
                        <select
                          value={selectedProductColumns[1]}
                          onChange={(e) => setSelectedProductColumns(prev => [prev[0], e.target.value])}
                          className="w-full px-2 py-1.5 rounded-lg text-sm focus:outline-none"
                          style={{ background: COLORS.bgBase, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
                        >
                          {PRODUCT_SELECTABLE_COLUMNS.filter(c => c.id !== selectedProductColumns[0]).map(({ id, label }) => (
                            <option key={id} value={id}>{label}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        )}

        {/* Tabs — same data/logic as before, restyled to the mock's underline + count-pill style */}
        <div className="flex gap-1.5 overflow-x-auto mb-4" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
          {[
            // First, and the tab the page opens on: ranked by profit impact from the
            // same task data the Dashboard and Tasks page use, so it cannot disagree
            // with them. No count badge — it is a capped top-N, not a total, and a
            // number here would read as "only N products need fixing".
            { key: 'topProductsToFix', label: 'Top Products to Fix', count: null },
            { key: 'active', label: 'Sellable listings', count: summary.activeProducts || 0 },
            { key: 'optimization', label: 'Optimization', count: null },
            { key: 'withoutAPlus', label: 'Without A+', count: summary.productsWithoutAPlus || 0 },
            { key: 'notTargetedInAds', label: 'Not Targeted to Ads', count: summary.productsNotTargetedInAds || 0 },
            { key: 'nonSellable', label: 'Non-sellable listings', count: (summary.inactiveProducts || 0) + (summary.incompleteProducts || 0) + (summary.zeroAvailabilityProducts || 0) }
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className="flex items-center gap-1.5 px-3.5 py-2.5 text-[13px] font-medium whitespace-nowrap transition-colors"
              style={{
                borderBottom: `2px solid ${activeTab === tab.key ? COLORS.accent : 'transparent'}`,
                color: activeTab === tab.key ? COLORS.textPrimary : COLORS.textSecondary,
              }}
            >
              {tab.label}
              {tab.count != null && (
                <span
                  className="px-1.5 py-0.5 rounded-full text-[11px] font-semibold"
                  style={{ background: COLORS.surfaceElevated, color: COLORS.textSecondary }}
                >
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Top Products to Fix — its own tab rather than a table of products, because
            it answers a different question: not "what do I have" but "where do I
            start". Same task data as the Dashboard and the Tasks page. */}
        {activeTab === 'topProductsToFix' ? (
          <div className="rounded-2xl border" style={{ background: COLORS.surface, borderColor: COLORS.border }}>
            <div className="px-[18px] py-3" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
              <div className="flex items-center gap-2 mb-1">
                <h2 className="m-0 text-[15px] font-semibold" style={{ color: COLORS.textPrimary }}>Top products to fix</h2>
                <button
                  type="button"
                  onClick={() => askQMate?.()}
                  className="flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-full text-xs font-semibold border transition-colors"
                  style={{ background: 'rgba(59,130,246,.12)', borderColor: 'rgba(59,130,246,.35)', color: '#7EA8F8' }}
                  title="Ask QMate about these products"
                >
                  <span className="w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold" style={{ background: COLORS.accent, color: '#061021' }}>Q</span>
                  QMate
                </button>
              </div>
              <p className="m-0 text-[13px]" style={{ color: COLORS.textSecondary }}>
                Ranked by the profit you would gain by fixing each product — across pricing, ads,
                inventory, listing quality and conversion. Click a product to see its open tasks.
              </p>
            </div>
            <div className="p-[18px]">
              <ProductsToFixList
                products={topProducts}
                currency={currency}
                loading={topProductsLoading}
              />
              {topProductsCapital > 0 && (
                <p className="m-0 mt-3 text-[11px]" style={{ color: COLORS.textMuted }}>
                  A further {formatCurrencyWithLocale(topProductsCapital, currency)} is capital locked
                  in unsellable stock — shown per product, but not counted as profit. Amounts marked *
                  include advertising spend attributed by campaign rather than measured per product.
                </p>
              )}
            </div>
          </div>
        ) : (
        <>
        {/* Products Table */}
        <div className="rounded-2xl border relative" style={{ background: COLORS.surface, borderColor: COLORS.border, overflowX: 'hidden', overflowY: 'visible', overflow: 'visible' }}>
          <div className="px-[18px] py-3 text-[13px]" style={{ borderBottom: `1px solid ${COLORS.border}`, color: COLORS.textSecondary }}>
            Click a column header to re-sort. Click a row to see full detail. Click View to open a product's full details.
          </div>
          {showTableSkeleton ? (
            <div className="p-2">
              <SkeletonTableBody rows={10} />
            </div>
          ) : (
          <div className="w-full" style={{ overflowX: 'hidden', overflowY: 'visible', maxWidth: '100%' }}>
            <table className="w-full" style={{ tableLayout: 'fixed', width: '100%', maxWidth: '100%' }}>
              <thead style={{ background: COLORS.surfaceElevated }}>
                <tr>
                  {activeTab === 'optimization' ? (
                    <>
                      <th className="py-2.5" style={{ width: CARET_COL_WIDTH, borderBottom: `1px solid ${COLORS.border}` }}></th>
                      <th className="pl-1 pr-2 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: optimizationFixedWidths.title, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('title')}>Product {sortConfig.key === 'title' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-1.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: optimizationFixedWidths.asin, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('asin')}>ASIN {sortConfig.key === 'asin' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: optimizationFixedWidths.sales, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('sales')}>Sales {sortConfig.key === 'sales' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: chosenColumnWidth, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort(selectedOptimizationColumns[0])}>{OPTIMIZATION_SELECTABLE_COLUMNS.find(c => c.id === selectedOptimizationColumns[0])?.label ?? selectedOptimizationColumns[0]} {sortConfig.key === selectedOptimizationColumns[0] && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: chosenColumnWidth, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort(selectedOptimizationColumns[1])}>{OPTIMIZATION_SELECTABLE_COLUMNS.find(c => c.id === selectedOptimizationColumns[1])?.label ?? selectedOptimizationColumns[1]} {sortConfig.key === selectedOptimizationColumns[1] && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider" style={{ width: optimizationFixedWidths.recommendation, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>Recommendation</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider" style={{ width: optimizationFixedWidths.view, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>View Details</th>
                    </>
                  ) : activeTab === 'nonSellable' ? (
                    <>
                      <th className="py-2.5" style={{ width: CARET_COL_WIDTH, borderBottom: `1px solid ${COLORS.border}` }}></th>
                      <th className="pl-1 pr-2 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '26%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('title')}>Product {sortConfig.key === 'title' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-1.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '10%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('asin')}>ASIN {sortConfig.key === 'asin' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '9%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('status')}>Status {sortConfig.key === 'status' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider" style={{ width: '11%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>Issues</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '11%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('price')}>Price {sortConfig.key === 'price' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '13%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('quantity')}>FBA Stock {sortConfig.key === 'quantity' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider" style={{ width: '10%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>View Details</th>
                    </>
                  ) : activeTab === 'active' ? (
                    <>
                      <th className="py-2.5" style={{ width: CARET_COL_WIDTH, borderBottom: `1px solid ${COLORS.border}` }}></th>
                      <th className="pl-1.5 pr-2 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: productFixedWidths.title, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('title')}>Product {sortConfig.key === 'title' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-1.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: productFixedWidths.asin, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('asin')}>ASIN {sortConfig.key === 'asin' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: productFixedWidths.sales, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('sales')}>Sales {sortConfig.key === 'sales' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: productFixedWidths.issues, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('issueCount')}>Issues {sortConfig.key === 'issueCount' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: chosenColumnWidth, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort(selectedProductColumns[0] === 'reviews' ? 'numRatings' : selectedProductColumns[0] === 'starRating' ? 'starRatings' : selectedProductColumns[0])}>{PRODUCT_SELECTABLE_COLUMNS.find(c => c.id === selectedProductColumns[0])?.label ?? selectedProductColumns[0]} {sortConfig.key === (selectedProductColumns[0] === 'reviews' ? 'numRatings' : selectedProductColumns[0] === 'starRating' ? 'starRatings' : selectedProductColumns[0]) && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: chosenColumnWidth, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort(selectedProductColumns[1] === 'reviews' ? 'numRatings' : selectedProductColumns[1] === 'starRating' ? 'starRatings' : selectedProductColumns[1])}>{PRODUCT_SELECTABLE_COLUMNS.find(c => c.id === selectedProductColumns[1])?.label ?? selectedProductColumns[1]} {sortConfig.key === (selectedProductColumns[1] === 'reviews' ? 'numRatings' : selectedProductColumns[1] === 'starRating' ? 'starRatings' : selectedProductColumns[1]) && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider" style={{ width: productFixedWidths.view, color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>View Details</th>
                    </>
                  ) : (activeTab === 'withoutAPlus' || activeTab === 'notTargetedInAds') ? (
                    <>
                      <th className="py-2.5" style={{ width: CARET_COL_WIDTH, borderBottom: `1px solid ${COLORS.border}` }}></th>
                      <th className="pl-1 pr-2 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '22%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('title')}>Product {sortConfig.key === 'title' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-1.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '9%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('asin')}>ASIN {sortConfig.key === 'asin' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '8%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('status')}>Status {sortConfig.key === 'status' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '10%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('sales')}>Sales {sortConfig.key === 'sales' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '9%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('issueCount')}>Issues {sortConfig.key === 'issueCount' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '9%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('price')}>Price {sortConfig.key === 'price' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider cursor-pointer" style={{ width: '11%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }} onClick={() => handleSort('quantity')}>FBA Stock {sortConfig.key === 'quantity' && (sortConfig.direction === 'asc' ? '↑' : '↓')}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider" style={{ width: '10%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>{activeTab === 'withoutAPlus' ? 'A+' : 'Ads'}</th>
                      <th className="px-2 py-2.5 text-center text-[11px] font-semibold uppercase tracking-wider" style={{ width: '9%', color: COLORS.textMuted, borderBottom: `1px solid ${COLORS.border}` }}>View Details</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252C3A]">
                {displayedProducts.length > 0 ? (
                  displayedProducts.map((product, index) => {
                    const statusBadge = getStatusBadge(product.status);

                    // Optimization tab
                    if (activeTab === 'optimization') {
                      const perf = product.performance || {};
                      const rec = product.primaryRecommendation;
                      const isOpen = expandedRows.has(product.asin);
                      return (
                        <React.Fragment key={`opt-${product.asin}-${index}`}>
                        <tr onClick={() => navigate(`/seller-central-checker/${product.asin}`)} className="border-[#252C3A] hover:bg-[#1A202B] cursor-pointer transition-colors">
                          <td className="py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); toggleExpand(product.asin); }}
                              className="w-6 h-6 rounded flex items-center justify-center transition-colors"
                              style={{ color: COLORS.textMuted }}
                            >
                              <ChevronRight size={14} style={{ transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }} />
                            </button>
                          </td>
                          <td className="pl-1 pr-2 py-3 text-left align-top">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ProductThumb src={product.image} />
                              <div className="min-w-0">
                                <div className="text-[13px] break-words line-clamp-2" style={{ color: COLORS.textPrimary }} title={product.name || product.title}>{product.name || product.title || '—'}</div>
                                <div className="text-xs mt-0.5 break-words" style={{ color: COLORS.textMuted }}>{product.sku || '—'}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-1.5 py-3 text-left align-top">
                            <code className="text-xs font-mono break-all" style={{ color: COLORS.textSecondary }}>{product.asin || '—'}</code>
                          </td>
                          <td className="px-2 py-3 text-center align-top text-[13px] font-semibold" style={{ color: COLORS.textPrimary }}>
                            {perf.sales != null ? formatCurrencyWithLocale(perf.sales, currency, 2) : '—'}
                          </td>
                          <td className="px-2 py-3 text-center align-top text-[13px]" style={{ color: COLORS.textPrimary }}>
                            {selectedOptimizationColumns[0] === 'sessions' && (perf.sessions ?? 0).toLocaleString()}
                            {selectedOptimizationColumns[0] === 'pageViews' && (perf.pageViews ?? 0).toLocaleString()}
                            {selectedOptimizationColumns[0] === 'conversionRate' && `${(perf.conversionRate ?? 0).toFixed(1)}%`}
                            {selectedOptimizationColumns[0] === 'ppcSpend' && (perf.ppcSpend != null ? formatCurrencyWithLocale(perf.ppcSpend, currency, 2) : '—')}
                            {selectedOptimizationColumns[0] === 'acos' && (perf.acos != null ? `${Number(perf.acos).toFixed(1)}%` : '—')}
                          </td>
                          <td className="px-2 py-3 text-center align-top text-[13px]" style={{ color: COLORS.textPrimary }}>
                            {selectedOptimizationColumns[1] === 'sessions' && (perf.sessions ?? 0).toLocaleString()}
                            {selectedOptimizationColumns[1] === 'pageViews' && (perf.pageViews ?? 0).toLocaleString()}
                            {selectedOptimizationColumns[1] === 'conversionRate' && `${(perf.conversionRate ?? 0).toFixed(1)}%`}
                            {selectedOptimizationColumns[1] === 'ppcSpend' && (perf.ppcSpend != null ? formatCurrencyWithLocale(perf.ppcSpend, currency, 2) : '—')}
                            {selectedOptimizationColumns[1] === 'acos' && (perf.acos != null ? `${Number(perf.acos).toFixed(1)}%` : '—')}
                          </td>
                          <td className="px-2 py-3 text-left align-top">
                            {rec?.shortLabel ? (
                              <span className="inline-flex items-center gap-1.5 max-w-full">
                                <span
                                  className="px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap overflow-hidden text-ellipsis"
                                  style={{ background: 'rgba(245,166,35,.14)', color: '#F5A623' }}
                                  title={rec.message}
                                >
                                  {rec.shortLabel}
                                </span>
                                {product.recommendations?.length > 1 && (
                                  <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: COLORS.surfaceElevated, color: COLORS.textMuted }} title={`${product.recommendations.length - 1} more`}>+{product.recommendations.length - 1}</span>
                                )}
                              </span>
                            ) : (
                              <span className="text-xs" style={{ color: COLORS.textMuted }}>—</span>
                            )}
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                              className="px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                              style={{ borderColor: COLORS.border, color: COLORS.textSecondary, background: 'transparent' }}
                            >
                              View
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr>
                            <td colSpan={optimizationTableColCount} className="p-0" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                              <div className="pl-[70px] pr-[18px] py-4" style={{ background: COLORS.bgBase }}>
                                {rec ? (
                                  <>
                                    <div className="text-[13px] leading-relaxed mb-3" style={{ color: COLORS.textSecondary }}>
                                      <span style={{ color: COLORS.textMuted }}>Why we say &ldquo;{rec.shortLabel}&rdquo; — </span>{rec.message}
                                    </div>
                                    {product.recommendations?.length > 1 && (
                                      <div className="space-y-2">
                                        {product.recommendations.slice(1).map((r, i) => (
                                          <div key={i} className="flex items-start gap-2.5 py-2" style={{ borderTop: `1px solid ${COLORS.border}` }}>
                                            <span className="flex-shrink-0 px-2 py-0.5 rounded text-xs font-semibold whitespace-nowrap" style={{ background: 'rgba(245,166,35,.14)', color: '#F5A623' }}>{r.shortLabel}</span>
                                            <span className="flex-1 min-w-0 text-[13px]" style={{ color: COLORS.textSecondary }}>{r.message}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </>
                                ) : (
                                  <div className="flex items-center gap-2 text-sm" style={{ color: '#22C55E' }}>
                                    <CheckCircle size={14} /> No recommendations — this product looks healthy.
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                                  className="mt-3 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                                  style={{ borderColor: COLORS.border, color: COLORS.textPrimary, background: COLORS.surface }}
                                >
                                  Open full analysis →
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    }

                    // Non-Sellable tab (Inactive + Incomplete combined)
                    if (activeTab === 'nonSellable') {
                      const issueCount = product.issues?.length || 0;
                      const statusColor = product.status === 'Inactive' ? '#F87171' : '#F5A623';
                      const isOpen = expandedRows.has(product.asin);
                      const issuesColor = issueCount === 0 ? COLORS.textMuted : (issueCount >= 5 ? '#F87171' : '#F5A623');
                      const issuesBg = issueCount === 0 ? 'rgba(107,116,134,.14)' : (issueCount >= 5 ? 'rgba(239,68,68,.14)' : 'rgba(245,166,35,.14)');
                      return (
                        <React.Fragment key={`${product.asin}-${index}`}>
                        <tr onClick={() => toggleExpand(product.asin)} className="cursor-pointer transition-colors hover:bg-[#1A202B]" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                          <td className="py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); toggleExpand(product.asin); }}
                              className="w-6 h-6 rounded flex items-center justify-center transition-colors"
                              style={{ color: COLORS.textMuted }}
                            >
                              <ChevronRight size={14} style={{ transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }} />
                            </button>
                          </td>
                          <td className="pl-1 pr-2 py-3 text-left align-top">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ProductThumb src={product.image} />
                              <div className="min-w-0">
                                <div className="text-sm font-medium leading-relaxed break-words" style={{ color: COLORS.textPrimary }}>{product.title || '—'}</div>
                                <div className="text-xs mt-0.5 break-words" style={{ color: COLORS.textMuted }}>{product.sku || '—'}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-1.5 py-3 text-left align-top">
                            <code className="text-xs font-mono break-all" style={{ color: COLORS.textSecondary }}>{product.asin || '—'}</code>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span className="text-xs font-medium" style={{ color: statusColor }}>{product.status || '—'}</span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums"
                              style={{ background: issuesBg, color: issuesColor }}
                            >
                              {issueCount === 0 ? 'None' : issueCount}
                            </span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span className="text-xs font-medium whitespace-nowrap" style={{ color: COLORS.textPrimary }}>{product.price ? formatCurrencyWithLocale(parseFloat(product.price), currency, 2) : '—'}</span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <AmazonFbaInventoryCell
                              fbaInventory={product.fbaInventory}
                              fallbackQuantity={product.quantity}
                            />
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                              className="px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                              style={{ borderColor: COLORS.border, color: COLORS.textSecondary, background: 'transparent' }}
                            >
                              View
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr>
                            <td colSpan={nonSellableTableColCount} className="p-0" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                              <div className="pl-[70px] pr-[18px] py-4" style={{ background: COLORS.bgBase }}>
                                {issueCount > 0 ? (
                                  <div className="space-y-2">
                                    {product.issues.map((issue, issueIndex) => {
                                      const { hasHTML, processedHTML } = processIssueHTML(issue);
                                      return (
                                        <div key={issueIndex} className="flex items-start gap-2.5 py-2" style={{ borderTop: issueIndex > 0 ? `1px solid ${COLORS.border}` : 'none' }}>
                                          <AlertTriangle size={14} style={{ color: '#F5A623' }} className="flex-shrink-0 mt-0.5" />
                                          <div className="flex-1 min-w-0">
                                            <FormattedIssueText text={issue} hasHTML={hasHTML} processedHTML={processedHTML} />
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-2 text-sm" style={{ color: '#22C55E' }}>
                                    <CheckCircle size={14} /> No open issues recorded for this product.
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                                  className="mt-3 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                                  style={{ borderColor: COLORS.border, color: COLORS.textPrimary, background: COLORS.surface }}
                                >
                                  Open full analysis →
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    }

                    // Active tab (no A+/Ads columns)
                    if (activeTab === 'active') {
                      const issueCount = product.issueCount || 0;
                      const badge = getIssuesBadge(issueCount);
                      const renderProductChosenCell = (colId) => {
                        if (colId === 'price') return <span className="text-xs font-medium whitespace-nowrap" style={{ color: COLORS.textPrimary }}>{product.price ? formatCurrencyWithLocale(parseFloat(product.price), currency, 2) : '—'}</span>;
                        if (colId === 'quantity') {
                          return (
                            <AmazonFbaInventoryCell
                              fbaInventory={product.fbaInventory}
                              fallbackQuantity={product.quantity}
                            />
                          );
                        }
                        if (colId === 'video') return product.hasVideo ? <Check size={16} style={{ color: '#22C55E' }} className="font-bold mx-auto" strokeWidth={3} /> : <X size={16} style={{ color: '#EF4444' }} className="font-bold mx-auto" strokeWidth={3} />;
                        if (colId === 'b2b') return product.has_b2b_pricing ? <Check size={16} style={{ color: '#22C55E' }} className="font-bold mx-auto" strokeWidth={3} /> : <X size={16} style={{ color: '#EF4444' }} className="font-bold mx-auto" strokeWidth={3} />;
                        if (colId === 'reviews') return <span className="text-xs whitespace-nowrap" style={{ color: COLORS.textMuted }}>{product.numRatings ? parseInt(product.numRatings).toLocaleString() : '0'}</span>;
                        if (colId === 'starRating') return <span className="text-xs whitespace-nowrap" style={{ color: COLORS.textPrimary }}>{product.starRatings != null && product.starRatings !== '' ? `${typeof product.starRatings === 'number' ? product.starRatings.toFixed(1) : String(product.starRatings)} ⭐` : '—'}</span>;
                        return '—';
                      };
                      const isOpen = expandedRows.has(product.asin);
                      const realIssues = Array.isArray(product.issues) ? product.issues : [];
                      return (
                        <React.Fragment key={`${product.asin}-${index}`}>
                        <tr onClick={() => toggleExpand(product.asin)} className="cursor-pointer transition-colors hover:bg-[#1A202B]" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                          <td className="py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); toggleExpand(product.asin); }}
                              className="w-6 h-6 rounded flex items-center justify-center transition-colors"
                              style={{ color: COLORS.textMuted }}
                            >
                              <ChevronRight size={14} style={{ transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }} />
                            </button>
                          </td>
                          <td className="pl-1.5 pr-2 py-3 text-left align-top">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ProductThumb src={product.image} />
                              <div className="min-w-0">
                                <div className="text-[13px] break-words line-clamp-2" style={{ color: COLORS.textPrimary }} title={product.title}>{product.title || '—'}</div>
                                <div className="text-xs mt-0.5 break-words" style={{ color: COLORS.textMuted }}>{product.sku || '—'}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-1.5 py-3 text-left align-top">
                            <code className="text-xs font-mono break-all" style={{ color: COLORS.textSecondary }}>{product.asin || '—'}</code>
                          </td>
                          <td className="px-2 py-3 text-center align-top text-xs font-semibold" style={{ color: COLORS.textPrimary }}>
                            {product.sales != null ? formatCurrencyWithLocale(product.sales, currency, 2) : '—'}
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums"
                              style={issueCount > 0
                                ? { background: 'rgba(239,68,68,.14)', color: '#F87171' }
                                : { background: 'rgba(34,197,94,.14)', color: '#22C55E' }}
                            >
                              {badge.text}
                            </span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">{renderProductChosenCell(selectedProductColumns[0])}</td>
                          <td className="px-2 py-3 text-center align-top">{renderProductChosenCell(selectedProductColumns[1])}</td>
                          <td className="px-2 py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                              className="px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                              style={{ borderColor: COLORS.border, color: COLORS.textSecondary, background: 'transparent' }}
                            >
                              View
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr>
                            <td colSpan={productTableColCount} className="p-0" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                              <div className="pl-[70px] pr-[18px] py-4" style={{ background: COLORS.bgBase }}>
                                {realIssues.length > 0 ? (
                                  <div className="space-y-2">
                                    {realIssues.slice(0, 4).map((issue, issueIndex) => {
                                      const sepIdx = issue.indexOf(': ');
                                      const category = sepIdx > -1 ? issue.slice(0, sepIdx) : null;
                                      const detail = sepIdx > -1 ? issue.slice(sepIdx + 2) : issue;
                                      return (
                                        <div key={issueIndex} className="flex items-center gap-2.5 py-2" style={{ borderTop: issueIndex > 0 ? `1px solid ${COLORS.border}` : 'none' }}>
                                          {category ? (
                                            <span className="flex-shrink-0 px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap" style={{ background: 'rgba(245,166,35,.14)', color: '#F5A623' }}>{category}</span>
                                          ) : (
                                            <AlertTriangle size={14} style={{ color: '#F5A623' }} className="flex-shrink-0" />
                                          )}
                                          <span className="flex-1 min-w-0 text-sm font-medium" style={{ color: COLORS.textPrimary }}>{detail}</span>
                                          <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                                            className="flex-shrink-0 text-xs font-medium bg-transparent border-0 p-0 cursor-pointer"
                                            style={{ color: COLORS.accent }}
                                          >
                                            Open task →
                                          </button>
                                        </div>
                                      );
                                    })}
                                    {realIssues.length > 4 && (() => {
                                      const remaining = realIssues.slice(4);
                                      const remainingCats = [...new Set(remaining.map(i => {
                                        const idx = i.indexOf(': ');
                                        return idx > -1 ? i.slice(0, idx) : null;
                                      }).filter(Boolean))];
                                      return (
                                        <div className="pt-2 text-xs" style={{ borderTop: `1px solid ${COLORS.border}`, color: COLORS.textMuted }}>
                                          + {remaining.length} more{remainingCats.length > 0 ? ` in ${remainingCats.join(', ')}` : ''}
                                        </div>
                                      );
                                    })()}
                                  </div>
                                ) : issueCount > 0 ? (
                                  <div className="flex items-start gap-2.5 text-sm" style={{ color: COLORS.textSecondary }}>
                                    <AlertTriangle size={14} style={{ color: '#F5A623' }} className="flex-shrink-0 mt-0.5" />
                                    <span>This product has {issueCount} issue{issueCount === 1 ? '' : 's'} recorded, but the detailed breakdown isn&rsquo;t available in this quick view. Click &ldquo;Open full analysis&rdquo; below to see the full list.</span>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-2 text-sm" style={{ color: '#22C55E' }}>
                                    <CheckCircle size={14} /> No open issues recorded for this product.
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                                  className="mt-3 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                                  style={{ borderColor: COLORS.border, color: COLORS.textPrimary, background: COLORS.surface }}
                                >
                                  Open full analysis →
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    }

                    // Without A+ and Not Targeted to Ads tabs
                    if (activeTab === 'withoutAPlus' || activeTab === 'notTargetedInAds') {
                      const isOpen = expandedRows.has(product.asin);
                      const realIssues = Array.isArray(product.issues) ? product.issues : [];
                      const issueCount = product.issueCount || 0;
                      const badge = getIssuesBadge(issueCount);
                      return (
                        <React.Fragment key={`${product.asin}-${index}`}>
                        <tr onClick={() => toggleExpand(product.asin)} className="cursor-pointer transition-colors hover:bg-[#1A202B]" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                          <td className="py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); toggleExpand(product.asin); }}
                              className="w-6 h-6 rounded flex items-center justify-center transition-colors"
                              style={{ color: COLORS.textMuted }}
                            >
                              <ChevronRight size={14} style={{ transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }} />
                            </button>
                          </td>
                          <td className="pl-1 pr-2 py-3 text-left align-top">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ProductThumb src={product.image} />
                              <div className="min-w-0">
                                <div className="text-[13px] break-words line-clamp-2" style={{ color: COLORS.textPrimary }} title={product.title}>{product.title || '—'}</div>
                                <div className="text-xs mt-0.5 break-words" style={{ color: COLORS.textMuted }}>{product.sku || '—'}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-1.5 py-3 text-left align-top">
                            <code className="text-xs font-mono break-all" style={{ color: COLORS.textSecondary }}>{product.asin || '—'}</code>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span className="text-xs font-medium" style={{ color: product.status === 'Active' ? COLORS.textPrimary : COLORS.textMuted }}>{product.status || '—'}</span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span className="text-xs font-semibold whitespace-nowrap" style={{ color: COLORS.textPrimary }}>{product.sales != null ? formatCurrencyWithLocale(product.sales, currency, 2) : '—'}</span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums"
                              style={issueCount > 0
                                ? { background: 'rgba(239,68,68,.14)', color: '#F87171' }
                                : { background: 'rgba(34,197,94,.14)', color: '#22C55E' }}
                            >
                              {badge.text}
                            </span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <span className="text-xs font-medium whitespace-nowrap" style={{ color: COLORS.textPrimary }}>{product.price ? formatCurrencyWithLocale(parseFloat(product.price), currency, 2) : '—'}</span>
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <AmazonFbaInventoryCell
                              fbaInventory={product.fbaInventory}
                              fallbackQuantity={product.quantity}
                            />
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            {activeTab === 'withoutAPlus' ? (
                              product.hasAPlus ? <Check size={16} style={{ color: '#22C55E' }} className="font-bold mx-auto" strokeWidth={3} /> : <X size={16} style={{ color: '#EF4444' }} className="font-bold mx-auto" strokeWidth={3} />
                            ) : (
                              product.isTargetedInAds ? <Check size={16} style={{ color: '#22C55E' }} className="font-bold mx-auto" strokeWidth={3} /> : <X size={16} style={{ color: '#EF4444' }} className="font-bold mx-auto" strokeWidth={3} />
                            )}
                          </td>
                          <td className="px-2 py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                              className="px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                              style={{ borderColor: COLORS.border, color: COLORS.textSecondary, background: 'transparent' }}
                            >
                              View
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr>
                            <td colSpan={withoutAPlusTableColCount} className="p-0" style={{ borderBottom: `1px solid ${COLORS.border}` }}>
                              <div className="pl-[70px] pr-[18px] py-4" style={{ background: COLORS.bgBase }}>
                                {realIssues.length > 0 ? (
                                  <div className="space-y-2">
                                    {realIssues.slice(0, 4).map((issue, issueIndex) => {
                                      const sepIdx = issue.indexOf(': ');
                                      const category = sepIdx > -1 ? issue.slice(0, sepIdx) : null;
                                      const detail = sepIdx > -1 ? issue.slice(sepIdx + 2) : issue;
                                      return (
                                        <div key={issueIndex} className="flex items-center gap-2.5 py-2" style={{ borderTop: issueIndex > 0 ? `1px solid ${COLORS.border}` : 'none' }}>
                                          {category ? (
                                            <span className="flex-shrink-0 px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap" style={{ background: 'rgba(245,166,35,.14)', color: '#F5A623' }}>{category}</span>
                                          ) : (
                                            <AlertTriangle size={14} style={{ color: '#F5A623' }} className="flex-shrink-0" />
                                          )}
                                          <span className="flex-1 min-w-0 text-sm font-medium" style={{ color: COLORS.textPrimary }}>{detail}</span>
                                          <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                                            className="flex-shrink-0 text-xs font-medium bg-transparent border-0 p-0 cursor-pointer"
                                            style={{ color: COLORS.accent }}
                                          >
                                            Open task →
                                          </button>
                                        </div>
                                      );
                                    })}
                                    {realIssues.length > 4 && (() => {
                                      const remaining = realIssues.slice(4);
                                      const remainingCats = [...new Set(remaining.map(i => {
                                        const idx = i.indexOf(': ');
                                        return idx > -1 ? i.slice(0, idx) : null;
                                      }).filter(Boolean))];
                                      return (
                                        <div className="pt-2 text-xs" style={{ borderTop: `1px solid ${COLORS.border}`, color: COLORS.textMuted }}>
                                          + {remaining.length} more{remainingCats.length > 0 ? ` in ${remainingCats.join(', ')}` : ''}
                                        </div>
                                      );
                                    })()}
                                  </div>
                                ) : issueCount > 0 ? (
                                  <div className="flex items-start gap-2.5 text-sm" style={{ color: COLORS.textSecondary }}>
                                    <AlertTriangle size={14} style={{ color: '#F5A623' }} className="flex-shrink-0 mt-0.5" />
                                    <span>This product has {issueCount} issue{issueCount === 1 ? '' : 's'} recorded, but the detailed breakdown isn&rsquo;t available in this quick view. Click &ldquo;Open full analysis&rdquo; below to see the full list.</span>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-2 text-sm" style={{ color: '#22C55E' }}>
                                    <CheckCircle size={14} /> No open issues recorded for this product.
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); navigate(`/seller-central-checker/${product.asin}`); }}
                                  className="mt-3 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors"
                                  style={{ borderColor: COLORS.border, color: COLORS.textPrimary, background: COLORS.surface }}
                                >
                                  Open full analysis →
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    }

                    return null;
                  })
                ) : (
                  <tr>
                    <td colSpan={activeTab === 'optimization' ? optimizationTableColCount : activeTab === 'nonSellable' ? nonSellableTableColCount : (activeTab === 'withoutAPlus' || activeTab === 'notTargetedInAds') ? withoutAPlusTableColCount : productTableColCount} className="px-4 py-12 text-center text-[15px] font-semibold" style={{ color: COLORS.textPrimary }}>
                      {activeTab === 'optimization'
                        ? (optimizationProducts.length === 0 ? 'No optimization data yet. Data loads when you open this tab.' : 'No products match your current filters.')
                        : (products.length === 0 ? 'No products found. Please ensure your account is connected and data is synced.' : 'No products match your current filters.')}
                    </td>
                  </tr>
                )}

                {loadingMore && displayedProducts.length > 0 && activeTab !== 'optimization' && (
                  <tr>
                    <td colSpan={activeTab === 'nonSellable' ? nonSellableTableColCount : (activeTab === 'withoutAPlus' || activeTab === 'notTargetedInAds') ? withoutAPlusTableColCount : productTableColCount} className="px-4 py-8 text-center" style={{ background: COLORS.surfaceElevated }}>
                      <div className="flex items-center justify-center gap-3">
                        <div className="w-5 h-5 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: COLORS.accent, borderTopColor: 'transparent' }}></div>
                        <span className="text-sm" style={{ color: COLORS.textMuted }}>Loading more products...</span>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}

          {activeTab !== 'optimization' && hasMoreFromBackend && !loadingMore && (
            <div className="px-4 py-3 flex items-center justify-center gap-3" style={{ borderTop: `1px solid ${COLORS.border}`, background: COLORS.surfaceElevated }}>
              <button onClick={handleLoadMoreFromBackend} disabled={loadingMore} className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed" style={{ background: COLORS.accent, color: '#061021' }}>
                Load More
                <ChevronDown size={16} />
              </button>
            </div>
          )}
          {activeTab === 'optimization' && displayedProducts.length > 0 && (hasMoreOptimizationClientSide || hasMoreOptimizationFromBackend) && (
            <div className="px-4 py-3 flex items-center justify-center gap-3" style={{ borderTop: `1px solid ${COLORS.border}`, background: COLORS.surfaceElevated }}>
              {hasMoreOptimizationClientSide ? (
                <button type="button" onClick={loadMoreOptimization} className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors" style={{ background: COLORS.accent, color: '#061021' }}>
                  Load More
                  <ChevronDown size={16} />
                </button>
              ) : hasMoreOptimizationFromBackend && !loadingMore ? (
                <button type="button" onClick={handleLoadMoreFromBackend} disabled={loadingMore} className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed" style={{ background: COLORS.accent, color: '#061021' }}>
                  Load More
                  <ChevronDown size={16} />
                </button>
              ) : null}
            </div>
          )}
        </div>
        </>
        )}
      </div>
    </div>
  );
};

export default YourProducts;
