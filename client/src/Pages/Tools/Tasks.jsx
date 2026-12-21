import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useSelector, useDispatch } from 'react-redux';
import { useSearchParams } from 'react-router-dom';
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Search,
  Download,
  RefreshCw,
  ChevronRight,
  Info
} from 'lucide-react';
import { fetchTaskOverview, fetchTaskRows, updateTaskStatus, toggleTaskStatusLocal, taskFilterParams, selectOpenTasksCount, PAGE_SIZE } from '../../redux/slices/TasksSlice.js';
import { TasksPageSkeleton } from '../../Components/Skeleton/PageSkeletons.jsx';
import { COLORS, TabPills } from '../../Components/Shared/index.js';

import { formatCurrencyWithLocale } from '../../utils/currencyUtils.js';
import {
  BUCKET,
  BUCKET_ORDER,
  BUCKET_LABELS,
  BUCKET_SUBTITLES,
  formatEffort,
  groupKeyForTask,
  indexGroups
} from '../../utils/taskBuckets.js';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'
import FixItPackagesModal from '../../Components/Tasks/FixItPackagesModal.jsx';
import FixItUrgencyCard from '../../Components/Tasks/FixItUrgencyCard.jsx';
import EsfAccessReminder from '../../Components/Tasks/EsfAccessReminder.jsx';
import FixItSubscriptionCard, { useFixItSubscriptions, inMarketplace, marketplaceLabel } from '../../Components/Tasks/FixItSubscriptionCard.jsx';
import { FIX_IT_PACKAGES } from '../../utils/featureFlags.js';
import RemovalReceiptModal from '../../Components/Tasks/RemovalReceiptModal.jsx';
import ApproveChangeModal from '../../Components/Tasks/ApproveChangeModal.jsx';
import BulkApproveModal from '../../Components/Tasks/BulkApproveModal.jsx';
import axiosInstance from '../../config/axios.config.js';
import { summarizeUrgencyFromTotals } from '../../utils/taskUrgency.js';
import { moneyKindLabel } from '../../utils/taskMoneyKind.js';
import { trackEvent } from '../../utils/analytics.js';
import { openRefunzo, REFUNZO_PITCH } from '../../utils/refunzoLink.js';
import { AMAZON_CONNECTION_PATH } from '../../utils/reimbursementWindow.js';
import stripeService from '../../services/stripeService.js';
import useProductNames from '../../hooks/useProductNames.js';
import useBackgroundExport from '../../hooks/useBackgroundExport.js';
import BackgroundExportDialog from '../../Components/Exports/BackgroundExportDialog.jsx';
import { displayProductName, isPlaceholderName } from '../../utils/productName.js';

// tasks-logics.xlsx priority labels. Word + colour, never colour alone.
// Bid Bison's raised dashed box (info notes, product line, filters).
const DASHED_BOX = { border: '1px dashed #3A4352', borderRadius: 7.2, background: COLORS.surfaceElevated };

const PRIORITY_BADGE = {
  P1: { label: 'Urgent', fg: COLORS.fix, bg: 'rgba(229, 72, 77,.14)', title: 'Fix now: account, money with a deadline, or sales stopped' },
  P2: { label: 'High', fg: COLORS.watch, bg: 'rgba(247, 144, 9,.14)', title: 'Fix this week: losing sales or at risk' },
  P3: { label: 'Medium', fg: COLORS.accent, bg: 'rgba(229, 72, 77,.14)', title: 'Worth fixing: costs money or performance' },
  P4: { label: 'Low', fg: COLORS.textMuted, bg: 'rgba(111, 120, 135,.14)', title: 'Polish when you have time' },
};

// Helper function to escape special regex characters in currency symbol
const escapeRegex = (str) => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

// Category pills, in this order.
// Category names as the seller reads them: "Ranking", "Sponsored Ads". The data carries them as
// keys or lower-case words ('sponsoredAds', 'account health'); `account` is the Account Health tasks.
const CATEGORY_LABELS = { account: 'Account Health', sponsoredAds: 'Sponsored Ads' };
const categoryLabel = (category) => CATEGORY_LABELS[category]
  || String(category || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase());

const CATEGORY_ORDER = ['ranking', 'conversion', 'inventory', 'profitability', 'sponsoredAds', 'account'];

// Tasks are grouped by what's worth doing, not by which category they came from.
// Ordering/capping lives in utils/taskBuckets.js; the effort and impact data it
// sorts on is computed server-side by TaskPrioritizationService.

// Common currency symbols to detect in messages
// Order matters: longer symbols first to avoid partial matches (e.g., "C$" before "$")
const CURRENCY_SYMBOLS = ['C$', 'A$', 'S$', 'R$', 'MX$', 'E£', 'AED', 'SAR', 'د.إ', '﷼', '$', '€', '£', '¥', '₹', '₺', 'kr', 'zł'];

// Helper function to detect and convert currency in a message
const convertCurrencyInMessage = (message, targetCurrency = '$') => {
  if (!message) return message;
  
  let convertedMessage = message;
  
  // Replace each currency symbol with the target currency
  // Process longer symbols first to avoid partial matches
  CURRENCY_SYMBOLS.forEach(originalSymbol => {
    if (originalSymbol === targetCurrency) return; // Skip if already the target currency
    
    const escapedSymbol = escapeRegex(originalSymbol);
    
    // Pattern to match: currency symbol + optional negative + number (with commas/decimals)
    // Examples: $123.45, -$123.45, $1,234.56, €100, £50.00, C$100.00
    const pattern = new RegExp(`${escapedSymbol}(-?[\\d,.]+)`, 'g');
    
    convertedMessage = convertedMessage.replace(pattern, (match, numberPart) => {
      // Keep the number part, just replace the currency symbol
      return `${targetCurrency}${numberPart}`;
    });
  });
  
  return convertedMessage;
};

// Helper function to format messages with important details highlighted on separate line
const formatMessageWithHighlight = (message, currency = '$') => {
  if (!message) return { mainText: '', highlightedText: '' };
  
  // First, convert any currency in the message to the target currency
  const convertedMessage = convertCurrencyInMessage(message, currency);
  
  // Escape currency symbol for use in regex
  const escapedCurrency = escapeRegex(currency);
  
  // Patterns to extract and highlight on a separate line
  // These patterns match the exact formats from the backend
  const patterns = [
    // Ranking - Restricted words patterns (exact backend formats)
    /^(.*?)(The Characters used are:\s*.+)$/i,  // Title - restricted words
    /^(.*?)(The characters which are used:\s*.+)$/i,  // Title - special characters
    /^(.*?)(The words Used are:\s*.+)$/,  // Bullet Points - restricted words (case sensitive 'Used')
    /^(.*?)(The words used are:\s*.+)$/i,  // Description - restricted words
    /^(.*?)(The special characters used are:\s*.+)$/i,  // Bullet Points & Description - special characters
    
    // Inventory patterns - units available
    /^(.*?)(Only \d+ units available.*)$/i,
    /^(.*?)(Currently \d+ units available.*)$/i,
    /^(.*?)(\d+ units available.*)$/i,
    
    // Inventory - Stranded reason
    /^(.*?)(Reason:\s*.+)$/i,
    
    // Inventory - Inbound non-compliance problem
    /^(.*?)(Problem:\s*.+)$/i,
    
    // Buy Box patterns
    /^(.*?)(With \d+ page views.+)$/i,
    
    // Amazon recommends pattern
    /^(.*?)(Amazon recommends replenishing \d+ units.*)$/i,
    
    // Unfulfillable inventory quantity
    /^(.*?)(Unfulfillable Quantity:\s*\d+\s*units)$/i,
    
    // Profitability patterns - using dynamic currency (after conversion)
    new RegExp(`^(.*?)(Revenue:\\s*${escapedCurrency}[\\d,.]+.*)$`, 'i'),
    new RegExp(`^(.*?)(Net Profit:\\s*-?${escapedCurrency}[\\d,.]+.*)$`, 'i'),
    new RegExp(`^(.*?)(Total Costs:\\s*${escapedCurrency}[\\d,.]+.*)$`, 'i'),
    
    // PPC/Sponsored Ads patterns - match complete parenthetical expressions first (most specific)
    new RegExp(`^(.*?)(\\([^)]*Spend:\\s*${escapedCurrency}[\\d,.]+[^)]*\\))`, 'i'),  // Match complete (Spend: ...) with brackets
    new RegExp(`^(.*?)(\\([^)]*Sales:\\s*${escapedCurrency}[\\d,.]+[^)]*\\))`, 'i'),  // Match complete (Sales: ...) with brackets
    /^(.*?)(\([^)]*ACOS:\s*[\d.]+%[^)]*\))/i,  // Match complete (ACOS: ...) with brackets
    new RegExp(`^(.*?)(\\([^)]*Spend:\\s*${escapedCurrency}[\\d,.]+[^)]*Sales:\\s*${escapedCurrency}[\\d,.]+[^)]*\\))`, 'i'),  // Match (Spend: ... Sales: ...) together
    new RegExp(`^(.*?)(Spend:\\s*${escapedCurrency}[\\d,.]+(?:\\s*,\\s*Sales:\\s*${escapedCurrency}[\\d,.]+)?[^.)]*)`, 'i'),  // Fallback for Spend without brackets (stop at period or closing paren)
    new RegExp(`^(.*?)(Sales:\\s*${escapedCurrency}[\\d,.]+[^.)]*)`, 'i'),  // Fallback for Sales without brackets
    /^(.*?)(ACOS:\s*[\d.]+%[^.(]*)/i,  // Fallback for ACOS without brackets (stop before opening paren or period)
    /^(.*?)(\d+ clicks from \d+ impressions.*)$/i,
  ];
  
  for (const pattern of patterns) {
    const match = convertedMessage.match(pattern);
    if (match && match[2]) {
      return {
        mainText: match[1].trim(),
        highlightedText: match[2].trim()
      };
    }
  }
  
  return { mainText: convertedMessage, highlightedText: '' };
};

// Component to render message with highlighted part
const FormattedMessage = ({ message, errorCategory, currency }) => {
  const { mainText, highlightedText } = formatMessageWithHighlight(message, currency);
  
  // Don't make bold for profitability and sponsored ads errors
  const shouldBold = errorCategory?.toLowerCase() !== 'profitability' && 
                     errorCategory?.toLowerCase() !== 'sponsoredads' &&
                     errorCategory?.toLowerCase() !== 'sponsored ads';
  
  return (
    <>
      {mainText && <span style={{ color: COLORS.textPrimary }}>{mainText}</span>}
      {highlightedText && (
        <>
          <br />
          {shouldBold ? (
            <strong className="mt-1 block" style={{ color: COLORS.textPrimary }}>{highlightedText}</strong>
          ) : (
            <span className="mt-1 block" style={{ color: COLORS.textPrimary }}>{highlightedText}</span>
          )}
        </>
      )}
    </>
  );
};

// Helper function to format "How to Solve" text with numbered points on separate lines
const formatHowToSolve = (text) => {
  if (!text) return [];
  
  // Check if text contains numbered points pattern (e.g., "1) ", "2) ", etc.)
  if (!text.match(/\d+\)\s+/)) {
    // No numbered points, return as single item
    return [text];
  }
  
  // Split on pattern: number followed by ") " (with optional space before)
  // Use positive lookahead to keep the delimiter
  const parts = text.split(/(?=\d+\)\s+)/);
  
  const formatted = [];
  
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed) {
      formatted.push(trimmed);
    }
  }
  
  return formatted.length > 0 ? formatted : [text];
};

// Component to render "How to Solve" with numbered points on separate lines
const FormattedHowToSolve = ({ text }) => {
  const formattedPoints = formatHowToSolve(text);
  
  return (
    <div className="space-y-1">
      {formattedPoints.map((point, index) => (
        <div key={index} className="whitespace-normal">
          {point}
        </div>
      ))}
    </div>
  );
};

export default function Tasks() {
  const dispatch = useDispatch();
  const [searchQuery, setSearchQuery] = useState('');
  const [showFixIt, setShowFixIt] = useState(false);
  const [fixItPurchasing, setFixItPurchasing] = useState(false);
  // The seller's monthly Fix it subscriptions (each package once per marketplace): this
  // marketplace's are managed here.
  const { subscriptions: fixItSubscriptions, replace: replaceFixItSubscription, refresh: refreshFixItSubscriptions } = useFixItSubscriptions();
  // Which packages this marketplace can still buy (the server decides; the modal follows).
  const [fixItAvailability, setFixItAvailability] = useState(null);
  const [fixItError, setFixItError] = useState('');
  // The task whose "approve this change on Amazon" dialog is open.
  const [approveTask, setApproveTask] = useState(null);
  // Several selected ad changes approved together.
  const [bulkApproveTasks, setBulkApproveTasks] = useState(null);
  // The removal_confirm_receipt task whose "Confirm what arrived" form is open.
  const [receiptTaskId, setReceiptTaskId] = useState(null);
  // Replenishment lead time for this marketplace (server default 45 days when unset).
  const [leadTime, setLeadTime] = useState(null); // { days, defaultDays }
  const [leadTimeEditing, setLeadTimeEditing] = useState(false);
  const [leadTimeInput, setLeadTimeInput] = useState('');
  const [leadTimeNote, setLeadTimeNote] = useState(null);
  const saveLeadTime = async () => {
    const days = leadTimeInput.trim() === '' ? null : Number(leadTimeInput);
    if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 365)) {
      setLeadTimeNote({ ok: false, text: 'Enter a whole number of days from 1 to 365.' });
      return;
    }
    try {
      await axiosInstance.put('/api/pagewise/inventory/lead-time', { days }, { withCredentials: true });
      setLeadTime((lt) => ({ ...(lt || {}), days }));
      setLeadTimeEditing(false);
      setLeadTimeNote({ ok: true, text: 'Saved. Replenishment tasks use it from the next data refresh.' });
      trackEvent('lead_time_set', { days: days ?? 'default' });
    } catch (err) {
      setLeadTimeNote({ ok: false, text: err.response?.data?.message || 'Could not save. Please try again.' });
    }
  };
  // detail_page_changed: the seller says the change was theirs.
  const [mineSaving, setMineSaving] = useState(null);
  const markChangeAsMine = async (item) => {
    setMineSaving(item.taskId);
    try {
      await axiosInstance.post('/api/pagewise/tasks/listing-changes/confirm', { taskId: item.taskId }, { withCredentials: true });
      trackEvent('listing_change_confirm_mine');
      if (!completedTasks.has(item.taskId)) dispatch(toggleTaskStatusLocal({ taskId: item.taskId }));
    } catch (err) {
      setResellerNotes((n) => ({ ...n, [item.taskId]: { ok: false, text: err.response?.data?.message || 'Could not save. Please try again.' } }));
    } finally {
      setMineSaving(null);
    }
  };
  // new_seller_on_brand tasks: which one is saving, and per-task messages.
  const [resellerSaving, setResellerSaving] = useState(null);
  const [resellerNotes, setResellerNotes] = useState({});

  // "These are my authorised resellers": whitelist the task's new seller IDs, so they
  // are never flagged again on this marketplace, and tick the task off.
  const markAuthorisedResellers = async (item) => {
    const sellerIds = item.renderData?.sellerIds || [];
    if (sellerIds.length === 0) return;
    const ok = window.confirm(
      `Mark ${sellerIds.length === 1 ? `seller ${sellerIds[0]}` : `sellers ${sellerIds.join(', ')}`} as authorised to sell your products? ` +
      'You will not be warned about them again on this marketplace.'
    );
    if (!ok) return;
    setResellerSaving(item.taskId);
    try {
      await axiosInstance.post('/api/authorized-resellers', { sellerIds }, { withCredentials: true });
      setResellerNotes((n) => ({ ...n, [item.taskId]: { ok: true, text: 'Saved as authorised. They will not be flagged again.' } }));
      trackEvent('authorized_resellers_add', { count: sellerIds.length });
      if (!completedTasks.has(item.taskId)) dispatch(updateTaskStatus({ taskId: item.taskId, status: 'completed' }));
    } catch (err) {
      setResellerNotes((n) => ({ ...n, [item.taskId]: { ok: false, text: err.response?.data?.message || 'Could not save. Please try again.' } }));
    } finally {
      setResellerSaving(null);
    }
  };
  // Deep-link support: the Dashboard's "Top things to fix" links here with
  // ?category=&type= so a seller lands on the individual rows that make up the
  // figure they just clicked, instead of the unfiltered list.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedCategory = searchParams.get('category');
  const linkedType = searchParams.get('type');
  // Set when arriving from a "top products to fix" row — shows just that product's issues.
  const linkedAsin = searchParams.get('asin');

  const [filterCategory, setFilterCategory] = useState(linkedCategory || 'all');
  const [filterType, setFilterType] = useState(linkedType || null);
  const [filterAsin, setFilterAsin] = useState(linkedAsin || null);
  // Arrived from the Dashboard's Fees at Risk card (?highlight=fees): show and highlight the tasks that
  // make up that figure. The server matches them against the same figure the card shows.
  const [highlightFees, setHighlightFees] = useState(searchParams.get('highlight') === 'fees');
  // Opens on the pending tasks, the number the sidebar badge shows; All / Completed are one click away
  // (or arrive with ?status=all / ?status=completed).
  const [filterStatus, setFilterStatus] = useState(() => (['all', 'completed'].includes(searchParams.get('status')) ? searchParams.get('status') : 'pending'));
  // The search goes to the server once typing pauses.
  const [debouncedQuery, setDebouncedQuery] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 300);
    return () => clearTimeout(id);
  }, [searchQuery]);
  const [selectedTaskIds, setSelectedTaskIds] = useState(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState({
    [BUCKET.HIGH_IMPACT]: true,
    [BUCKET.QUICK_WINS]: true,
    // open when arriving from the Fees at Risk card, so the highlighted tasks are never hidden in a collapsed section
    [BUCKET.EVERYTHING_ELSE]: searchParams.get('highlight') === 'fees'
  });
  const [groupDisplayLimits, setGroupDisplayLimits] = useState({
    [BUCKET.HIGH_IMPACT]: 10,
    [BUCKET.QUICK_WINS]: 10,
    [BUCKET.EVERYTHING_ELSE]: 10
  });
  const GROUP_PAGE_SIZE = 10;

  // The Tasks page a page at a time (server TaskPageService): the overview for the current
  // filters, and the rows of Everything else loaded so far. The page used to download every
  // task (43 MB and 34 s on a 92k-task account) to show 6 + 6 + 10 rows.
  const page = useSelector(state => state.tasks?.page) || {};
  const overview = page.overview || null;
  const taskRenewalDate = overview?.taskRenewalDate || null;
  const lastReconciledAt = overview?.lastReconciledAt || null;
  const accountHealth = overview?.accountHealth || null;
  const error = page.error;
  // Issue-type aggregates, identical to what the Dashboard's "Top things to fix"
  // reports — used to show a task's standing inside that same figure.
  const taskGroups = useMemo(() => overview?.groups || [], [overview]);
  const financialSummary = overview?.financialSummary || null;
  const selectedMarketplaceForKey = useSelector(state => state.marketplace?.selected);

  // Get user data from Redux store
  const userData = useSelector(state => state.Auth?.user);
  // The open tasks: the same count the sidebar badge shows.
  const openTasksCount = useSelector(selectOpenTasksCount);

  // Get currency from Redux store
  const currency = useSelector(state => state.currency?.currency) || '$';

  const filters = useMemo(() => ({
    status: filterStatus,
    category: filterCategory,
    type: filterType,
    asin: filterAsin,
    q: debouncedQuery,
    highlightFees,
  }), [filterStatus, filterCategory, filterType, filterAsin, debouncedQuery, highlightFees]);
  const pageKey = `${selectedMarketplaceForKey?.country || ''}:${selectedMarketplaceForKey?.region || ''}|${JSON.stringify(taskFilterParams(filters))}`;

  // The overview for these filters (kept when coming back to the page with the same ones).
  useEffect(() => {
    if (!userData?.userId) return;
    if (page.key === pageKey || page.pendingKey === pageKey) return;
    dispatch(fetchTaskOverview({ filters }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userData?.userId, pageKey, dispatch]);

  // After a tick: the buckets and figures follow shortly (several ticks, one refetch), with as
  // many Everything else rows as were shown.
  const loadedRowCount = useRef(0);
  loadedRowCount.current = (page.rows || []).length;
  useEffect(() => {
    if (!page.staleAt) return undefined;
    const id = setTimeout(async () => {
      const shown = loadedRowCount.current;
      await dispatch(fetchTaskOverview({ filters, quiet: true }));
      if (shown > 0) dispatch(fetchTaskRows({ filters, reset: true, limit: Math.max(PAGE_SIZE, shown) }));
    }, 1500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.staleAt, dispatch]);

  const highImpactTasks = overview?.buckets?.highImpact || [];
  const quickWinTasks = overview?.buckets?.quickWins || [];
  const restTasks = page.rows || [];
  const tasks = useMemo(() => [...highImpactTasks, ...quickWinTasks, ...restTasks], [highImpactTasks, quickWinTasks, restTasks]);

  // Done by the seller or resolved by the system, from the loaded rows (a tick updates them).
  const completedTasks = useMemo(
    () => new Set(tasks.filter(t => t.status === 'completed' || t.status === 'resolved').map(t => t.taskId)),
    [tasks]
  );

  // Names only for tasks that lack a real one (missing or the generic "Product <ASIN>"). The whole
  // product list used to come from the Dashboard's phase 3 (MBs on big accounts).
  const unnamedTaskAsins = useMemo(() => {
    const set = new Set();
    for (const task of tasks) {
      if (task?.asin && (!task.productName || task.productName.startsWith('Product '))) set.add(task.asin);
    }
    return [...set];
  }, [tasks]);
  const { products: totalProducts } = useProductNames(unnamedTaskAsins);

  // The lead time replenishment tasks are judged on, only when there are any.
  const hasReplenishTasks = !!overview?.hasReplenishTasks;
  useEffect(() => {
    if (!hasReplenishTasks || leadTime) return;
    axiosInstance.get('/api/pagewise/inventory/lead-time', { withCredentials: true })
      .then((res) => setLeadTime(res.data?.data || null))
      .catch(() => {});
  }, [hasReplenishTasks, leadTime]);

  // Create a map of ASIN to product details for quick lookup
  const productDetailsMap = useMemo(() => {
    const map = new Map();
    totalProducts.forEach(product => {
      if (product.asin) {
        map.set(product.asin, {
          name: product.itemName || product.title || product.productName || null,
          sku: product.sku || null
        });
      }
    });
    return map;
  }, [totalProducts]);

  // Transform API data to match table structure (loaded rows only)
  const toRows = useCallback((list) => {
    return list.map((task, index) => {
      // Get product details from the map
      const productDetails = productDetailsMap.get(task.asin);
      
      // Get the product name - prioritize the one from products list if the task has a generic name
      let productName = task.productName;
      
      // If the task's name is a placeholder ("Product <ASIN>" or "Title missing"), look the real one up
      if (productName && isPlaceholderName(productName) && task.asin) {
        if (productDetails?.name) {
          productName = productDetails.name;
        }
      }
      
      // If no product name at all, try to look it up; otherwise say the title is missing
      if (!productName && task.asin) {
        productName = displayProductName(productDetails?.name, task.asin);
      }
      
      // Get SKU from product details
      const sku = productDetails?.sku || null;
      
      return {
        slNo: index + 1,
        taskId: task.taskId,
        product: productName,
        asin: task.asin,
        sku: sku,
        errorCategory: task.errorCategory,
        errorType: task.errorType,
        error: task.error,
        howToSolve: task.solution,
        status: task.status,
        // Reopened by the server: the seller marked it done more than a week ago
        // but the latest data still shows the issue.
        stillDetected: !!task.stillDetected,
        amount: task.amount || 0,
        amountIsEstimated: !!task.amountIsEstimated,
        // Stock value stuck in FBA: a one-off figure, never added to monthly money.
        capitalAmount: task.capitalAmount || 0,
        // Effort/impact come from the server (TaskPrioritizationService) and drive
        // the bucketing below.
        effortMinutes: task.effortMinutes,
        impactWeight: task.impactWeight,
        isQuickWin: !!task.isQuickWin,
        // tasks-logics.xlsx P1-P4 (server TaskPriorityLevels).
        priorityLevel: task.priorityLevel || null,
        // A fix SellerQI can make on Amazon once the seller approves it (server TaskActionService).
        proposedAction: task.proposedAction || null,
        // Task-specific details some actions need (e.g. the seller IDs on a
        // new_seller_on_brand task).
        renderData: task.renderData || null,
        // Fix it: the ESF team has this task (a Zoho subtask), or finished it there.
        fixIt: task.fixIt || null
      };
    });
  }, [productDetailsMap]);
  const transformedTasks = useMemo(() => toRows(tasks), [toRows, tasks]);

  // Tasks the server closed because the issue stopped being detected. They are in
  // completedTasks too (see TasksSlice), so progress and filters treat them as done.
  const resolvedTaskIds = useMemo(
    () => new Set(transformedTasks.filter(t => t.status === 'resolved').map(t => t.taskId)),
    [transformedTasks]
  );

  const statusLabel = (item) => {
    if (resolvedTaskIds.has(item.taskId)) return 'Resolved automatically';
    if (completedTasks.has(item.taskId)) return 'Completed';
    if (item.stillDetected) return 'Still detected';
    return 'Pending';
  };

  const statusTitle = (item) => {
    if (resolvedTaskIds.has(item.taskId)) return 'Our latest data no longer shows this issue.';
    if (!completedTasks.has(item.taskId) && item.stillDetected) {
      return 'You marked this done over a week ago, but our latest data still shows the issue.';
    }
    return undefined;
  };

  // The tasks behind the Fees at Risk figure (server-matched; empty unless arriving from that card).
  const feeBreakdown = useMemo(() => {
    const f = overview?.fees;
    return {
      matches: new Map(Object.entries(f?.matches || {})),
      taskAmount: f?.taskAmount || 0,
      noTaskAmount: f?.noTaskAmount || 0,
      total: f?.total || 0,
    };
  }, [overview]);
  const feeHighlightActive = !!overview?.filters?.highlightFees && feeBreakdown.matches.size > 0;

  // True only when the deep-linked type / product really narrowed the list, so the banner
  // can't claim a filter that isn't in effect (the server drops one that matches nothing).
  const linkedTypeMatched = !!filterType && !!overview?.typeMatched;
  const linkedAsinMatched = !!filterAsin && !!overview?.asinMatched;

  // Clears whichever deep-link narrowing is active and drops it from the URL.
  const clearDeepLink = () => {
    setHighlightFees(false);
    setFilterType(null);
    setFilterAsin(null);
    setFilterCategory('all');
    const next = new URLSearchParams(searchParams);
    next.delete('category');
    next.delete('type');
    next.delete('asin');
    next.delete('highlight');
    setSearchParams(next, { replace: true });
  };

  // High impact / Quick wins / Everything else, bucketed by the server for the current filters
  // (a ticked-off task leaves a highlighted slot at the next refetch). Everything else holds
  // the rows loaded so far; its size and figures come from the server.
  const groupedTasks = useMemo(() => ({
    [BUCKET.HIGH_IMPACT]: toRows(highImpactTasks),
    [BUCKET.QUICK_WINS]: toRows(quickWinTasks),
    [BUCKET.EVERYTHING_ELSE]: toRows(restTasks),
  }), [toRows, highImpactTasks, quickWinTasks, restTasks]);
  const bucketTotals = {
    [BUCKET.HIGH_IMPACT]: highImpactTasks.length,
    [BUCKET.QUICK_WINS]: quickWinTasks.length,
    [BUCKET.EVERYTHING_ELSE]: overview?.buckets?.everythingElseCount || 0,
  };
  const highlightedAmount = [...highImpactTasks, ...quickWinTasks].reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  const bucketPending = (groupId, items) => (groupId === BUCKET.EVERYTHING_ELSE
    ? overview?.buckets?.everythingElseOpenCount || 0
    : items.filter(i => !completedTasks.has(i.taskId)).length);
  const bucketImpact = (groupId, items) => (groupId === BUCKET.EVERYTHING_ELSE
    ? Math.max(0, (overview?.buckets?.matchedAmount || 0) - highlightedAmount)
    : items.reduce((sum, i) => sum + (i.amount || 0), 0));
  const matchedCount = overview?.buckets?.matchedCount || 0;

  // An empty bucket is hidden rather than rendered as a permanently-empty group.
  const bucketsPresent = new Set(BUCKET_ORDER.filter(id => bucketTotals[id] > 0));

  const groupsById = useMemo(() => indexGroups(taskGroups), [taskGroups]);

  // What leaving the open tasks undone costs: drives the hero, the risk banner and
  // the per-package value in the Fix it modal. Summed by the server over the open tasks.
  const urgency = useMemo(
    () => summarizeUrgencyFromTotals(overview?.urgencyTotals, taskGroups, financialSummary),
    [overview, taskGroups, financialSummary]
  );
  const openSummary = useMemo(() => ({
    topAmounts: overview?.urgencyTotals?.topAmounts || [],
    topProfitAmounts: overview?.urgencyTotals?.topProfitAmounts || [],
    pricedProfitCount: overview?.urgencyTotals?.pricedProfitCount || 0,
    openByCategory: overview?.counts?.openByCategory || {},
  }), [overview]);

  const selectedMarketplace = useSelector(state => state.marketplace?.selected);
  const loadFixItAvailability = useCallback(async () => {
    if (!FIX_IT_PACKAGES) return;
    setFixItAvailability(null);
    try {
      setFixItAvailability(await stripeService.getFixItAvailability());
    } catch {
      // Unknown: the modal leaves every package open and the server still refuses a repeat.
      setFixItAvailability({ packages: {} });
    }
  }, []);
  useEffect(() => { loadFixItAvailability(); }, [loadFixItAvailability, selectedMarketplace?.country, selectedMarketplace?.region]);
  // The marketplace the server resolved (header, cookie or preference) is the one sold for.
  const fixItCountry = fixItAvailability?.country || selectedMarketplace?.country || null;
  const fixItRegion = fixItAvailability?.region || selectedMarketplace?.region || null;
  const marketplaceFixItSubscriptions = useMemo(
    () => fixItSubscriptions.filter((sub) => sub.live && inMarketplace(sub, fixItCountry, fixItRegion)),
    [fixItSubscriptions, fixItCountry, fixItRegion]
  );
  const onFixItSubscriptionChange = (updated) => {
    replaceFixItSubscription(updated);
    loadFixItAvailability();
  };

  const openFixIt = (source) => {
    trackEvent('fixit_open', {
      source,
      open_tasks: urgency.openCount,
      monthly_recoverable: urgency.monthlyRecoverable,
    });
    setFixItError('');
    setShowFixIt(true);
    // Fresh on every open: a purchase in another tab must show here too.
    loadFixItAvailability();
    refreshFixItSubscriptions();
  };

  // Buying a package: off to Stripe Checkout. On success the page is left, so only a
  // failure brings us back here.
  const purchaseFixIt = async (pkg) => {
    setFixItPurchasing(true);
    setFixItError('');
    try {
      await stripeService.startFixItCheckout({
        packageId: pkg.id,
        openTasks: urgency.openCount,
        monthlyRecoverable: urgency.monthlyRecoverable,
        atStakeCurrency: currency,
      });
    } catch (err) {
      setFixItError(err.response?.data?.message || "Couldn't start checkout. Please try again.");
      setFixItPurchasing(false);
    }
  };

  // The browser Back button from Stripe can restore this page from cache with the button
  // still saying "Redirecting…" — clear it.
  useEffect(() => {
    const onShow = (e) => { if (e.persisted) setFixItPurchasing(false); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  // Back from Stripe without paying (cancel_url adds ?fixit=cancelled).
  const fixItCancelled = searchParams.get('fixit') === 'cancelled';
  const dismissFixItCancelled = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('fixit');
    setSearchParams(next, { replace: true });
  };

  // "1 of 93 keywords spending money with zero sales · A$187.41 task-group impact" —
  // shown on highlighted rows so a A$26.37 task reads as one row inside a group, not
  // as an amount that should be added directly to the de-duplicated headline.
  const getGroupContext = (item) => {
    const group = groupsById.get(groupKeyForTask(item));
    if (!group || group.count <= 1) return null;
    const money = group.totalAmount > 0
      ? ` · ${formatCurrencyWithLocale(group.totalAmount, currency)} task-group impact`
      : '';
    return `1 of ${group.count} · ${group.title}${money}`;
  };

  const toggleGroup = (groupId) => {
    setExpandedGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const showMoreInGroup = (groupId) => {
    setGroupDisplayLimits(prev => ({ ...prev, [groupId]: prev[groupId] + GROUP_PAGE_SIZE }));
  };

  // Everything else loads 50 rows at a time, when it is open and more are to be shown.
  const restOpen = !!expandedGroups[BUCKET.EVERYTHING_ELSE];
  const restLimit = groupDisplayLimits[BUCKET.EVERYTHING_ELSE];
  useEffect(() => {
    if (!overview || !restOpen || page.rowsLoading || !page.hasMore) return;
    if (restTasks.length >= restLimit) return;
    dispatch(fetchTaskRows({ filters }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, restOpen, restLimit, restTasks.length, page.hasMore, page.rowsLoading, dispatch]);

  const toggleSelectTask = (taskId) => {
    setSelectedTaskIds(prev => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
      return next;
    });
  };

  const selectGroup = (items) => {
    setSelectedTaskIds(prev => {
      const next = new Set(prev);
      items.forEach(item => next.add(item.taskId));
      return next;
    });
  };

  const clearSelection = () => setSelectedTaskIds(new Set());

  const markSelectedComplete = () => {
    selectedTaskIds.forEach(taskId => {
      if (!completedTasks.has(taskId) && !resolvedTaskIds.has(taskId)) {
        dispatch(updateTaskStatus({ taskId, status: 'completed' }));
      }
    });
    clearSelection();
  };

  const exportRowsToCSV = (rows, filenameSuffix) => {
    const headers = ['Product', 'ASIN', 'Error Category', 'Error', 'How To Solve', 'Task Impact', 'Impact Type', 'Estimated', 'Status'];
    const csvContent = [
      headers.join(','),
      ...rows.map(item => [
        `"${item.product.replace(/"/g, '""')}"`, // Escape quotes in product name
        item.asin,
        item.errorCategory,
        `"${item.error.replace(/"/g, '""')}"`, // Escape quotes in error message
        `"${item.howToSolve.replace(/"/g, '""')}"`, // Escape quotes in how to solve
        item.amount > 0 ? `"${formatCurrencyWithLocale(item.amount, currency)}"` : '', // Quoted - locale formatting adds commas
        item.amount > 0 ? moneyKindLabel(item) : '',
        // The on-screen amount carries a '*' when it's an estimate; keep that
        // caveat in the export rather than losing it on download.
        item.amount > 0 && item.amountIsEstimated ? 'Yes' : '',
        statusLabel(item)
      ].join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `tasks_${filenameSuffix}_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Every task matching the filters, streamed by the server (only the loaded rows are here).
  const [exporting, setExporting] = useState(false);
  // A big account's file is built by the server in the background (kept 1 hour, even if the tab is closed).
  const [backgroundDialog, setBackgroundDialog] = useState({ open: false, starting: false, error: '' });
  const getTasksExportParams = useCallback(() => ({ filters: taskFilterParams(filters) }), [filters]);
  const backgroundExport = useBackgroundExport({
    kind: 'tasks',
    getParams: getTasksExportParams,
    estimatedRows: overview?.counts?.total || 0,
  });
  const confirmBackgroundTasksExport = async () => {
    setBackgroundDialog((d) => ({ ...d, starting: true, error: '' }));
    const result = await backgroundExport.start('csv');
    setBackgroundDialog(result.ok ? { open: false, starting: false, error: '' } : { open: true, starting: false, error: result.error });
  };
  const exportToCSV = async () => {
    if (backgroundExport && backgroundExport.estimatedRows >= backgroundExport.threshold) {
      setBackgroundDialog({ open: true, starting: false, error: '' });
      return;
    }
    setExporting(true);
    try {
      const res = await axiosInstance.get('/api/pagewise/tasks/export.csv', {
        params: taskFilterParams(filters),
        responseType: 'blob',
        withCredentials: true,
      });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `tasks_export_${new Date().toISOString().split('T')[0]}.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch {
      window.alert('Could not export the tasks. Please try again.');
    } finally {
      setExporting(false);
    }
  };
  const exportSelectedToCSV = () => exportRowsToCSV(transformedTasks.filter(t => selectedTaskIds.has(t.taskId)), 'selected');

  const toggleTaskStatus = async (taskId) => {
    // Resolved is the server's call (the issue is gone); there is nothing to undo.
    if (resolvedTaskIds.has(taskId)) return;
    const isCurrentlyCompleted = completedTasks.has(taskId);
    const newStatus = isCurrentlyCompleted ? 'pending' : 'completed';
    
    // Optimistically update Redux state
    dispatch(updateTaskStatus({ taskId, status: newStatus }));
  };

  const refreshTasks = () => {
    if (!userData?.userId) return;
    dispatch(fetchTaskOverview({ filters }));
  };

  const getBucketColor = (bucketId) => {
    switch (bucketId) {
      case BUCKET.HIGH_IMPACT:
        return { color: '#F2686C', background: 'rgba(229, 72, 77, 0.2)', border: 'rgba(229, 72, 77, 0.3)' };
      case BUCKET.QUICK_WINS:
        return { color: '#12B76A', background: 'rgba(18, 183, 106, 0.2)', border: 'rgba(18, 183, 106, 0.3)' };
      default:
        return { color: '#9AA4B2', background: 'rgba(154, 164, 178, 0.2)', border: 'rgba(154, 164, 178, 0.3)' };
    }
  };

  // Get category color for error category badges (same as Overview page)
  const getCategoryColor = (category) => {
    switch (category?.toLowerCase()) {
      case 'ranking':
        return { color: '#FDB022', background: 'rgba(253, 176, 34, 0.2)', border: 'rgba(253, 176, 34, 0.3)' };
      case 'conversion':
        return { color: '#F2686C', background: 'rgba(229, 72, 77, 0.2)', border: 'rgba(229, 72, 77, 0.3)' };
      case 'inventory':
        return { color: '#FDB022', background: 'rgba(253, 176, 34, 0.2)', border: 'rgba(253, 176, 34, 0.3)' };
      case 'account health':
        return { color: '#F2686C', background: 'rgba(242, 104, 108, 0.2)', border: 'rgba(242, 104, 108, 0.3)' };
      case 'profitability':
        return { color: '#12B76A', background: 'rgba(18, 183, 106, 0.2)', border: 'rgba(18, 183, 106, 0.3)' };
      case 'sponsored ads':
        return { color: '#c483cc', background: 'rgba(196, 131, 204, 0.2)', border: 'rgba(196, 131, 204, 0.3)' };
      default:
        return { color: '#9AA4B2', background: 'rgba(154, 164, 178, 0.2)', border: 'rgba(154, 164, 178, 0.3)' };
    }
  };

  // Categories with tasks (server counts, any status), in a fixed order.
  const categories = useMemo(() => {
    const present = Object.keys(overview?.counts?.byCategory || {});
    const known = CATEGORY_ORDER.filter(c => present.includes(c));
    return ['all', ...known, ...present.filter(c => !CATEGORY_ORDER.includes(c)).sort()];
  }, [overview]);

  if (!overview && !error) {
    return <TasksPageSkeleton rows={10} />;
  }

  if (error && !overview) {
    return (
      <div className="min-h-screen overflow-x-hidden w-full flex items-center justify-center" style={{ background: '#0E1116' }}>
        <div className="flex flex-col items-center gap-2">
          <AlertTriangle className="w-6 h-6" style={{ color: '#F2686C' }} />
          <p className="text-[0.875rem]" style={{ color: '#F2686C' }}>{error}</p>
          <button 
            onClick={refreshTasks}
            className="px-4 py-2 rounded-lg transition-all text-[0.875rem] font-semibold"
            style={{ background: '#E5484D', color: 'white' }}
            onMouseEnter={(e) => e.target.style.background = '#DC3E42'}
            onMouseLeave={(e) => e.target.style.background = '#E5484D'}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-x-hidden w-full p-2 md:p-3 font-sans" style={{ background: COLORS.bgBase }}>
      <div>
      {/* Header Section */}
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-2 mb-4">
        <div>
          <h1 className="m-0 mb-1 text-2xl leading-8 font-semibold tracking-[-0.02em]" style={{ color: COLORS.textPrimary }}>Tasks</h1>
          <p className="m-0 text-[0.875rem]" style={{ color: COLORS.textSecondary }}>Every issue we found, turned into something you can actually do. Start at the top.</p>
        </div>
        <div className='flex items-center gap-2 flex-shrink-0'>
          <MarketplaceSwitcher />
          {/* Export Button */}
          <button
            onClick={exportToCSV}
            disabled={exporting}
            className="bb-btn-gray flex items-center gap-1.5 px-[12.6px] py-[8.1px] text-[0.8125rem]"
          >
            <Download size={15} />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <BackgroundExportDialog
            format={backgroundDialog.open ? 'csv' : null}
            estimatedRows={backgroundExport ? backgroundExport.estimatedRows : 0}
            starting={backgroundDialog.starting}
            error={backgroundDialog.error}
            onConfirm={confirmBackgroundTasksExport}
            onCancel={() => setBackgroundDialog({ open: false, starting: false, error: '' })}
          />

          {/* Refresh Button */}
          <button
            onClick={refreshTasks}
            disabled={page.loading}
            className="bb-btn-gray flex items-center gap-1.5 px-[12.6px] py-[8.1px] text-[0.8125rem]"
          >
            <RefreshCw size={15} className={page.loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* One card: what the open tasks cost, what threatens the account, and the
          way out. Every figure comes from the seller's own open tasks. */}
      {FIX_IT_PACKAGES && <EsfAccessReminder />}
      {FIX_IT_PACKAGES && marketplaceFixItSubscriptions.map((sub) => (
        <FixItSubscriptionCard key={sub.id} subscription={sub} onChange={onFixItSubscriptionChange} />
      ))}

      {fixItCancelled && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 mb-3 px-4 py-3 text-[0.875rem]"
          style={{ ...DASHED_BOX, color: COLORS.textSecondary }}
        >
          <span>Payment cancelled — nothing was charged. You can pick a package again any time.</span>
          <button type="button" onClick={dismissFixItCancelled} className="text-[0.8125rem] underline hover:text-[#F8FAFC] transition-colors" style={{ color: COLORS.textMuted }}>
            Dismiss
          </button>
        </div>
      )}

      {!feeHighlightActive && (
        <FixItUrgencyCard
          urgency={urgency}
          openSummary={openSummary}
          totalTasks={overview?.counts?.total || 0}
          openTasks={openTasksCount}
          currency={currency}
          onFix={FIX_IT_PACKAGES ? openFixIt : undefined}
          accountHealth={accountHealth}
        />
      )}

      {/* Renew date tip - always visible (same style as Your Products page) */}
      <div className="px-4 py-3 mb-3" style={DASHED_BOX}>
        <div className="flex items-start gap-2.5">
          <Info className="flex-shrink-0 mt-0.5" size={16} style={{ color: '#2E90FA' }} />
          <div>
            <h3 className="m-0 text-[0.875rem] font-semibold mb-0.5" style={{ color: COLORS.textPrimary }}>{lastReconciledAt ? 'Task updates' : 'Tasks renewal'}</h3>
            <p className="m-0 text-[0.8125rem]" style={{ color: COLORS.textSecondary }}>
              {lastReconciledAt
                ? <>Tasks are checked against your latest data every day, and tasks you complete stay completed. Last checked <strong>{new Date(lastReconciledAt).toLocaleDateString(undefined, { dateStyle: 'long' })}</strong>.</>
                : taskRenewalDate
                ? <>Tasks renew on <strong>{new Date(taskRenewalDate).toLocaleDateString(undefined, { dateStyle: 'long' })}</strong>.</>
                : 'Tasks are renewed periodically. The next renewal date will appear here once your tasks have been loaded.'}
            </p>
          </div>
        </div>
      </div>

      {/* Arrived from a Dashboard opportunity or a "top products to fix" row —
          make the narrowing visible and undoable. */}
      {(linkedTypeMatched || linkedAsinMatched || feeHighlightActive) && (
        <div
          className="flex items-center gap-2 flex-wrap mb-3 px-4 py-3 text-[0.875rem]"
          style={{ ...DASHED_BOX, background: 'rgba(229, 72, 77,.07)', color: COLORS.textSecondary }}
        >
          <span>
            {feeHighlightActive ? (
              <>
                Fees at Risk total:{' '}
                <strong style={{ color: COLORS.textPrimary }}>{formatCurrencyWithLocale(feeBreakdown.total, currency, 2)}</strong>.
                {' '}Showing the <strong style={{ color: COLORS.textPrimary }}>{feeBreakdown.matches.size} {feeBreakdown.matches.size === 1 ? 'task' : 'tasks'}</strong>
                {' '}behind that figure.
                {feeBreakdown.taskAmount > 0 && <> Highlighted tasks account for <strong style={{ color: COLORS.textPrimary }}>{formatCurrencyWithLocale(feeBreakdown.taskAmount, currency, 2)}</strong>.</>}
                {feeBreakdown.noTaskAmount > 0.005 && <> The remaining {formatCurrencyWithLocale(feeBreakdown.noTaskAmount, currency, 2)} is included in the Dashboard total but is not represented by highlighted task rows.</>}
              </>
            ) : linkedAsinMatched ? (
              <>
                Showing only <strong style={{ color: COLORS.textPrimary }}>{filterAsin}</strong>
                {' '}— every open issue on that product.
              </>
            ) : (
              <>
                Showing only <strong style={{ color: COLORS.textPrimary }}>
                  {groupsById.get(`${filterCategory}:${filterType}`)?.title || filterType}
                </strong> — the tasks behind that dashboard figure.
              </>
            )}
          </span>
          <button
            type="button"
            onClick={clearDeepLink}
            className="bb-btn-gray px-3 py-1.5 text-[0.8125rem]"
          >
            Show all tasks
          </button>
        </div>
      )}

      {/* Category filter - Bid Bison's capsule tabs, categories derived from real task data */}
      <TabPills
        className="mb-3"
        ariaLabel="Task categories"
        value={filterCategory}
        onChange={(category) => { setFilterCategory(category); setFilterType(null); setFilterAsin(null); }}
        tabs={categories.map(category => ({ key: category, label: category === 'all' ? 'All categories' : categoryLabel(category) }))}
      />

      {/* Search + status toggle */}
      <div className="flex items-center gap-3 flex-wrap mb-3">
        <div className="relative flex-1 min-w-[216px] max-w-[342px]">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2" size={15} style={{ color: COLORS.textMuted }} />
          <input
            type="text"
            placeholder="Search a product, ASIN or problem…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 h-10 rounded-lg text-[0.875rem] focus:outline-none transition-colors"
            style={{ background: COLORS.surface, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
            onFocus={(e) => { e.target.style.borderColor = COLORS.accent; }}
            onBlur={(e) => { e.target.style.borderColor = COLORS.border; }}
          />
        </div>
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="bb-btn-gray px-3.5 h-10 text-[0.8125rem]"
          >
            Clear
          </button>
        )}
        <div className="flex-1" />
        <TabPills
          ariaLabel="Task status"
          value={filterStatus}
          onChange={setFilterStatus}
          tabs={[
            { key: 'all', label: 'All' },
            { key: 'pending', label: 'Pending' },
            { key: 'completed', label: 'Completed' },
          ]}
        />
      </div>

      {/* Selection legend */}
      <div className="flex items-center gap-4 text-[0.8125rem] mb-3" style={{ color: COLORS.textMuted }}>
        <span className="flex items-center gap-1.5">
          <span className="w-3.5 h-3.5 rounded-full border inline-block" style={{ borderColor: COLORS.borderStrong }} />
          Select for a batch action
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-[13.5px] h-[13.5px] rounded border inline-block" style={{ borderColor: COLORS.borderStrong }} />
          Mark complete
        </span>
      </div>

      {/* High impact / Quick wins / Everything else */}
      <div className="flex flex-col gap-3.5">
        {BUCKET_ORDER.filter(id => bucketsPresent.has(id)).map(groupId => {
          const items = groupedTasks[groupId] || [];
          const isOpen = expandedGroups[groupId];
          const displayLimit = groupDisplayLimits[groupId];
          const visibleItems = items.slice(0, displayLimit);
          const total = bucketTotals[groupId];
          const remaining = Math.max(0, total - visibleItems.length);
          const pendingInGroup = bucketPending(groupId, items);
          const taskImpactInGroup = bucketImpact(groupId, items);
          const sc = getBucketColor(groupId);
          const subtitle = BUCKET_SUBTITLES[groupId];

          return (
            <div key={groupId} className="rounded-[10px] border overflow-hidden" style={{ borderColor: COLORS.border, background: COLORS.surface }}>
              <div className="flex items-center gap-3 px-5 py-4" style={isOpen ? { borderBottom: `1px dashed ${COLORS.borderStrong}` } : undefined}>
                <button
                  type="button"
                  onClick={() => toggleGroup(groupId)}
                  className="flex items-center gap-3 flex-1 min-w-0 text-left"
                >
                  <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: sc.color }} />
                  <span className="text-[1rem] leading-tight font-semibold" style={{ color: COLORS.textPrimary }}>{BUCKET_LABELS[groupId]}</span>
                  <span className="px-2.5 py-0.5 rounded-md text-[0.75rem] font-semibold flex-shrink-0" style={{ background: sc.background, color: sc.color }}>{total.toLocaleString()}</span>
                  {subtitle && (
                    <span className="text-[0.875rem] flex-shrink-0" style={{ color: COLORS.textMuted }}>{subtitle}</span>
                  )}
                  <span className="flex-1" />
                  {taskImpactInGroup > 0 && (
                    <span className="text-[0.875rem] font-semibold flex-shrink-0" style={{ color: COLORS.good }}>
                      {formatCurrencyWithLocale(taskImpactInGroup, currency)} {feeHighlightActive ? 'in highlighted rows' : 'task impact'}
                    </span>
                  )}
                  <span className="text-[0.875rem] flex-shrink-0" style={{ color: COLORS.textSecondary }}>{pendingInGroup} pending</span>
                  <ChevronRight size={16} style={{ color: COLORS.textMuted, transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform .15s', flexShrink: 0 }} />
                </button>
                {FIX_IT_PACKAGES && groupId === BUCKET.HIGH_IMPACT && pendingInGroup > 0 && (
                  <button
                    type="button"
                    onClick={() => openFixIt('bucket')}
                    className="flex-none px-3 py-2 rounded-lg text-[0.8125rem] font-semibold transition-colors whitespace-nowrap hover:!bg-[#E5484D] hover:!text-white"
                    style={{ background: 'rgba(229, 72, 77,.14)', color: '#F2686C' }}
                  >
                    Have us fix these
                  </button>
                )}
                {items.length > 0 && (
                  <button
                    type="button"
                    // The rows loaded so far (Everything else loads a page at a time).
                    title={items.length < total ? `Selects the ${items.length} loaded rows` : undefined}
                    onClick={() => selectGroup(items)}
                    className="bb-btn-gray flex-none px-3 py-2 text-[0.8125rem] whitespace-nowrap"
                  >
                    Select group
                  </button>
                )}
              </div>

              {isOpen && (
                <div>
                  {visibleItems.map((item, index) => (
                    <motion.div
                      key={item.taskId}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: index * 0.03 }}
                      className="flex gap-4 px-5 py-4 transition-colors hover:bg-[#1B202A] [&:last-child]:!border-b-0"
                      style={{
                        borderBottom: `1px solid ${COLORS.border}`,
                        opacity: completedTasks.has(item.taskId) ? 0.55 : 1,
                        ...(selectedTaskIds.has(item.taskId) ? { background: 'rgba(229, 72, 77,.07)' } : (feeHighlightActive && feeBreakdown.matches.has(item.taskId) ? { background: 'rgba(247, 144, 9,.07)' } : {})),
                        ...(feeHighlightActive && feeBreakdown.matches.has(item.taskId) ? { boxShadow: 'inset 3px 0 0 #F79009' } : {}),
                      }}
                    >
                      <div className="flex-none flex flex-col items-center gap-[9.9px] pr-3" style={{ borderRight: `1px solid ${COLORS.border}` }}>
                        <button
                          type="button"
                          title="Select for a batch action"
                          onClick={() => toggleSelectTask(item.taskId)}
                          className="w-4 h-4 mt-1 rounded-full flex-shrink-0 flex items-center justify-center text-[0.625rem] leading-none cursor-pointer transition-colors"
                          style={{
                            border: `1px solid ${selectedTaskIds.has(item.taskId) ? COLORS.accent : COLORS.borderStrong}`,
                            background: selectedTaskIds.has(item.taskId) ? 'rgba(229, 72, 77,.28)' : 'transparent',
                            color: '#F2686C',
                          }}
                        >
                          {selectedTaskIds.has(item.taskId) ? '✓' : ''}
                        </button>
                        <button
                          type="button"
                          title={resolvedTaskIds.has(item.taskId) ? 'Resolved automatically — this issue is no longer detected' : 'Mark complete'}
                          onClick={() => toggleTaskStatus(item.taskId)}
                          disabled={resolvedTaskIds.has(item.taskId)}
                          className={`w-5 h-5 rounded-md flex-shrink-0 flex items-center justify-center text-xs leading-none transition-colors ${resolvedTaskIds.has(item.taskId) ? 'cursor-default' : 'cursor-pointer'}`}
                          style={{
                            border: `1px solid ${completedTasks.has(item.taskId) ? COLORS.good : COLORS.borderStrong}`,
                            background: completedTasks.has(item.taskId) ? 'rgba(18, 183, 106,.18)' : 'transparent',
                            color: COLORS.good,
                          }}
                        >
                          {completedTasks.has(item.taskId) ? '✓' : ''}
                        </button>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap mb-2">
                          {(() => {
                            const categoryStyle = getCategoryColor(item.errorCategory);
                            return (
                              <span className="px-2.5 py-1 rounded-md text-[0.75rem] font-medium" style={{ background: categoryStyle.background, color: categoryStyle.color }}>
                                {categoryLabel(item.errorCategory)}
                              </span>
                            );
                          })()}
                          <span className="inline-flex items-center gap-2 min-w-0 max-w-full px-2.5 py-1" style={DASHED_BOX}>
                            <span className="text-[0.8125rem] font-medium truncate" style={{ color: COLORS.textPrimary, fontStyle: isPlaceholderName(item.product) ? 'italic' : 'normal' }} title={item.product}>{item.product}</span>
                            <span className="text-[0.7813rem] tabular-nums flex-shrink-0" style={{ color: COLORS.textMuted }}>{item.asin}</span>
                          </span>
                          {feeHighlightActive && feeBreakdown.matches.has(item.taskId) && (
                            <span className="px-2.5 py-1 rounded-md text-[0.75rem] font-semibold flex-shrink-0" style={{ background: 'rgba(247, 144, 9,.16)', color: '#F5A524' }}>
                              {feeBreakdown.matches.get(item.taskId).amount > 0
                                ? `Fees at Risk · ${formatCurrencyWithLocale(feeBreakdown.matches.get(item.taskId).amount, currency, 2)}`
                                : 'Fees at Risk'}
                            </span>
                          )}
                        </div>
                        <div className="text-[0.875rem] font-medium mb-1.5 whitespace-normal break-words" style={{ color: COLORS.textPrimary }}>
                          <FormattedMessage message={item.error} errorCategory={item.errorCategory} currency={currency} />
                        </div>
                        <div className="text-[0.875rem] leading-[19.8px]" style={{ color: COLORS.textSecondary }}>
                          <span style={{ color: COLORS.textMuted }}>How to fix — </span>
                          <FormattedHowToSolve text={item.howToSolve} />
                        </div>
                        {item.errorType === 'new_seller_on_brand' && (item.renderData?.sellerIds || []).length > 0 && (
                          <div className="mt-2.5 flex items-center gap-2.5 flex-wrap">
                            {!completedTasks.has(item.taskId) && (
                              <button
                                type="button"
                                onClick={() => markAuthorisedResellers(item)}
                                disabled={resellerSaving === item.taskId}
                                className="bb-btn-gray px-3.5 py-2 text-[0.8125rem]"
                              >
                                {resellerSaving === item.taskId
                                  ? 'Saving…'
                                  : (item.renderData.sellerIds.length === 1 ? 'This is my authorised reseller' : 'These are my authorised resellers')}
                              </button>
                            )}
                            {resellerNotes[item.taskId] && (
                              <span role="status" className="text-[0.8125rem]" style={{ color: resellerNotes[item.taskId].ok ? COLORS.good : COLORS.watch }}>
                                {resellerNotes[item.taskId].text}
                              </span>
                            )}
                          </div>
                        )}
                        {String(item.errorType || '').startsWith('replenishment_needed') && leadTime && (
                          <div className="mt-2 text-[0.8125rem] flex flex-wrap items-center gap-2" style={{ color: COLORS.textSecondary }}>
                            {leadTimeEditing ? (
                              <>
                                <label htmlFor={`lead-time-${item.taskId}`}>Your lead time (days):</label>
                                <input
                                  id={`lead-time-${item.taskId}`}
                                  type="number"
                                  min="1"
                                  max="365"
                                  value={leadTimeInput}
                                  onChange={(e) => setLeadTimeInput(e.target.value)}
                                  placeholder={String(leadTime.defaultDays)}
                                  className="w-20 rounded-lg border px-2 py-1 text-[0.8125rem] focus:outline-none focus:border-[#E5484D]"
                                  style={{ borderColor: COLORS.border, background: COLORS.surfaceElevated, color: COLORS.textPrimary }}
                                />
                                <button type="button" onClick={saveLeadTime} className="px-3 py-1 rounded-lg text-[0.8125rem] font-semibold transition-colors hover:!bg-[#DC3E42]" style={{ background: COLORS.accent, color: '#fff' }}>Save</button>
                                <button type="button" onClick={() => setLeadTimeEditing(false)} className="bb-btn-gray px-3 py-1 text-[0.8125rem]">Cancel</button>
                              </>
                            ) : (
                              <>
                                <span>Judged on a {leadTime.days || leadTime.defaultDays}-day lead time{leadTime.days ? '' : ' (default)'} plus 14 days.</span>
                                <button type="button" onClick={() => { setLeadTimeInput(leadTime.days ? String(leadTime.days) : ''); setLeadTimeEditing(true); setLeadTimeNote(null); }} className="underline hover:!text-[#F2686C]" style={{ color: COLORS.accent, background: 'transparent' }}>
                                  Set your lead time
                                </button>
                              </>
                            )}
                            {leadTimeNote && <span role="status" style={{ color: leadTimeNote.ok ? COLORS.good : COLORS.watch }}>{leadTimeNote.text}</span>}
                          </div>
                        )}
                        {item.errorType === 'detail_page_changed' && !completedTasks.has(item.taskId) && (
                          <button
                            type="button"
                            onClick={() => markChangeAsMine(item)}
                            disabled={mineSaving === item.taskId}
                            className="bb-btn-gray mt-2.5 px-3.5 py-2 text-[0.8125rem]"
                          >
                            {mineSaving === item.taskId ? 'Saving…' : 'I made this change'}
                          </button>
                        )}
                        {item.errorType === 'detail_page_changed' && resellerNotes[item.taskId] && (
                          <span role="status" className="block mt-1 text-[0.8125rem]" style={{ color: COLORS.watch }}>{resellerNotes[item.taskId].text}</span>
                        )}
                        {item.proposedAction && !item.proposedAction.done && !completedTasks.has(item.taskId) && (
                          <button
                            type="button"
                            onClick={() => { setApproveTask(item); trackEvent('task_action_open', { type: item.proposedAction.type }); }}
                            className="mt-2.5 px-4 py-2 rounded-lg text-[0.8125rem] font-semibold transition-colors hover:!bg-[#DC3E42]"
                            style={{ background: COLORS.accent, color: '#fff' }}
                          >
                            {item.proposedAction.label}…
                          </button>
                        )}
                        {item.proposedAction?.done && (
                          <span className="mt-2.5 inline-block text-[0.8125rem]" style={{ color: COLORS.good }}>Changed on Amazon after your approval.</span>
                        )}
                        {item.errorType === 'refunzo_reimbursement' && (
                          <div className="mt-2.5">
                            <button
                              type="button"
                              data-testid="task-refunzo-cta"
                              onClick={() => openRefunzo('tasks', Boolean(item.renderData?.usesRefunzo))}
                              className="px-4 py-2 rounded-lg text-[0.8125rem] font-semibold transition-colors hover:!bg-[#DC3E42]"
                              style={{ background: COLORS.accent, color: '#fff' }}
                            >
                              {item.renderData?.usesRefunzo ? 'Open Refunzo' : 'Recover it with Refunzo'}
                            </button>
                            {!item.renderData?.usesRefunzo && (
                              <span className="block mt-1 text-[0.75rem]" style={{ color: COLORS.textMuted }}>{REFUNZO_PITCH}</span>
                            )}
                          </div>
                        )}
                        {item.errorType === 'refunzo_reconnect' && (
                          <a
                            href={AMAZON_CONNECTION_PATH}
                            data-testid="task-refunzo-reconnect"
                            onClick={() => trackEvent('refunzo_reconnect_click', { place: 'tasks' })}
                            className="mt-2.5 inline-block px-4 py-2 rounded-lg text-[0.8125rem] font-semibold transition-colors hover:!bg-[#DC3E42]"
                            style={{ background: COLORS.accent, color: '#fff' }}
                          >
                            Reconnect Amazon
                          </a>
                        )}
                        {item.errorType === 'removal_confirm_receipt' && !completedTasks.has(item.taskId) && (
                          <button
                            type="button"
                            onClick={() => { setReceiptTaskId(item.taskId); trackEvent('removal_receipts_open'); }}
                            className="mt-2.5 px-4 py-2 rounded-lg text-[0.8125rem] font-semibold transition-colors hover:!bg-[#DC3E42]"
                            style={{ background: COLORS.accent, color: '#fff' }}
                          >
                            Confirm what arrived
                          </button>
                        )}
                        {groupId !== BUCKET.EVERYTHING_ELSE && getGroupContext(item) && (
                          <div className="text-[0.7813rem] mt-1.5" style={{ color: COLORS.textMuted }}>
                            {getGroupContext(item)}
                          </div>
                        )}
                      </div>
                      <div className="flex-none text-right flex flex-col items-end gap-1.5">
                        {PRIORITY_BADGE[item.priorityLevel] && (
                          <span
                            className="inline-block text-[0.75rem] font-semibold px-2.5 py-1 rounded-md whitespace-nowrap"
                            title={PRIORITY_BADGE[item.priorityLevel].title}
                            style={{ background: PRIORITY_BADGE[item.priorityLevel].bg, color: PRIORITY_BADGE[item.priorityLevel].fg }}
                          >
                            {item.priorityLevel} {PRIORITY_BADGE[item.priorityLevel].label}
                          </span>
                        )}
                        {item.amount > 0 && (
                          <div className="text-right">
                            <span className="block text-[0.9375rem] font-bold tabular-nums whitespace-nowrap" style={{ color: COLORS.good }}>
                              {formatCurrencyWithLocale(item.amount, currency)}{item.amountIsEstimated ? '*' : ''}
                            </span>
                            <span className="block text-[0.6875rem] uppercase tracking-wide whitespace-nowrap" style={{ color: COLORS.textMuted }}>
                              {moneyKindLabel(item)}
                            </span>
                          </div>
                        )}
                        {formatEffort(item.effortMinutes) && (
                          <span className="text-[0.7813rem] whitespace-nowrap" style={{ color: COLORS.textMuted }}>
                            {formatEffort(item.effortMinutes)}
                          </span>
                        )}
                        {item.fixIt?.state === 'with_team' && !completedTasks.has(item.taskId) && (
                          <span
                            className="inline-block text-[0.75rem] font-semibold px-2.5 py-1 rounded-md whitespace-nowrap"
                            title="Part of your Fix it package: the eStore Factory team is working on this."
                            style={{ background: 'rgba(229, 72, 77,.14)', color: COLORS.accent }}
                          >
                            ESF team is on it
                          </span>
                        )}
                        {item.fixIt?.state === 'done_by_team' && completedTasks.has(item.taskId) && (
                          <span
                            className="inline-block text-[0.75rem] font-semibold px-2.5 py-1 rounded-md whitespace-nowrap"
                            title="Fixed by the eStore Factory team as part of your Fix it package."
                            style={{ background: 'rgba(18, 183, 106,.14)', color: COLORS.good }}
                          >
                            Done by ESF team
                          </span>
                        )}
                        <span
                          className="inline-block text-[0.75rem] font-semibold px-2.5 py-1 rounded-md whitespace-nowrap"
                          title={statusTitle(item)}
                          style={completedTasks.has(item.taskId)
                            ? { background: 'rgba(18, 183, 106,.14)', color: COLORS.good }
                            : { background: 'rgba(247, 144, 9,.14)', color: COLORS.watch }}
                        >
                          {statusLabel(item)}
                        </span>
                      </div>
                    </motion.div>
                  ))}

                  {items.length === 0 && total === 0 && (
                    <div className="px-5 py-6 text-[0.875rem] text-center" style={{ color: COLORS.textMuted }}>
                      Nothing in this group matches the current filters.
                    </div>
                  )}
                  {items.length < Math.min(total, displayLimit) && page.rowsLoading && (
                    <div className="px-5 py-4 text-[0.875rem] flex items-center gap-2" style={{ color: COLORS.textMuted }}>
                      <RefreshCw size={14} className="animate-spin" /> Loading tasks…
                    </div>
                  )}

                  {remaining > 0 && (
                    <div className="flex items-center gap-3.5 px-5 py-4">
                      <button
                        type="button"
                        disabled={page.rowsLoading}
                        onClick={() => showMoreInGroup(groupId)}
                        className="bb-btn-gray px-4 py-2 text-[0.8125rem]"
                      >
                        Show {Math.min(GROUP_PAGE_SIZE, remaining)} more
                      </button>
                      <span className="text-[0.8125rem]" style={{ color: COLORS.textMuted }}>{remaining.toLocaleString()} more not shown.</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {matchedCount === 0 && (
          <div className="rounded-[10px] border py-12 text-center" style={{ borderColor: COLORS.border, background: COLORS.surface }}>
            <AlertTriangle className="w-6 h-6 mx-auto mb-2" style={{ color: COLORS.textMuted }} />
            <h3 className="text-[1.125rem] font-bold mb-1" style={{ color: COLORS.textPrimary }}>No tasks found</h3>
            <p className="m-0 text-[0.875rem]" style={{ color: COLORS.textSecondary }}>
              {searchQuery || filterCategory !== 'all'
                ? 'Try adjusting your search or filter criteria.'
                : filterStatus === 'pending' && (overview?.counts?.total || 0) > 0
                  ? 'No open tasks. Choose All or Completed to see the finished ones.'
                  : 'No issues detected in your account.'}
            </p>
          </div>
        )}
      </div>

      {/* Sticky batch-action bar */}
      {selectedTaskIds.size > 0 && (
        <div
          className="sticky bottom-[16.2px] z-20 mt-3 flex items-center gap-3 px-[16.2px] py-[11.7px] rounded-[10px] border shadow-2xl"
          style={{ borderColor: COLORS.borderStrong, background: COLORS.surfaceElevated }}
        >
          <span className="text-[0.875rem] font-semibold" style={{ color: COLORS.textPrimary }}>{selectedTaskIds.size} selected</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={clearSelection}
            className="bb-btn-gray px-3.5 py-2 text-[0.8125rem]"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={exportSelectedToCSV}
            className="bb-btn-gray px-3.5 py-2 text-[0.8125rem]"
          >
            Export selected
          </button>
          {(() => {
            const approvable = transformedTasks.filter((t) => selectedTaskIds.has(t.taskId) && t.proposedAction && !t.proposedAction.editable
              && !t.proposedAction.done && !completedTasks.has(t.taskId));
            return approvable.length > 0 ? (
              <button
                type="button"
                onClick={() => { setBulkApproveTasks(approvable); trackEvent('task_action_bulk_open', { count: approvable.length }); }}
                className="px-3.5 py-2 rounded-lg text-[0.8125rem] font-semibold border transition-colors hover:!bg-[rgba(229,72,77,0.14)]"
                style={{ borderColor: COLORS.accent, color: '#F2686C', background: 'transparent' }}
              >
                Approve {approvable.length} change{approvable.length === 1 ? '' : 's'}…
              </button>
            ) : null;
          })()}
          <button
            type="button"
            onClick={markSelectedComplete}
            className="px-4 py-2 rounded-lg text-[0.8125rem] font-semibold transition-colors hover:!bg-[#DC3E42]"
            style={{ background: COLORS.accent, color: '#fff' }}
          >
            Mark complete
          </button>
        </div>
      )}
      </div>

      <FixItPackagesModal
        open={showFixIt}
        onClose={() => setShowFixIt(false)}
        openCount={urgency.openCount}
        topAmounts={openSummary.topAmounts}
        currency={currency}
        onPurchase={FIX_IT_PACKAGES ? purchaseFixIt : undefined}
        purchasing={fixItPurchasing}
        purchaseError={fixItError}
        availability={fixItAvailability}
        marketplaceLabel={marketplaceLabel(fixItCountry, fixItRegion)}
      />

      <BulkApproveModal
        tasks={bulkApproveTasks}
        onClose={() => setBulkApproveTasks(null)}
        onApproved={(taskId) => {
          if (!completedTasks.has(taskId)) dispatch(toggleTaskStatusLocal({ taskId }));
        }}
      />
      <ApproveChangeModal
        task={approveTask}
        onClose={() => setApproveTask(null)}
        // The server marks the task done; mirror it locally without a second write.
        onApproved={(taskId) => {
          if (!completedTasks.has(taskId)) dispatch(toggleTaskStatusLocal({ taskId }));
        }}
      />
      <RemovalReceiptModal
        open={!!receiptTaskId}
        onClose={() => setReceiptTaskId(null)}
        // Answered: the ask is done. Any shortfall comes back as its own claim task.
        onConfirmed={() => {
          if (receiptTaskId && !completedTasks.has(receiptTaskId)) {
            dispatch(updateTaskStatus({ taskId: receiptTaskId, status: 'completed' }));
          }
        }}
      />
    </div>
  );
}
