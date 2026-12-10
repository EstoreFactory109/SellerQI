import React, { useState, useEffect, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { Bell } from 'lucide-react';
import { motion } from 'framer-motion';
import { COLORS, SectionBox, CardHeading } from '../../Components/Shared/index.js';
import axiosInstance from '../../config/axios.config.js';
import { markAsRead } from '../../redux/slices/notificationsSlice.js';

const PAGE_SIZE = 20;

// Map API alert to notification shape; include full alert data for detail view
function mapAlertToNotification(alert) {
  const defaultTitle = alert.alertType === 'ProductContentChange' ? 'Product content change' : alert.alertType === 'BuyBoxMissing' ? 'Buy box missing' : alert.alertType === 'APlusMissing' ? 'A+ content missing' : alert.alertType === 'NegativeReviews' ? 'Negative reviews' : 'Alert';
  return {
    id: alert._id,
    alertId: alert._id,
    type: 'alert',
    alertType: alert.alertType,
    title: alert.message || defaultTitle,
    message: alert.message || '',
    timestamp: alert.createdAt || new Date().toISOString(),
    isRead: alert.viewed === true,
    products: Array.isArray(alert.products) ? alert.products : [],
    metadata: alert.metadata,
  };
}

function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

function typeLabel(notification) {
  if (notification.type !== 'alert') return 'Alert';
  if (notification.alertType === 'ProductContentChange') return 'Content';
  if (notification.alertType === 'BuyBoxMissing') return 'Buy box';
  if (notification.alertType === 'NegativeReviews') return 'Reviews';
  if (notification.alertType === 'APlusMissing') return 'A+ missing';
  return 'Alert';
}

// Bid Bison's tinted tag (antd Tag, no border) and the tinted icon square next to each row.
const TONES = {
  amber: { fg: '#F5A524', bg: 'rgba(245, 165, 36, 0.14)' },
  red: { fg: '#F2686C', bg: 'rgba(229, 72, 77, 0.14)' },
  blue: { fg: '#2E90FA', bg: 'rgba(46, 144, 250, 0.14)' },
  green: { fg: '#12B76A', bg: 'rgba(18, 183, 106, 0.14)' },
  gray: { fg: '#D5DAE1', bg: '#242A35' },
};

function typeTone(notification) {
  if (notification.type !== 'alert') return TONES.gray;
  if (notification.alertType === 'ProductContentChange') return TONES.amber;
  if (notification.alertType === 'BuyBoxMissing') return TONES.blue;
  if (notification.alertType === 'NegativeReviews') return TONES.red;
  if (notification.alertType === 'APlusMissing') return TONES.green;
  return TONES.gray;
}

// Short title for compact display
function getDisplayTitle(notification) {
  if (notification.alertType === 'ProductContentChange') return 'Content change detected';
  if (notification.alertType === 'BuyBoxMissing') return 'Buy box missing';
  if (notification.alertType === 'NegativeReviews') return 'Negative reviews detected';
  if (notification.alertType === 'APlusMissing') return 'A+ content missing';
  return notification.title;
}

// One-line summary: only product count (no ASINs or product-level detail)
function getSummaryLine(notification) {
  const products = notification.products || [];
  const count = products.length;
  if (count === 0) return null;
  return count === 1 ? '1 product' : `${count} products`;
}

const NotificationsPage = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [notifications, setNotifications] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);

  const fetchPage = useCallback(async (skip) => {
    const res = await axiosInstance.get('/api/alerts', { params: { limit: PAGE_SIZE, skip } });
    const data = res.data?.data;
    const alerts = Array.isArray(data?.alerts) ? data.alerts : [];
    const totalCount = typeof data?.total === 'number' ? data.total : 0;
    return { alerts: alerts.map(mapAlertToNotification), total: totalCount };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const markedViewedId = location.state?.markedViewedId;
    fetchPage(0)
      .then(({ alerts, total: t }) => {
        if (!cancelled) {
          // If we navigated from dropdown after clicking an alert, show that item as viewed
          const list = markedViewedId
            ? alerts.map((n) => (String(n.id) === String(markedViewedId) ? { ...n, isRead: true } : n))
            : alerts;
          setNotifications(list);
          setTotal(t);
          // Clear navigation state so refresh doesn't re-apply
          if (markedViewedId) {
            navigate(location.pathname, { replace: true, state: {} });
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err?.response?.data?.message || 'Failed to load notifications');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only run on mount; location.state read inside
  }, [fetchPage]);

  const loadMore = () => {
    if (loadingMore || notifications.length >= total) return;
    setLoadingMore(true);
    fetchPage(notifications.length)
      .then(({ alerts, total: t }) => {
        setNotifications((prev) => [...prev, ...alerts]);
        setTotal(t);
      })
      .catch(() => {})
      .finally(() => setLoadingMore(false));
  };

  const handleItemClick = (notification) => {
    if (notification.type !== 'alert' || !notification.alertId) return;

    // Update viewed status if not already read
    if (!notification.isRead) {
      const idToMatch = String(notification.id);
      setNotifications((prev) =>
        prev.map((n) => (String(n.id) === idToMatch ? { ...n, isRead: true } : n))
      );
      dispatch(markAsRead(notification.id));
      axiosInstance.patch(`/api/alerts/${notification.alertId}/viewed`).catch(() => {});
    }

    // Navigate to notification details page
    navigate(`/seller-central-checker/notification-details/${notification.alertId}`);
  };

  const hasMore = notifications.length < total;

  return (
    <div className="min-h-screen w-full p-2 md:p-3 font-sans" style={{ background: COLORS.bgBase }}>
      <div style={{ maxWidth: '1260px', margin: '0 auto' }}>
        <SectionBox>
          <CardHeading
            className="mb-4"
            title="Notifications"
            subtitle="All your alerts in one place"
            right={!loading && !error && total > 0 ? (
              <span className="pt-1.5" style={{ color: COLORS.textMuted, fontSize: '0.7719rem' }}>
                {`Showing ${notifications.length.toLocaleString()} of ${total.toLocaleString()}`}
              </span>
            ) : null}
          />
          <div className="pt-4" style={{ borderTop: '1px dashed #3A4352' }}>
            {loading ? (
              <div role="status" aria-label="Loading notifications">
                <span className="sr-only">Loading notifications...</span>
                <div className="rounded-lg border overflow-hidden" style={{ borderColor: COLORS.border }}>
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="flex items-center gap-4 px-4 py-4 animate-pulse" style={i < 4 ? { borderBottom: `1px solid ${COLORS.border}` } : undefined}>
                      <div className="w-11 h-11 rounded-lg flex-shrink-0" style={{ background: COLORS.surfaceElevated }} />
                      <div className="flex-1 min-w-0">
                        <div className="h-4 rounded w-1/3 mb-2" style={{ background: COLORS.surfaceElevated }} />
                        <div className="h-3 rounded w-1/5" style={{ background: COLORS.surfaceElevated }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : error ? (
              <div className="p-6 text-center" style={{ border: '1px dashed rgba(229, 72, 77, 0.5)', borderRadius: 7.2, background: 'rgba(229, 72, 77, 0.08)' }}>
                <p className="m-0 text-[0.9375rem] font-medium text-[#F2686C]">{error}</p>
              </div>
            ) : notifications.length === 0 ? (
              <div className="py-12 text-center">
                <div className="w-14 h-14 rounded-xl flex items-center justify-center mx-auto mb-4" style={{ background: COLORS.surfaceElevated, border: '1px dashed #3A4352' }}>
                  <Bell className="w-6 h-6 text-[#6F7887]" />
                </div>
                <h4 className="m-0 mb-1 text-[1rem] font-bold text-[#D5DAE1]">No notifications yet</h4>
                <p className="m-0 text-[0.875rem] text-[#9AA4B2]">You're all caught up. New notifications will appear here.</p>
              </div>
            ) : (
              <>
                <div className="rounded-lg border overflow-hidden" style={{ borderColor: COLORS.border }}>
                  {notifications.map((notification, index) => {
                    const tone = typeTone(notification);
                    return (
                      <motion.div
                        key={notification.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.2, delay: Math.min(index * 0.03, 0.3) }}
                        onClick={() => handleItemClick(notification)}
                        className="flex flex-wrap items-center gap-4 px-4 py-4 cursor-pointer transition-colors hover:!bg-[#1B202A] [&:not(:last-child)]:border-b"
                        style={{
                          borderColor: COLORS.border,
                          background: !notification.isRead ? 'rgba(229, 72, 77, 0.06)' : 'transparent',
                        }}
                      >
                        <span
                          className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0"
                          style={{ background: tone.bg, color: tone.fg }}
                        >
                          <Bell className="w-5 h-5" />
                        </span>
                        <div className="flex-1 min-w-[198px]">
                          <h4 className="m-0 text-[1rem] font-semibold" style={{ color: !notification.isRead ? '#F8FAFC' : '#D5DAE1' }}>
                            {getDisplayTitle(notification)}
                          </h4>
                          {getSummaryLine(notification) && (
                            <p className="m-0 mt-1 text-[0.875rem] text-[#9AA4B2]">{getSummaryLine(notification)}</p>
                          )}
                          {notification.message && notification.message !== getDisplayTitle(notification) && !getSummaryLine(notification) && (
                            <p className="m-0 mt-1 text-[0.875rem] text-[#9AA4B2] whitespace-pre-wrap">{notification.message}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-3 flex-shrink-0 ml-auto">
                          <span className="text-[0.8125rem] text-[#9AA4B2]">
                            {formatTimestamp(notification.timestamp)}
                          </span>
                          <span className="text-[0.8125rem] px-2.5 py-1 rounded-md font-semibold" style={{ background: tone.bg, color: tone.fg }}>
                            {typeLabel(notification)}
                          </span>
                          {!notification.isRead && (
                            <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: COLORS.accent }} aria-label="Unread" />
                          )}
                        </div>
                      </motion.div>
                    );
                  })}
                </div>

                {hasMore && (
                  <div className="mt-5 flex justify-center">
                    <button
                      type="button"
                      onClick={loadMore}
                      disabled={loadingMore}
                      className="bb-btn-gray px-6 py-2.5 text-[0.875rem]"
                    >
                      {loadingMore ? 'Loading...' : 'Load more'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </SectionBox>
      </div>
    </div>
  );
};

export default NotificationsPage;
