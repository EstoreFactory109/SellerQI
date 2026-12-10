import React, { useState, useEffect } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination } from '../../Components/Shared/index.js';
import { Badge, LoadingBlock, ErrorBox, EmptyState } from './bbConsole.jsx';

const formatDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const formatDateTime = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const formatStatusLabel = (status) => (status === 'trialing' ? 'Trial' : status);
const formatCurrency = (amount, currency) => {
  if (amount == null) return '—';
  // Amount is stored in smallest unit (paise for INR, cents for USD)
  const inMainUnit = Number(amount) / 100;
  const c = (currency || 'usd').toUpperCase();
  return c === 'INR' ? `₹${inMainUnit.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}` : `$${inMainUnit.toFixed(2)}`;
};

const DetailRow = ({ sub }) => (
  <tr>
    <td colSpan={7} className="px-4 py-4" style={{ background: '#1B202A' }}>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-6 gap-y-3 text-sm">
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Billing period</p>
          <p className="text-gray-300">{formatDate(sub.currentPeriodStart)} → {formatDate(sub.currentPeriodEnd)}</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Payment status</p>
          <p className="text-gray-300">{sub.paymentStatus || '—'}</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Last payment</p>
          <p className="text-gray-300">{formatDate(sub.lastPaymentDate)}</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Next billing</p>
          <p className="text-gray-300">{formatDate(sub.nextBillingDate)}</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Trial</p>
          <p className="text-gray-300">{sub.hasTrial ? (sub.trialEndsAt ? `Until ${formatDate(sub.trialEndsAt)}` : 'Yes') : '—'}</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Cancel at period end</p>
          <p className="text-gray-300">{sub.cancelAtPeriodEnd ? 'Yes' : 'No'}</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Subscription ID</p>
          <p className="text-gray-400 font-mono text-xs truncate max-w-[162px]" title={sub.stripeSubscriptionId || sub.razorpaySubscriptionId || ''}>
            {sub.stripeSubscriptionId || sub.razorpaySubscriptionId || '—'}
          </p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Payment history</p>
          <p className="text-gray-300">{Array.isArray(sub.paymentHistory) ? sub.paymentHistory.length : 0} payments</p>
        </div>
        <div>
          <p className="text-gray-400 text-[0.8125rem] font-semibold mb-0.5">Updated</p>
          <p className="text-gray-300">{formatDateTime(sub.updatedAt)}</p>
        </div>
      </div>
    </td>
  </tr>
);

const AdminSubscription = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [planFilter, setPlanFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [gatewayFilter, setGatewayFilter] = useState('');
  const [expandedId, setExpandedId] = useState(null);

  const fetchData = async () => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (planFilter) params.set('planType', planFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (gatewayFilter) params.set('paymentGateway', gatewayFilter);
      const res = await axiosInstance.get(`/app/auth/admin/subscription?${params}`);
      if (res.data?.statusCode === 200) setData(res.data.data);
      else setError(res.data?.message || 'Failed to load');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load subscription data');
      if (err.response?.status === 401) window.location.href = '/admin-login';
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [page, limit, planFilter, statusFilter, gatewayFilter]);

  const records = data?.subscriptionRecords || [];

  return (
    <div className="bb-con p-4 md:p-6 max-w-[1440px] mx-auto w-full space-y-6">
      {error && (
        <ErrorBox message={error} onRetry={fetchData} />
      )}

      {loading && !data && (
        <LoadingBlock />
      )}

      {data && (
        <>
          {/* Summary */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {data.summary?.map((s) => (
              <div key={s._id} className="rounded-lg px-4 py-3 transition-colors hover:border-[#4A5363]" style={{ border: '1px dashed #3A4352', background: '#1B202A' }}>
                <p className="text-[1.375rem] font-bold tabular-nums text-gray-50">{s.total}</p>
                <p className="text-[0.8125rem] font-semibold text-gray-300 mt-0.5">{s._id}</p>
                {s.byStatus?.length > 0 && (
                  <p className="text-[0.8125rem] text-gray-500 mt-1 pt-1 truncate" style={{ borderTop: '1px dashed #3A4352' }} title={s.byStatus.map((b) => `${formatStatusLabel(b.status)}: ${b.count}`).join(', ')}>
                    {s.byStatus.map((b) => `${formatStatusLabel(b.status)}: ${b.count}`).join(', ')}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Filters */}
          <div className="bb-con-filters !mb-0">
            <span className="text-[0.875rem] font-semibold text-gray-400 mr-1">Filters:</span>
            <select
              value={planFilter}
              onChange={(e) => { setPlanFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All plans</option>
              <option value="LITE">Lite</option>
              <option value="PRO">Pro</option>
              <option value="AGENCY">Agency</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="cancelled">Cancelled</option>
              <option value="past_due">Past due</option>
              <option value="trialing">Trial</option>
              <option value="incomplete">Incomplete</option>
            </select>
            <select
              value={gatewayFilter}
              onChange={(e) => { setGatewayFilter(e.target.value); setPage(1); }}
              className="text-sm"
            >
              <option value="">All gateways</option>
              <option value="stripe">Stripe</option>
              <option value="razorpay">Razorpay</option>
            </select>
          </div>

          {/* Table */}
          <div className="bb-con-card px-5 pt-2 pb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="w-10" aria-label="Expand" />
                    <th className="text-left">User</th>
                    <th className="text-left">Plan</th>
                    <th className="text-left">Status</th>
                    <th className="text-left">Gateway</th>
                    <th className="text-right">Amount</th>
                    <th className="text-left">Billing</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((sub) => {
                    const user = sub.userId;
                    const isExpanded = expandedId === sub._id;
                    return (
                      <React.Fragment key={sub._id}>
                        <tr
                          className="cursor-pointer"
                          onClick={() => setExpandedId(isExpanded ? null : sub._id)}
                        >
                          <td className="text-gray-500">
                            <button
                              type="button"
                              className="bb-icon-btn !w-7 !h-7"
                              aria-expanded={isExpanded}
                              onClick={(e) => { e.stopPropagation(); setExpandedId(isExpanded ? null : sub._id); }}
                            >
                              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                          </td>
                          <td>
                            {user ? (
                              <div>
                                <p className="m-0 text-sm font-bold text-gray-50">{user.firstName} {user.lastName}</p>
                                <p className="m-0 text-xs" style={{ color: '#9AA4B2' }}>{user.email}</p>
                              </div>
                            ) : (
                              <span className="text-sm text-gray-500">—</span>
                            )}
                          </td>
                          <td className="text-sm text-gray-300">{sub.planType}</td>
                          <td>
                            <Badge tone={
                              sub.status === 'active' ? 'success' :
                              sub.status === 'trialing' ? 'info' :
                              sub.status === 'cancelled' || sub.status === 'past_due' ? 'danger' :
                              'muted'
                            }>
                              {formatStatusLabel(sub.status)}
                            </Badge>
                          </td>
                          <td className="text-sm text-gray-400 capitalize">{sub.paymentGateway || '—'}</td>
                          <td className="text-sm text-gray-300 text-right tabular-nums">{formatCurrency(sub.amount, sub.currency)}</td>
                          <td className="text-xs whitespace-nowrap" style={{ color: '#9AA4B2' }}>
                            {formatDate(sub.currentPeriodStart)} → {formatDate(sub.currentPeriodEnd)}
                          </td>
                        </tr>
                        {isExpanded && <DetailRow sub={sub} />}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {data.pagination && (
              <TablePagination
                page={page}
                pageSize={limit}
                total={data.pagination.totalCount || 0}
                shown={records.length}
                loading={loading}
                onPage={setPage}
                onPageSize={(n) => { setLimit(n); setPage(1); }}
              />
            )}
          </div>

          {records.length === 0 && (
            <EmptyState>No subscription records found.</EmptyState>
          )}
        </>
      )}
    </div>
  );
};

export default AdminSubscription;
