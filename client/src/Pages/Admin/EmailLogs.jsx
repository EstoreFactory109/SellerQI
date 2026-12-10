import React, { useState, useEffect } from 'react';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination } from '../../Components/Shared/index.js';
import { Badge, LoadingBlock, ErrorBox, EmptyState } from './bbConsole.jsx';

const AdminEmailLogs = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const fetchData = async () => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (typeFilter) params.set('type', typeFilter);
      if (statusFilter) params.set('status', statusFilter);
      const res = await axiosInstance.get(`/app/auth/admin/email-logs?${params}`);
      if (res.data?.statusCode === 200) setData(res.data.data);
      else setError(res.data?.message || 'Failed to load');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load email logs');
      if (err.response?.status === 401) window.location.href = '/admin-login';
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [page, limit, typeFilter, statusFilter]);

  const formatDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

  return (
    <div className="bb-con p-4 md:p-6 max-w-[1440px] mx-auto w-full">
      {error && (
        <ErrorBox message={error} onRetry={fetchData} className="mb-6" />
      )}

      {loading && !data && (
        <LoadingBlock />
      )}

      {data && (
        <>
          {data.stats?.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-4">
              {data.stats.map((s) => (
                <div key={s._id} className="bb-con-box px-3 py-2">
                  <span className="text-[0.875rem] font-semibold text-gray-100">{s._id}</span>
                  <span className="text-[0.8125rem] ml-2" style={{ color: '#9AA4B2' }}>({s.totalCount})</span>
                </div>
              ))}
            </div>
          )}

          <div className="bb-con-filters">
            <select
              value={typeFilter}
              onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All types</option>
              <option value="OTP">OTP</option>
              <option value="WELCOME_LITE">Welcome Lite</option>
              <option value="PASSWORD_RESET">Password Reset</option>
              <option value="USER_REGISTERED">User Registered</option>
              <option value="ANALYSIS_READY">Analysis Ready</option>
              <option value="WEEKLY_REPORT">Weekly Report</option>
              <option value="ALERTS">Alerts</option>
              <option value="OTHER">Other</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All statuses</option>
              <option value="SENT">Sent</option>
              <option value="FAILED">Failed</option>
              <option value="PENDING">Pending</option>
              <option value="DELIVERED">Delivered</option>
            </select>
          </div>

          <div className="bb-con-card px-5 pt-2 pb-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[630px]">
                <thead>
                  <tr>
                    <th className="text-left">Type</th>
                    <th className="text-left">To</th>
                    <th className="text-left">Status</th>
                    <th className="text-left">Subject</th>
                    <th className="text-left">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.emailLogs?.map((log) => (
                    <tr key={log.id}>
                      <td className="text-sm text-gray-300">{log.emailType}</td>
                      <td>
                        <p className="m-0 text-sm font-bold text-gray-50">{log.receiverEmail}</p>
                        {log.receiverName && log.receiverName !== '—' && <p className="m-0 text-xs" style={{ color: '#9AA4B2' }}>{log.receiverName}</p>}
                      </td>
                      <td>
                        <Badge tone={log.status === 'SENT' || log.status === 'DELIVERED' ? 'success' : log.status === 'FAILED' ? 'danger' : 'muted'}>
                          {log.status}
                        </Badge>
                      </td>
                      <td className="text-sm text-gray-400 max-w-[180px] truncate" title={log.subject}>{log.subject || '—'}</td>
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
                shown={data.emailLogs?.length}
                loading={loading}
                onPage={setPage}
                onPageSize={(n) => { setLimit(n); setPage(1); }}
              />
            )}
          </div>
          {data.emailLogs?.length === 0 && (
            <EmptyState className="mt-4">No email logs found.</EmptyState>
          )}
        </>
      )}
    </div>
  );
};

export default AdminEmailLogs;
