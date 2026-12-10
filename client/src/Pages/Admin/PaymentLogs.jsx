import React, { useState, useEffect } from 'react';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination } from '../../Components/Shared/index.js';
import { Badge, LoadingBlock, ErrorBox, EmptyState } from './bbConsole.jsx';

const AdminPaymentLogs = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [eventFilter, setEventFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const fetchData = async () => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (eventFilter) params.set('eventType', eventFilter);
      if (statusFilter) params.set('status', statusFilter);
      const res = await axiosInstance.get(`/app/auth/admin/payment-logs?${params}`);
      if (res.data?.statusCode === 200) setData(res.data.data);
      else setError(res.data?.message || 'Failed to load');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load payment logs');
      if (err.response?.status === 401) window.location.href = '/admin-login';
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [page, limit, eventFilter, statusFilter]);

  const formatDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

  return (
    <div className="bb-con p-4 md:p-6 max-w-[1440px] mx-auto w-full">
      {error && (
        <ErrorBox message={error} onRetry={fetchData} className="mb-6" />
      )}

      {data?.failedPaymentsSummary?.length > 0 && (
        <div className="bb-con-card p-5 mb-6">
          <h2 className="bb-con-title mb-3">Failed payments (last 30 days)</h2>
          <div className="flex flex-wrap gap-2">
            {data.failedPaymentsSummary.map((f, i) => (
              <div key={i} className="bb-con-box px-3 py-2 text-[0.8125rem] text-gray-300">
                {f._id?.paymentGateway} / {f._id?.errorCode}: {f.count}
              </div>
            ))}
          </div>
        </div>
      )}

      {loading && !data && (
        <LoadingBlock />
      )}

      {data && (
        <>
          <div className="bb-con-filters">
            <select
              value={eventFilter}
              onChange={(e) => { setEventFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All events</option>
              <option value="subscription_created">Subscription created</option>
              <option value="payment_succeeded">Payment succeeded</option>
              <option value="payment_failed">Payment failed</option>
              <option value="invoice_paid">Invoice paid</option>
              <option value="customer_subscription_deleted">Subscription deleted</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All statuses</option>
              <option value="SUCCESS">Success</option>
              <option value="FAILED">Failed</option>
              <option value="PENDING">Pending</option>
            </select>
          </div>

          <div className="bb-con-card px-5 pt-2 pb-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[630px]">
                <thead>
                  <tr>
                    <th className="text-left">User</th>
                    <th className="text-left">Event</th>
                    <th className="text-left">Status</th>
                    <th className="text-left">Gateway</th>
                    <th className="text-right">Amount</th>
                    <th className="text-left">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.logs?.map((log) => (
                    <tr key={log._id}>
                      <td>
                        {log.userId ? (
                          <>
                            <p className="m-0 text-sm font-bold text-gray-50">{log.userId.firstName} {log.userId.lastName}</p>
                            <p className="m-0 text-xs" style={{ color: '#9AA4B2' }}>{log.userId.email}</p>
                          </>
                        ) : (
                          <span className="text-sm text-gray-500">—</span>
                        )}
                      </td>
                      <td className="text-sm text-gray-300">{log.eventType || '—'}</td>
                      <td>
                        {log.status ? (
                          <Badge tone={log.status === 'SUCCESS' ? 'success' : log.status === 'FAILED' ? 'danger' : 'muted'}>{log.status}</Badge>
                        ) : '—'}
                      </td>
                      <td className="text-sm text-gray-400">{log.paymentGateway || '—'}</td>
                      <td className="text-sm text-gray-300 text-right tabular-nums">{log.amount != null ? `${log.currency || ''} ${log.amount}` : '—'}</td>
                      <td className="text-xs whitespace-nowrap" style={{ color: '#9AA4B2' }}>{formatDate(log.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.pagination && (
              <TablePagination
                page={page}
                pageSize={limit}
                total={data.pagination.totalCount || 0}
                shown={data.logs?.length}
                loading={loading}
                onPage={setPage}
                onPageSize={(n) => { setLimit(n); setPage(1); }}
              />
            )}
          </div>
          {data.logs?.length === 0 && (
            <EmptyState className="mt-4">No payment logs found.</EmptyState>
          )}
        </>
      )}
    </div>
  );
};

export default AdminPaymentLogs;
