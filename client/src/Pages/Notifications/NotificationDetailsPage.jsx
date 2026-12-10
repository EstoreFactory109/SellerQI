import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useDispatch } from 'react-redux';
import { ArrowLeft, Bell } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { markAsRead } from '../../redux/slices/notificationsSlice.js';
import { COLORS, SectionBox, CardHeading } from '../../Components/Shared/index.js';

function getAlertTitle(alertType) {
  if (alertType === 'ProductContentChange') return 'Product content change';
  if (alertType === 'BuyBoxMissing') return 'Buy box missing';
  if (alertType === 'NegativeReviews') return 'Negative reviews';
  if (alertType === 'APlusMissing') return 'A+ content missing';
  if (alertType === 'ConversionRates') return 'Conversion rates';
  return 'Alert';
}

// Bid Bison's tinted tag: soft colour behind the label, no hard border.
function getTypeTone(alertType) {
  if (alertType === 'ProductContentChange') return { fg: '#F5A524', bg: 'rgba(245, 165, 36, 0.14)' };
  if (alertType === 'BuyBoxMissing') return { fg: '#F2686C', bg: 'rgba(229, 72, 77, 0.14)' };
  if (alertType === 'NegativeReviews') return { fg: '#F2686C', bg: 'rgba(229, 72, 77, 0.14)' };
  if (alertType === 'APlusMissing') return { fg: '#12B76A', bg: 'rgba(18, 183, 106, 0.14)' };
  if (alertType === 'ConversionRates') return { fg: '#F2686C', bg: 'rgba(229, 72, 77, 0.14)' };
  return { fg: '#D5DAE1', bg: '#242A35' };
}

function formatDate(createdAt) {
  if (!createdAt) return '—';
  return new Date(createdAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export default function NotificationDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [alert, setAlert] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!id) {
      setError('Invalid notification ID');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    axiosInstance
      .get(`/api/alerts/${id}`)
      .then((res) => {
        const data = res.data?.data;
        if (data) {
          setAlert(data);
          if (!data.viewed) {
            dispatch(markAsRead(id));
            axiosInstance.patch(`/api/alerts/${id}/viewed`).catch(() => {});
          }
        } else {
          setError('Alert not found');
        }
      })
      .catch((err) => {
        const msg = err?.response?.data?.message ?? err?.message ?? 'Failed to load notification';
        setError(msg);
        if (err?.response?.status === 404) setError('Notification not found');
      })
      .finally(() => setLoading(false));
  }, [id, dispatch]);

  const handleBack = () => {
    navigate('/seller-central-checker/notifications');
  };

  if (loading) {
    return (
      <div className="min-h-screen w-full p-2 md:p-3 font-sans" style={{ background: COLORS.bgBase }}>
        <div style={{ maxWidth: '1260px', margin: '0 auto' }}>
          <SectionBox>
            <div role="status" aria-label="Loading notification details" className="animate-pulse">
              <span className="sr-only">Loading notification details...</span>
              <div className="h-6 rounded w-1/4 mb-3" style={{ background: COLORS.surfaceElevated }} />
              <div className="h-4 rounded w-1/3 mb-6" style={{ background: COLORS.surfaceElevated }} />
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-12 rounded mb-2" style={{ background: COLORS.surfaceElevated }} />
              ))}
            </div>
          </SectionBox>
        </div>
      </div>
    );
  }

  if (error || !alert) {
    return (
      <div className="min-h-screen w-full p-2 md:p-3 font-sans" style={{ background: COLORS.bgBase }}>
        <div style={{ maxWidth: '1260px', margin: '0 auto' }}>
          <button
            type="button"
            onClick={handleBack}
            className="bb-btn-gray flex items-center gap-2 px-3.5 py-2 text-[0.8125rem] mb-4"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to notifications
          </button>
          <div className="p-6 text-center" style={{ border: '1px dashed rgba(229, 72, 77, 0.5)', borderRadius: 7.2, background: 'rgba(229, 72, 77, 0.08)' }}>
            <p className="m-0 text-[0.9375rem] text-[#F2686C] font-medium">{error || 'Notification not found'}</p>
          </div>
        </div>
      </div>
    );
  }

  const alertType = alert.alertType;
  const products = Array.isArray(alert.products) ? alert.products : [];
  const conversionRates = Array.isArray(alert.conversionRates) ? alert.conversionRates : [];
  const title = getAlertTitle(alertType);

  // Table columns and rows by alert type
  const renderTable = () => {
    // Conversion rates: date-wise table
    if (alertType === 'ConversionRates') {
      const rows = conversionRates.length > 0
        ? [...conversionRates].sort((a, b) => (a.date || '').localeCompare(b.date || ''))
        : [];
      if (rows.length === 0) {
        return (
          <p className="m-0 text-[0.875rem] text-[#9AA4B2] py-6 text-center">No conversion rate data for this alert.</p>
        );
      }
      return (
        <div className="rounded-lg border border-[#2E3542] w-full overflow-hidden">
          <table className="bb-table w-full" style={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: '6%' }} />
              <col style={{ width: '22%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '22%' }} />
              <col style={{ width: '15%' }} />
              <col style={{ width: '15%' }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="text-left">#</th>
                <th scope="col" className="text-left">Date</th>
                <th scope="col" className="text-right">Sessions</th>
                <th scope="col" className="text-right">Conversion rate (%)</th>
                <th scope="col" className="text-right">Page views</th>
                <th scope="col" className="text-right">Units ordered</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => (
                <tr key={idx}>
                  <td className="text-[#9AA4B2]">{idx + 1}</td>
                  <td className="text-[#F8FAFC]">{row.date ?? '—'}</td>
                  <td className="text-right tabular-nums text-[#D5DAE1]">{row.sessions != null ? Number(row.sessions).toLocaleString() : '—'}</td>
                  <td className="text-right tabular-nums text-[#D5DAE1]">{row.conversionRate != null ? Number(row.conversionRate).toFixed(2) : '—'}</td>
                  <td className="text-right tabular-nums text-[#D5DAE1]">{row.pageViews != null ? Number(row.pageViews).toLocaleString() : '—'}</td>
                  <td className="text-right tabular-nums text-[#D5DAE1]">{row.unitsOrdered != null ? Number(row.unitsOrdered).toLocaleString() : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (products.length === 0) {
      return (
        <p className="m-0 text-[0.875rem] text-[#9AA4B2] py-6 text-center">No product details for this alert.</p>
      );
    }

    if (alertType === 'ProductContentChange') {
      return (
        <div className="rounded-lg border border-[#2E3542] w-full overflow-hidden">
          <table className="bb-table w-full" style={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: '4%' }} />
              <col style={{ width: '32%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '22%' }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="text-left">#</th>
                <th scope="col" className="text-left">Product name</th>
                <th scope="col" className="text-left">ASIN</th>
                <th scope="col" className="text-left">SKU</th>
                <th scope="col" className="text-left">Change types</th>
                <th scope="col" className="text-left">Message</th>
              </tr>
            </thead>
            <tbody>
              {products.map((row, idx) => (
                <tr key={idx}>
                  <td className="text-[#9AA4B2]">{idx + 1}</td>
                  <td className="text-[#F8FAFC] break-words">{row.title ?? '—'}</td>
                  <td className="text-[#F8FAFC] break-all">{row.asin ?? '—'}</td>
                  <td className="text-[#D5DAE1] break-all">{row.sku ?? '—'}</td>
                  <td className="text-[#D5DAE1] break-words">
                    {Array.isArray(row.changeTypes) && row.changeTypes.length
                      ? row.changeTypes.join(', ')
                      : '—'}
                  </td>
                  <td className="text-[#9AA4B2] break-words">{row.message ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (alertType === 'NegativeReviews') {
      return (
        <div className="rounded-lg border border-[#2E3542] w-full overflow-hidden">
          <table className="bb-table w-full" style={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: '4%' }} />
              <col style={{ width: '30%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '20%' }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="text-left">#</th>
                <th scope="col" className="text-left">Product name</th>
                <th scope="col" className="text-left">ASIN</th>
                <th scope="col" className="text-left">SKU</th>
                <th scope="col" className="text-left">Rating</th>
                <th scope="col" className="text-left">Review count</th>
                <th scope="col" className="text-left">Message</th>
              </tr>
            </thead>
            <tbody>
              {products.map((row, idx) => (
                <tr key={idx}>
                  <td className="text-[#9AA4B2]">{idx + 1}</td>
                  <td className="text-[#F8FAFC] break-words">{row.title ?? '—'}</td>
                  <td className="text-[#F8FAFC] break-all">{row.asin ?? '—'}</td>
                  <td className="text-[#D5DAE1] break-all">{row.sku ?? '—'}</td>
                  <td className="text-[#D5DAE1]">{row.rating != null ? row.rating : '—'}</td>
                  <td className="text-[#D5DAE1]">{row.reviewCount != null ? row.reviewCount : '—'}</td>
                  <td className="text-[#9AA4B2] break-words">{row.message ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    // BuyBoxMissing, APlusMissing, or other product-based
    return (
      <div className="rounded-lg border border-[#2E3542] w-full overflow-hidden">
        <table className="bb-table w-full" style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: '4%' }} />
            <col style={{ width: '36%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '32%' }} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="text-left">#</th>
              <th scope="col" className="text-left">Product name</th>
              <th scope="col" className="text-left">ASIN</th>
              <th scope="col" className="text-left">SKU</th>
              <th scope="col" className="text-left">Message</th>
            </tr>
          </thead>
          <tbody>
            {products.map((row, idx) => (
              <tr key={idx}>
                <td className="text-[#9AA4B2]">{idx + 1}</td>
                <td className="text-[#F8FAFC] break-words">{row.title ?? '—'}</td>
                <td className="text-[#F8FAFC] break-all">{row.asin ?? '—'}</td>
                <td className="text-[#D5DAE1] break-all">{row.sku ?? '—'}</td>
                <td className="text-[#9AA4B2] break-words">{row.message ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const tone = getTypeTone(alertType);
  const tableHeading = alertType === 'ConversionRates'
    ? `Conversion rates by date (${conversionRates.length} day${conversionRates.length === 1 ? '' : 's'})`
    : `Products (${products.length})`;

  return (
    <div className="min-h-screen w-full p-2 md:p-3 font-sans" style={{ background: COLORS.bgBase }}>
      <div style={{ maxWidth: '1260px', margin: '0 auto' }}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4 px-1">
          <p className="m-0" style={{ color: COLORS.textMuted, fontSize: '0.7719rem' }}>Complete details for this alert</p>
          <button
            type="button"
            onClick={handleBack}
            className="bb-btn-gray flex items-center gap-2 px-3.5 py-2 text-[0.8125rem]"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to notifications
          </button>
        </div>

        <SectionBox className="mb-4">
          <CardHeading
            className="mb-4"
            title="Notification details"
            subtitle={formatDate(alert.createdAt)}
            right={(
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[0.875rem] font-semibold" style={{ background: tone.bg, color: tone.fg }}>
                <Bell className="w-4 h-4" />
                {title}
              </span>
            )}
          />
          <div className="pt-4" style={{ borderTop: '1px dashed #3A4352' }}>
            {alert.message && (
              <p className="m-0 mb-4 px-4 py-3 text-[0.875rem] text-[#D5DAE1]" style={{ border: '1px dashed #3A4352', borderRadius: 7.2, background: COLORS.surfaceElevated }}>{alert.message}</p>
            )}
            <h2 className="m-0 mb-3 text-[1rem] font-bold text-[#F8FAFC]">
              {tableHeading}
            </h2>
            {renderTable()}
          </div>
        </SectionBox>
      </div>
    </div>
  );
}
