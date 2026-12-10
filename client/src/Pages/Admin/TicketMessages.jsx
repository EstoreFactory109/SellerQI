import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination } from '../../Components/Shared/index.js';
import { LoadingBlock, ErrorBox, EmptyState } from './bbConsole.jsx';

const AdminTicketMessages = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [topicFilter, setTopicFilter] = useState('');
  const [selectedTicket, setSelectedTicket] = useState(null);

  const fetchData = async () => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (topicFilter) params.set('topic', topicFilter);
      const res = await axiosInstance.get(`/app/auth/admin/ticket-messages?${params}`);
      if (res.data?.statusCode === 200) setData(res.data.data);
      else setError(res.data?.message || 'Failed to load');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load ticket messages');
      if (err.response?.status === 401) window.location.href = '/admin-login';
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [page, limit, topicFilter]);

  const formatDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

  return (
    <div className="bb-con p-4 md:p-6 max-w-[1600px] mx-auto w-full">
      {error && (
        <ErrorBox message={error} onRetry={fetchData} className="mb-6" />
      )}

      {loading && !data && (
        <LoadingBlock />
      )}

      {data && (
        <>
          <div className="bb-con-filters">
            <input
              type="text"
              placeholder="Filter by topic…"
              value={topicFilter}
              onChange={(e) => { setTopicFilter(e.target.value); setPage(1); }}
              className="text-sm w-64"
            />
          </div>

          <div className="bb-con-card px-5 pt-2 pb-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px]">
                <thead>
                  <tr>
                    <th className="text-left">Topic</th>
                    <th className="text-left">From</th>
                    <th className="text-left">Subject</th>
                    <th className="text-left max-w-[240px]">Message</th>
                    <th className="text-left">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.tickets?.map((t) => (
                    <tr
                      key={t._id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedTicket(t)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedTicket(t); } }}
                      className="cursor-pointer"
                    >
                      <td className="text-sm text-gray-300">{t.topic}</td>
                      <td>
                        <p className="m-0 text-sm font-bold text-gray-50">{t.name}</p>
                        <p className="m-0 text-xs" style={{ color: '#9AA4B2' }}>{t.email}</p>
                      </td>
                      <td className="text-sm text-gray-300 max-w-[180px] truncate" title={t.subject}>{t.subject}</td>
                      <td className="text-sm text-gray-400 max-w-[240px] truncate" title={t.message}>{t.message || '—'}</td>
                      <td className="text-xs whitespace-nowrap" style={{ color: '#9AA4B2' }}>{formatDate(t.createdAt)}</td>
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
                shown={data.tickets?.length}
                loading={loading}
                onPage={setPage}
                onPageSize={(n) => { setLimit(n); setPage(1); }}
              />
            )}
          </div>
          {data.tickets?.length === 0 && (
            <EmptyState className="mt-4">No ticket messages found.</EmptyState>
          )}

          {/* Right-side slider: message details */}
          {selectedTicket && (
            <>
              <div
                className="fixed inset-0 bg-black/50 z-40 transition-opacity duration-200"
                aria-hidden="true"
                onClick={() => setSelectedTicket(null)}
              />
              <aside
                className="fixed top-0 right-0 bottom-0 w-full max-w-md bg-[#151922] border-l border-[#2E3542] shadow-2xl z-50 flex flex-col"
                aria-label="Message details"
                style={{ animation: 'slideInRight 0.2s ease-out' }}
              >
                <div className="flex items-center justify-between px-5 py-4 border-b border-dashed border-[#3A4352] bg-[#1B202A]">
                  <h3 className="m-0 text-[1.0563rem] font-bold text-gray-50">Message details</h3>
                  <button
                    type="button"
                    onClick={() => setSelectedTicket(null)}
                    className="p-2 rounded-lg text-gray-400 hover:bg-[#1B202A] hover:text-gray-200 transition-colors"
                    aria-label="Close"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  <div>
                    <p className="text-[0.8125rem] font-semibold text-gray-400 mb-1">Topic</p>
                    <p className="text-sm text-gray-200">{selectedTicket.topic}</p>
                  </div>
                  <div>
                    <p className="text-[0.8125rem] font-semibold text-gray-400 mb-1">From</p>
                    <p className="text-sm font-medium text-gray-100">{selectedTicket.name}</p>
                    <p className="text-sm text-gray-400">{selectedTicket.email}</p>
                  </div>
                  <div>
                    <p className="text-[0.8125rem] font-semibold text-gray-400 mb-1">Subject</p>
                    <p className="text-sm text-gray-200">{selectedTicket.subject}</p>
                  </div>
                  <div>
                    <p className="text-[0.8125rem] font-semibold text-gray-400 mb-1">Message</p>
                    <div className="bb-con-box p-3">
                      <p className="text-sm text-gray-300 whitespace-pre-wrap break-words">{selectedTicket.message || '—'}</p>
                    </div>
                  </div>
                  <div>
                    <p className="text-[0.8125rem] font-semibold text-gray-400 mb-1">Received</p>
                    <p className="text-sm text-gray-400">{formatDate(selectedTicket.createdAt)}</p>
                  </div>
                  {selectedTicket.updatedAt && selectedTicket.updatedAt !== selectedTicket.createdAt && (
                    <div>
                      <p className="text-[0.8125rem] font-semibold text-gray-400 mb-1">Updated</p>
                      <p className="text-sm text-gray-400">{formatDate(selectedTicket.updatedAt)}</p>
                    </div>
                  )}
                </div>
              </aside>
            </>
          )}
        </>
      )}
    </div>
  );
};

export default AdminTicketMessages;
