import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Users,
  Search,
  Filter,
  Activity,
  Crown,
  Shield,
  Briefcase,
  Mail,
  X,
  RefreshCw,
} from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination } from '../../Components/Shared/index.js';
import { Badge, LoadingBlock, ErrorBox } from './bbConsole.jsx';

// Badge tone for the text colours the helpers below return.
const toneOf = (color) => (/yellow/.test(color) ? 'warning' : /green/.test(color) ? 'success' : /red/.test(color) ? 'danger' : /blue/.test(color) ? 'info' : 'muted');

const AdminUserLogs = () => {
  const navigate = useNavigate();
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Fetch accounts data (same as ManageAccounts)
  const fetchAccounts = async () => {
    try {
      setLoading(true);
      setError('');
      const response = await axiosInstance.get('/app/auth/admin/accounts');

      if (response.data.statusCode === 401) {
        localStorage.removeItem('isAdminAuth');
        localStorage.removeItem('adminAccessType');
        localStorage.removeItem('adminId');
        navigate('/admin-login');
      }

      if (response.data.statusCode === 200) {
        const accounts = response.data.data.accounts || [];
        setUsers(accounts);
      } else {
        setError(response.data.message || 'Failed to load accounts data');
      }
    } catch (error) {
      console.error('Failed to fetch accounts:', error);
      setError(error.response?.data?.message || 'Failed to load accounts data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAccounts();
  }, []);

  // Filter users
  const filteredUsers = useMemo(() => {
    if (loading || !users || users.length === 0) {
      return [];
    }

    let filtered = [...users];

    // Apply search filter
    if (searchQuery) {
      filtered = filtered.filter(user => {
        const firstName = user.firstName?.toLowerCase() || '';
        const lastName = user.lastName?.toLowerCase() || '';
        const email = user.email?.toLowerCase() || '';
        const searchLower = searchQuery.toLowerCase();

        return firstName.includes(searchLower) ||
          lastName.includes(searchLower) ||
          email.includes(searchLower);
      });
    }

    // Apply package type filter
    if (filterType !== 'all') {
      filtered = filtered.filter(user => user.packageType === filterType);
    }

    return filtered;
  }, [users, searchQuery, filterType, loading]);

  const totalPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));

  const paginatedData = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [currentPage, pageSize, filteredUsers]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(1);
    }
  }, [filteredUsers.length, totalPages, currentPage]);

  const getPackageTypeInfo = (user) => {
    const isExpiredOrInactive =
      user.isTrialExpired ||
      (user.isInTrialPeriod && user.trialEndsDate && new Date() > new Date(user.trialEndsDate)) ||
      user.subscriptionStatus === 'inactive' ||
      user.subscriptionStatus === 'cancelled';

    let packageType = user.packageType;

    switch (packageType) {
      case 'LITE':
        return {
          icon: Shield,
          color: isExpiredOrInactive ? 'text-gray-500' : 'text-gray-300',
          label: isExpiredOrInactive ? 'Lite (Inactive)' : 'Lite'
        };
      case 'PRO':
        return {
          icon: Crown,
          color: isExpiredOrInactive ? 'text-gray-500' : 'text-yellow-500',
          label: isExpiredOrInactive ? 'Pro (Inactive)' : 'Pro'
        };
      case 'AGENCY':
        return {
          icon: Briefcase,
          color: isExpiredOrInactive ? 'text-gray-500' : 'text-yellow-500',
          label: isExpiredOrInactive ? 'Agency (Inactive)' : 'Agency'
        };
      default:
        return { icon: Shield, color: 'text-gray-400', label: 'Unknown' };
    }
  };

  const getSubscriptionStatus = (user) => {
    if (user.isTrialExpired || (user.isInTrialPeriod && user.trialEndsDate && new Date() > new Date(user.trialEndsDate))) {
      return { color: 'text-blue-500', label: 'Trial Expired' };
    }
    if (user.isInTrialPeriod) {
      return { color: 'text-blue-500', label: 'Trial Active' };
    }
    switch (user.subscriptionStatus) {
      case 'active':
        return { color: 'text-green-500', label: 'Active' };
      case 'inactive':
        return { color: 'text-gray-500', label: 'Inactive' };
      case 'cancelled':
        return { color: 'text-red-500', label: 'Cancelled' };
      case 'past_due':
        return { color: 'text-gray-400', label: 'Past Due' };
      default:
        return { color: 'text-gray-500', label: 'Unknown' };
    }
  };

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleDateString("en-GB", {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });
  };

  const handleCheckLogs = (user) => {
    navigate(`/manage-accounts/logs/user/${user._id}`);
  };

  return (
    <div className="bb-con p-4 md:p-6 max-w-[1440px] mx-auto w-full">
      {/* Loading State */}
      {loading && <LoadingBlock label="Loading users..." />}

      {/* Error State */}
      {error && <ErrorBox message={`Error: ${error}`} onRetry={fetchAccounts} className="mb-6" />}

      {/* Search and Filter Bar */}
      {!loading && !error && (
        <>
          <div className="bb-con-card p-4 md:p-5 mb-5">
            <div className="flex flex-col lg:flex-row gap-3">
              <div className="flex-1 relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                <input
                  type="text"
                  placeholder="Search by name or email..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2.5 text-sm"
                />
              </div>
              <div className="lg:w-44 relative">
                <Filter className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                <select
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                  className="w-full pl-9 pr-3 py-2.5 text-sm appearance-none"
                >
                  <option value="all">All types</option>
                  <option value="LITE">Lite</option>
                  <option value="PRO">Pro</option>
                  <option value="AGENCY">Agency</option>
                </select>
              </div>
              <button
                onClick={fetchAccounts}
                className="bb-btn-gray flex items-center gap-2 px-4 py-2.5 text-sm"
              >
                <RefreshCw className="w-4 h-4" />
                Refresh
              </button>
            </div>

            {/* Stats */}
            <div className="mt-4 pt-4 flex items-center justify-between" style={{ borderTop: '1px dashed #3A4352' }}>
              <p className="text-[0.875rem] text-gray-400 m-0">
                {filteredUsers.length} user{filteredUsers.length !== 1 ? 's' : ''} found
              </p>
            </div>
          </div>

          {/* Table */}
          <div className="bb-con-card px-5 pt-2 pb-4">
            <div className="overflow-x-auto">
              <table className="w-full table-fixed min-w-[630px]">
                <thead>
                  <tr>
                    <th className="text-left w-[28%]">User</th>
                    <th className="text-center w-[12%]">Type</th>
                    <th className="text-left w-[12%]">Brand</th>
                    <th className="text-center w-[12%]">Status</th>
                    <th className="text-center w-[12%]">Created</th>
                    <th className="text-center w-[24%]">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedData.map((user) => {
                    const packageInfo = getPackageTypeInfo(user);
                    const statusInfo = getSubscriptionStatus(user);
                    const PackageIcon = packageInfo.icon;
                    return (
                      <tr key={user._id}>
                        <td>
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-[#242A35] flex items-center justify-center shrink-0">
                              <span className="text-gray-200 text-[0.8125rem] font-semibold">
                                {(user.firstName?.[0] || '') + (user.lastName?.[0] || '')}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <p className="m-0 text-sm font-bold text-gray-50 break-words">
                                {user.firstName} {user.lastName}
                              </p>
                              <p className="m-0 text-xs break-all flex items-center gap-1" style={{ color: '#9AA4B2' }}>
                                <Mail className="w-3 h-3 shrink-0" />{user.email}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="text-center">
                          <Badge tone={toneOf(packageInfo.color)}>
                            <PackageIcon className="w-3 h-3" />{packageInfo.label.split(' ')[0]}
                          </Badge>
                        </td>
                        <td className="text-sm text-gray-400">{user.brand || '—'}</td>
                        <td className="text-center">
                          <Badge tone={toneOf(statusInfo.color)}>
                            {statusInfo.label.split(' ')[0]}
                          </Badge>
                        </td>
                        <td className="text-center text-xs whitespace-nowrap" style={{ color: '#9AA4B2' }}>{formatDate(user.createdAt)}</td>
                        <td>
                          <div className="flex items-center justify-center">
                            <button
                              onClick={() => handleCheckLogs(user)}
                              className="bb-btn-light"
                            >
                              <Activity className="w-3.5 h-3.5" />
                              Check Logs
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <TablePagination
              page={currentPage}
              pageSize={pageSize}
              total={filteredUsers.length}
              shown={paginatedData.length}
              onPage={setCurrentPage}
              onPageSize={(n) => { setPageSize(n); setCurrentPage(1); }}
            />
          </div>

          {filteredUsers.length === 0 && (
            <div className="bb-con-card py-16 text-center mt-5">
              <div className="w-12 h-12 rounded-lg bg-[#242A35] flex items-center justify-center mx-auto mb-3">
                <Users className="w-6 h-6 text-gray-500" />
              </div>
              <h4 className="text-[1rem] font-bold text-gray-100 m-0">No users found</h4>
              <p className="text-[0.875rem] text-gray-400 mt-1 max-w-sm mx-auto">Adjust search or filters to see results.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default AdminUserLogs;
