import { Fragment, useEffect, useState, useRef, useCallback } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import axios from 'axios';
import { reviewSummaryBoxes } from '../../utils/reviewSummary.js';
import { formatOrderMoney, formatItemCount, eligibilityBadge } from '../../utils/reviewOrders.js';
import { COLORS } from '../../Components/Shared/index.js';
import MarketplaceSwitcher from '../../Components/Marketplace/MarketplaceSwitcher.jsx'

// Every box at the top of the page wears the same dashed Bid Bison border.
const BOX = { border: '1px dashed #3A4352', borderRadius: '7.2px', background: COLORS.surfaceElevated, padding: '12.6px 14.4px' };

const REVIEW_STATUS_CONFIG = {
  not_requested: { label: 'Not requested', bg: 'rgba(154, 164, 178,.14)', color: COLORS.textSecondary },
  queued: { label: 'Queued', bg: 'rgba(247, 144, 9,.16)', color: COLORS.watch },
  sent: { label: 'Sent', bg: 'rgba(18, 183, 106,.14)', color: COLORS.good },
  failed: { label: 'Failed', bg: 'rgba(229, 72, 77,.14)', color: '#F2686C' },
};

const ORDERS_PAGE_SIZE = 10;
const ITEMS_PAGE_SIZE = 10;

// ─── Sub-component: expandable item rows for a single order ────────────────
const OrderItemsPanel = ({ amazonOrderId }) => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  // false = item detail has not been pulled for this order yet (an empty list is then expected)
  const [itemsFetched, setItemsFetched] = useState(true);
  const pageRef = useRef(0);
  const loadingRef = useRef(false);

  const fetchItems = useCallback(async () => {
    if (loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setLoading(true);

    const nextPage = pageRef.current + 1;

    try {
      const res = await axios.get(
        `${import.meta.env.VITE_BASE_URI}/api/review/order-items/${encodeURIComponent(amazonOrderId)}`,
        { withCredentials: true, params: { page: nextPage, limit: ITEMS_PAGE_SIZE } }
      );

      if (res?.data?.success) {
        pageRef.current = nextPage;
        setHasMore(!!res.data.hasMore);
        setItemsFetched(res.data.itemsFetched !== false);
        setItems((prev) => [...prev, ...(res.data.items || [])]);
      } else {
        setHasMore(false);
      }
    } catch {
      setHasMore(false);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [amazonOrderId, hasMore]);

  useEffect(() => {
    fetchItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const priceDisplay = (priceObj) => {
    if (!priceObj) return '—';
    const amt = priceObj.Amount ?? priceObj.amount;
    const cur = priceObj.CurrencyCode ?? priceObj.currencyCode ?? '';
    return amt != null ? formatOrderMoney(amt, cur) : '—';
  };

  return (
    <tr>
      <td colSpan={7} className="p-0">
        <div style={{ background: COLORS.bgBase, borderTop: `1px solid ${COLORS.border}` }}>
          <table className="min-w-full text-xs">
            <thead>
              <tr>
                <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem' }}>ASIN</th>
                <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem' }}>SKU</th>
                <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem' }}>Title</th>
                <th className="px-4 py-3 text-center font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem' }}>Qty Ordered</th>
                <th className="px-4 py-3 text-center font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem' }}>Qty Shipped</th>
                <th className="px-4 py-3 text-right font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem' }}>Price</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, i) => (
                <tr
                  key={item._id || i}
                  className="transition-colors hover:bg-[#1B202A]"
                  style={{ borderTop: `1px solid ${COLORS.border}` }}
                >
                  <td className="px-4 py-3 font-mono text-sm" style={{ color: '#F2686C' }}>{item.asin || '—'}</td>
                  <td className="px-4 py-3 text-sm" style={{ color: COLORS.textSecondary }}>{item.sellerSKU || '—'}</td>
                  <td className="px-4 py-3 text-sm max-w-[234px] truncate" style={{ color: COLORS.textPrimary }}>
                    {item.title || '—'}
                  </td>
                  <td className="px-4 py-3 text-center text-sm" style={{ color: COLORS.textSecondary }}>
                    {item.quantityOrdered ?? 0}
                  </td>
                  <td className="px-4 py-3 text-center text-sm" style={{ color: COLORS.textSecondary }}>
                    {item.quantityShipped ?? 0}
                  </td>
                  <td className="px-4 py-3 text-right text-sm font-medium" style={{ color: COLORS.textPrimary }}>
                    {priceDisplay(item.itemPrice)}
                  </td>
                </tr>
              ))}

              {items.length === 0 && !loading && (
                <tr>
                  <td colSpan={6} className="px-4 py-4 text-center" style={{ color: COLORS.textSecondary }}>
                    {itemsFetched ? 'No items found.' : "Item details haven't been loaded for this order yet."}
                  </td>
                </tr>
              )}

              {loading && (
                <tr>
                  <td colSpan={6} className="px-4 py-4 text-center" style={{ color: COLORS.textSecondary }}>
                    Loading items...
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {hasMore && !loading && (
            <div className="flex justify-center py-2" style={{ borderTop: `1px solid ${COLORS.border}` }}>
              <button
                onClick={fetchItems}
                className="text-xs font-medium px-4 py-1.5 rounded-md transition-colors"
                style={{ color: '#F2686C' }}
                onMouseEnter={(e) => e.currentTarget.style.background = 'rgba(229, 72, 77,.1)'}
                onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
              >
                Load More Items
              </button>
            </div>
          )}
        </div>
      </td>
    </tr>
  );
};

// ─── Helper: find the nearest scrollable ancestor ──────────────────────────
function getScrollParent(node) {
  let el = node?.parentElement;
  while (el) {
    const { overflowY } = window.getComputedStyle(el);
    if (overflowY === 'auto' || overflowY === 'scroll') return el;
    el = el.parentElement;
  }
  return window;
}

// ─── Main component ────────────────────────────────────────────────────────
const RecentOrders = () => {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [expandedOrderId, setExpandedOrderId] = useState(null);

  const [autoSendEnabled, setAutoSendEnabled] = useState(false);
  const [autoSendLoading, setAutoSendLoading] = useState(true);
  const [summary, setSummary] = useState(null);
  // 'eligible' = only orders a request can be sent for (oldest first, window closing soonest);
  // 'all' = every order, newest first. Opens on 'eligible' so the seller sees what to act on.
  const [filter, setFilter] = useState('eligible');
  const [eligibleTotal, setEligibleTotal] = useState(null);

  const filterRef = useRef('eligible');
  const requestRef = useRef(0);
  const pageRef = useRef(0);
  const hasMoreRef = useRef(true);
  const loadingRef = useRef(false);
  const initialLoadDone = useRef(false);
  const bottomRef = useRef(null);

  const fetchNextPage = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current) return;

    loadingRef.current = true;
    setLoading(true);
    setError(null);

    const nextPage = pageRef.current + 1;
    const wanted = filterRef.current;
    const token = requestRef.current;

    try {
      const res = await axios.get(
        `${import.meta.env.VITE_BASE_URI}/api/review/recent-orders`,
        { withCredentials: true, params: { page: nextPage, limit: ORDERS_PAGE_SIZE, filter: wanted } }
      );
      // The seller switched the filter while this was loading: drop the stale answer.
      if (token !== requestRef.current) return;

      if (res?.data?.success) {
        const { orders: newOrders, hasMore } = res.data;
        pageRef.current = nextPage;
        hasMoreRef.current = !!hasMore;
        if (wanted === 'eligible') setEligibleTotal(res.data.total ?? null);
        // Nothing can be sent right now: open on all orders instead of an empty list.
        if (wanted === 'eligible' && nextPage === 1 && !res.data.total && !userPickedFilter.current) {
          loadingRef.current = false;
          selectFilter('all');
          return;
        }
        setOrders((prev) => (nextPage === 1 ? newOrders : [...prev, ...(newOrders || [])]));
      } else {
        hasMoreRef.current = false;
        setError(res?.data?.error || 'Failed to load recent orders');
      }
    } catch (err) {
      if (token !== requestRef.current) return;
      hasMoreRef.current = false;
      setError(err?.response?.data?.error || err.message || 'Failed to load recent orders');
    } finally {
      if (token === requestRef.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const userPickedFilter = useRef(false);

  // Switch the list (resets paging and fetches page 1 of the new list).
  function selectFilter(next) {
    filterRef.current = next;
    requestRef.current += 1;
    pageRef.current = 0;
    hasMoreRef.current = true;
    loadingRef.current = false;
    setFilter(next);
    setOrders([]);
    setExpandedOrderId(null);
    setError(null);
    fetchNextPage();
  }

  // Initial load
  useEffect(() => {
    if (!initialLoadDone.current) {
      initialLoadDone.current = true;
      fetchNextPage();
    }
  }, [fetchNextPage]);

  // The four numbers at the top (GET /api/review/summary)
  useEffect(() => {
    let cancelled = false;
    axios.get(`${import.meta.env.VITE_BASE_URI}/api/review/summary`, { withCredentials: true })
      .then((res) => { if (!cancelled && res?.data?.success) setSummary(res.data); })
      .catch(() => { /* boxes stay as "not available" */ });
    return () => { cancelled = true; };
  }, []);

  // Fetch auto-send toggle status
  useEffect(() => {
    const fetchAuthStatus = async () => {
      try {
        const res = await axios.get(
          `${import.meta.env.VITE_BASE_URI}/api/review/review-auth-status`,
          { withCredentials: true }
        );
        if (res?.data?.success) {
          setAutoSendEnabled(!!res.data.reviewRequestAuthStatus);
        }
      } catch {
        // leave default false
      } finally {
        setAutoSendLoading(false);
      }
    };
    fetchAuthStatus();
  }, []);

  const handleToggleAutoSend = async () => {
    const newValue = !autoSendEnabled;
    setAutoSendLoading(true);
    try {
      const res = await axios.patch(
        `${import.meta.env.VITE_BASE_URI}/api/review/review-auth-status`,
        { enabled: newValue },
        { withCredentials: true }
      );
      if (res?.data?.success) {
        setAutoSendEnabled(res.data.reviewRequestAuthStatus);
      }
    } catch (err) {
      const msg = err?.response?.data?.error || 'Failed to update';
      setError(msg);
    } finally {
      setAutoSendLoading(false);
    }
  };

  // Scroll-based pagination: listen on the real scrollable ancestor
  useEffect(() => {
    const sentinel = bottomRef.current;
    if (!sentinel) return;

    const scrollParent = getScrollParent(sentinel);

    const handleScroll = () => {
      if (loadingRef.current || !hasMoreRef.current) return;

      let nearBottom = false;
      if (scrollParent === window) {
        nearBottom =
          window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 200;
      } else {
        nearBottom =
          scrollParent.scrollTop + scrollParent.clientHeight >= scrollParent.scrollHeight - 200;
      }

      if (nearBottom) fetchNextPage();
    };

    const target = scrollParent === window ? window : scrollParent;
    target.addEventListener('scroll', handleScroll, { passive: true });
    return () => target.removeEventListener('scroll', handleScroll);
  }, [fetchNextPage]);

  const toggleExpand = (orderId) => {
    setExpandedOrderId((prev) => (prev === orderId ? null : orderId));
  };

  const COL_COUNT = 8;
  const eligibleCount = eligibleTotal ?? (Number.isFinite(summary?.eligibleNow) ? summary.eligibleNow : null);
  const tabs = [
    { key: 'eligible', label: 'Can be sent', count: eligibleCount },
    { key: 'all', label: 'All orders', count: null },
  ];

  return (
    <div className="min-h-screen w-full" style={{ background: COLORS.bgBase, color: COLORS.textPrimary }}>
      <div className="p-2 md:p-3" style={{ display: 'flex', flexDirection: 'column', gap: '18px', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '21.6px' }}>
          <div>
            <h1 style={{ margin: '0 0 3.6px', fontSize: '1.5rem', lineHeight: '28.8px', fontWeight: 600, letterSpacing: '-0.02em', color: COLORS.textPrimary }}>Review Requests</h1>
            <p style={{ margin: 0, color: COLORS.textSecondary, fontSize: '0.875rem', maxWidth: '76ch' }}>
              Amazon lets you ask for a review between 5 and 30 days after delivery — once per order. Outside that window the button disappears.
            </p>
            <MarketplaceSwitcher className="mt-3 inline-block" />
          </div>
          <div style={{ ...BOX, flex: 'none', minWidth: '270px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10.8px', marginBottom: '6.3px' }}>
              <span style={{ fontSize: '0.875rem', fontWeight: 600, flex: 1, color: COLORS.textPrimary }}>Auto review requests</span>
              <button
                onClick={handleToggleAutoSend}
                disabled={autoSendLoading}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${autoSendLoading ? 'opacity-50 cursor-not-allowed' : ''}`}
                style={{ background: autoSendEnabled ? 'rgba(18, 183, 106,.5)' : COLORS.borderStrong }}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 rounded-full shadow-lg transform transition-transform duration-200 ease-in-out ${autoSendEnabled ? 'translate-x-5' : 'translate-x-0'}`}
                  style={{ background: autoSendEnabled ? COLORS.good : COLORS.textMuted }}
                />
              </button>
              <span style={{ fontSize: '0.75rem', fontWeight: 600, color: COLORS.textSecondary, width: '19.8px' }}>{autoSendEnabled ? 'On' : 'Off'}</span>
            </div>
            <p style={{ margin: 0, fontSize: '0.75rem', lineHeight: '16.2px', color: COLORS.textMuted }}>
              We send a request on day 6 after delivery for every eligible order, and skip anything with an open return or A-to-Z claim.
            </p>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10.8px' }}>
          {reviewSummaryBoxes(summary).map((kpi) => (
            <div key={kpi.label} style={{ ...BOX, minHeight: '100.8px' }}>
              <div style={{ fontSize: '0.6875rem', fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase', color: COLORS.textSecondary, marginBottom: '7.2px' }}>
                {kpi.label}
              </div>
              <div style={{ fontSize: '1.3125rem', fontWeight: 700, color: kpi.value === null ? COLORS.textMuted : COLORS.textPrimary, fontVariantNumeric: 'tabular-nums' }}>
                {kpi.value === null ? '—' : kpi.value.toLocaleString()}
              </div>
              <div style={{ fontSize: '0.75rem', color: COLORS.textMuted, marginTop: '5.4px' }}>{kpi.note}</div>
            </div>
          ))}
        </div>

        <div style={{ border: `1px solid ${COLORS.border}`, borderRadius: '10px', background: COLORS.surface, overflow: 'hidden' }}>
          <div style={{ padding: '11.7px 16.2px', borderBottom: `1px solid ${COLORS.border}`, display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
            <div role="tablist" aria-label="Orders to show" style={{ display: 'inline-flex', gap: '6px' }}>
              {tabs.map((t) => {
                const active = filter === t.key;
                return (
                  <button
                    key={t.key}
                    role="tab"
                    aria-selected={active}
                    onClick={() => { userPickedFilter.current = true; if (!active) selectFilter(t.key); }}
                    className="px-3 py-1.5 rounded-md text-[0.8125rem] font-semibold transition-colors"
                    style={{
                      background: active ? 'rgba(229, 72, 77,.14)' : 'transparent',
                      color: active ? '#F2686C' : COLORS.textSecondary,
                      border: `1px solid ${active ? 'rgba(229, 72, 77,.4)' : COLORS.border}`,
                    }}
                  >
                    {t.label}{t.count !== null ? ` (${t.count.toLocaleString()})` : ''}
                  </button>
                );
              })}
            </div>
            <span style={{ fontSize: '0.8125rem', color: COLORS.textSecondary }}>
              {filter === 'eligible'
                ? 'Oldest first, so the orders whose window closes soonest are at the top.'
                : 'Most recent orders first. Eligibility is calculated from the delivery date, not the order date.'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="bb-table bb-table-roomy min-w-full text-sm">
              <thead style={{ background: COLORS.surfaceElevated }}>
                <tr>
                  <th className="w-8" style={{ borderBottom: `1px solid ${COLORS.border}` }} />
                  <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Order ID</th>
                  <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Purchase Date</th>
                  <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Items</th>
                  <th className="px-4 py-3 text-right font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Total</th>
                  <th className="px-4 py-3 text-center font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Can Request Review</th>
                  <th className="px-4 py-3 text-center font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Review Status</th>
                  <th className="px-4 py-3 text-left font-semibold uppercase tracking-wide" style={{ color: COLORS.textMuted, fontSize: '0.6875rem', borderBottom: `1px solid ${COLORS.border}` }}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order, idx) => {
                  const id = order._id || order.amazonOrderId || idx;
                  const isExpanded = expandedOrderId === order.amazonOrderId;
                  const purchaseDate = order.purchaseDate
                    ? new Date(order.purchaseDate).toLocaleString()
                    : '—';
                  const total = formatOrderMoney(order.orderTotalAmount, order.orderTotalCurrencyCode);
                  // Three states: Amazon said yes / Amazon said no / not asked yet. `canRequestReview`
                  // alone made "not asked yet" look like "Amazon said no".
                  const eligibilityState = order.eligibilityState
                    || (order.canRequestReview ? 'eligible' : 'ineligible');
                  const canRequestStyle = eligibilityState === 'eligible'
                    ? { background: 'rgba(18, 183, 106,.14)', color: COLORS.good }
                    : { background: 'rgba(154, 164, 178,.14)', color: COLORS.textSecondary };
                  const eligibilityLabel = eligibilityBadge(order).label;
                  const statusConfig = REVIEW_STATUS_CONFIG[order.reviewRequestStatus] || REVIEW_STATUS_CONFIG.not_requested;

                  return (
                    <Fragment key={id}>
                      <tr
                        className="transition-colors cursor-pointer hover:bg-[#1B202A]"
                        style={{ borderBottom: `1px solid ${COLORS.border}`, background: isExpanded ? COLORS.surfaceElevated : 'transparent' }}
                        onClick={() => toggleExpand(order.amazonOrderId)}
                      >
                        <td className="pl-3 pr-1 py-3.5" style={{ color: COLORS.textMuted }}>
                          {isExpanded
                            ? <ChevronDown className="w-4 h-4" />
                            : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-sm" style={{ color: COLORS.textSecondary, fontVariantNumeric: 'tabular-nums' }}>{order.amazonOrderId}</td>
                        <td className="px-4 py-3.5 text-sm" style={{ color: COLORS.textSecondary }}>{purchaseDate}</td>
                        <td className="px-4 py-3.5 text-sm" style={{ color: COLORS.textPrimary }}><span title={Number.isFinite(order.itemCount) ? undefined : "Item details haven't been loaded for this order yet"}>{formatItemCount(order.itemCount)}</span></td>
                        <td className="px-4 py-3.5 text-right text-sm" style={{ color: COLORS.textPrimary, fontVariantNumeric: 'tabular-nums' }}>{total}</td>
                        <td className="px-4 py-3.5 text-center">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.75rem] font-semibold" style={canRequestStyle}>
                            {eligibilityLabel}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-sm text-center" style={{ color: COLORS.textSecondary }}>
                          {statusConfig.label}
                        </td>
                        <td className="px-4 py-3.5 text-xs" style={{ color: COLORS.textSecondary, minWidth: '198px', maxWidth: '288px' }}>
                          {order.notEligibleReason || (order.canRequestReview ? 'Ready to send' : '—')}
                        </td>
                      </tr>
                      {isExpanded && (
                        <OrderItemsPanel key={`items-${order.amazonOrderId}`} amazonOrderId={order.amazonOrderId} />
                      )}
                    </Fragment>
                  );
                })}

                {orders.length === 0 && !loading && !error && (
                  <tr>
                    <td colSpan={COL_COUNT} className="px-4 py-10 text-center text-sm" style={{ color: COLORS.textSecondary }}>
                      {filter === 'eligible' ? 'No orders can be sent right now. Switch to "All orders" to see every order.' : 'No recent orders found.'}
                    </td>
                  </tr>
                )}

                {error && (
                  <tr>
                    <td colSpan={COL_COUNT} className="px-4 py-4 text-center text-sm" style={{ color: '#F2686C' }}>
                      {error}
                    </td>
                  </tr>
                )}

                {loading && (
                  <tr>
                    <td colSpan={COL_COUNT} className="px-4 py-4 text-center text-sm" style={{ color: COLORS.textSecondary }}>
                      Loading...
                    </td>
                  </tr>
                )}

                {!loading && !hasMoreRef.current && orders.length > 0 && (
                  <tr>
                    <td colSpan={COL_COUNT} className="px-4 py-4 text-center text-xs" style={{ color: COLORS.textMuted }}>
                      You've reached the end of recent orders.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Bottom sentinel for scroll detection */}
          <div ref={bottomRef} className="h-1" />
        </div>
      </div>
    </div>
  );
};

export default RecentOrders;
