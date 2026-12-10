import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  Users,
  Search,
  LogIn,
  Trash2,
  MoreVertical,
  Check,
  X as XIcon,
  Mail,
  UserPlus,
  Settings,
  Loader2,
} from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import AddClientForm from '../../Components/Agency/AddClientForm.jsx';
import { TablePagination } from '../../Components/Shared/index.js';

const DEFAULT_PAGE_SIZE = 10;

const ManageAgencyUsers = () => {
  const navigate = useNavigate();
  const [clients, setClients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [loginLoadingId, setLoginLoadingId] = useState(null);
  const [loginError, setLoginError] = useState('');
  const [deletingId, setDeletingId] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteConfirmClient, setDeleteConfirmClient] = useState(null);
  const [openDropdownId, setOpenDropdownId] = useState(null);
  const [dropdownPosition, setDropdownPosition] = useState(null);
  const [showAddClientModal, setShowAddClientModal] = useState(false);
  const [agencyName, setAgencyName] = useState('');
  const dropdownRef = useRef(null);
  const triggerRef = useRef(null);

  const fetchClients = async () => {
    try {
      setLoading(true);
      setError('');
      const response = await axiosInstance.get('/app/admin/clients');

      if (response.data.statusCode === 401) {
        localStorage.removeItem('isAuth');
        localStorage.removeItem('userAccessType');
        navigate('/agency-login');
        return;
      }

      if (response.data.statusCode === 200 && Array.isArray(response.data.data)) {
        setClients(response.data.data);
      } else {
        setError(response.data?.message || 'Failed to load clients');
      }
    } catch (err) {
      if (err.response?.status === 401) {
        localStorage.removeItem('isAuth');
        localStorage.removeItem('userAccessType');
        navigate('/agency-login');
        return;
      }
      setError(err.response?.data?.message || 'Failed to load clients');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchClients();
  }, []);

  useEffect(() => {
    const loadAgencyName = async () => {
      try {
        const res = await axiosInstance.get('/app/admin/profile');
        if (res.data?.statusCode === 200 && res.data?.data?.adminInfo?.agencyName) {
          setAgencyName(res.data.data.adminInfo.agencyName);
        }
      } catch (_) {
        // use fallback in links
      }
    };
    loadAgencyName();
  }, []);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target)
      ) {
        setOpenDropdownId(null);
        setDropdownPosition(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredClients = clients.filter((c) => {
    const name = `${c.firstName || ''} ${c.lastName || ''}`.toLowerCase();
    const email = (c.email || '').toLowerCase();
    const q = searchQuery.toLowerCase().trim();
    return !q || name.includes(q) || email.includes(q);
  });

  const paginatedClients = filteredClients.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  const formatDate = (dateString) => {
    if (!dateString) return '—';
    return new Date(dateString).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  };

  const handleLoginAsClient = async (client) => {
    try {
      setLoginLoadingId(client._id);
      setLoginError('');
      
      console.log('Logging in as client:', client);
      
      // Call the agency admin login-as-client API (same pattern as super admin)
      const response = await axiosInstance.post('/app/admin/switch-to-client', {
        clientId: client._id
      });
      
      if (response.data.statusCode === 200) {
        console.log('Successfully logged in as client:', response.data.data);
        
        // Store client info in localStorage (for UI purposes - same as super admin)
        localStorage.setItem('loggedInAsClient', JSON.stringify({
          clientId: client._id,
          firstName: client.firstName,
          lastName: client.lastName,
          email: client.email
        }));
        
        // Clear agency admin access type since we're now logged in as a client
        // This ensures proper redirect behavior when refreshing or navigating
        localStorage.removeItem('userAccessType');
        
        // Set isAuth for the client session
        localStorage.setItem('isAuth', 'true');
        
        // Navigate to the main dashboard as the selected client
        // The cookies (IbexAccessToken, IbexRefreshToken, LocationToken) are automatically set by the server
        window.location.href = '/seller-central-checker/dashboard';
      } else {
        setLoginError(response.data.message || 'Failed to login as client');
      }
    } catch (error) {
      console.error('Error logging in as client:', error);
      setLoginError(error.response?.data?.message || 'Failed to login as selected client');
    } finally {
      setLoginLoadingId(null);
    }
  };

  const handleRemoveClient = async (client) => {
    try {
      setDeletingId(client._id);
      setDeleteError('');
      const response = await axiosInstance.delete(`/app/admin/clients/${client._id}`);

      if (response.data.statusCode === 200) {
        setClients((prev) => prev.filter((c) => c._id !== client._id));
        setDeleteConfirmClient(null);
      } else {
        setDeleteError(response.data?.message || 'Failed to remove client');
      }
    } catch (err) {
      setDeleteError(err.response?.data?.message || 'Failed to remove client');
    } finally {
      setDeletingId(null);
    }
  };

  const getConnectionBadge = (connected) => {
    if (connected) return { label: 'Connected', color: 'text-[#12B76A]', bg: 'bg-[#12B76A]/15' };
    return { label: 'Not Connected', color: 'text-[#F2686C]', bg: 'bg-[#E5484D]/15' };
  };

  return (
    <div className="p-4 md:p-6 max-w-[1440px] mx-auto w-full">
      {loading && (
        <div className="flex items-center justify-center py-16">
          <div className="animate-spin rounded-full h-10 w-10 border-2 border-[#2E3542] border-t-[#E5484D]" />
          <p className="ml-3 text-[0.875rem] text-[#9AA4B2]">Loading clients…</p>
        </div>
      )}

      {error && !loading && (
        <div className="rounded-lg border border-[#E5484D]/40 bg-[#E5484D]/10 p-4 mb-6">
          <p className="text-[0.875rem] font-medium text-[#F2686C]">Error: {error}</p>
          <button
            onClick={fetchClients}
            className="mt-3 px-4 py-2 text-[0.875rem] font-semibold rounded-lg bg-[#E5484D] text-white hover:bg-[#DC3E42] transition-colors"
          >
            Retry
          </button>
        </div>
      )}

      {loginError && (
        <div className="rounded-lg border border-[#E5484D]/40 bg-[#E5484D]/10 p-4 mb-6">
          <p className="text-[0.875rem] font-medium text-[#F2686C]">{loginError}</p>
          <button onClick={() => setLoginError('')} className="bb-btn-gray mt-2 px-4 py-2 text-[0.875rem]">
            Dismiss
          </button>
        </div>
      )}

      {!loading && !error && (
        <>
          <div className="rounded-[10px] border bg-[#151922] border-[#2E3542] relative">
            {/* Search + count + Add client, then a dashed rule, like Bid Bison's table cards */}
            <div className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="relative w-full min-w-[180px] max-w-sm">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9AA4B2]" size={15} />
                  <input
                    type="text"
                    placeholder="Search by name or email…"
                    value={searchQuery}
                    onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                    className="w-full pl-9 pr-3 py-2 text-[0.8125rem] border border-[#2E3542] bg-[#0E1116] text-[#F8FAFC] rounded-lg focus:outline-none focus:border-[#E5484D] transition-colors"
                  />
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <div className="rounded-lg border border-dashed border-[#3A4352] bg-[#1B202A] px-4 py-2">
                    <p className="text-[1.25rem] font-bold tabular-nums text-[#F8FAFC] leading-tight">{filteredClients.length}</p>
                    <p className="text-[0.7813rem] text-[#9AA4B2]">Total clients</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddClientModal(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-[0.875rem] font-semibold bg-[#E5484D] hover:bg-[#DC3E42] text-white transition-colors"
                  >
                    <UserPlus className="w-4 h-4" />
                    Add client
                  </button>
                </div>
              </div>
              <div className="border-t border-dashed mt-4" style={{ borderColor: '#3A4352' }} />
            </div>

            {paginatedClients.length > 0 && (
            <div className="px-4 pb-2 overflow-x-auto">
              <table className="bb-table bb-table-roomy w-full min-w-[684px]">
                <thead>
                  <tr>
                    <th className="text-left min-w-[216px]">Client</th>
                    <th className="text-left">Phone</th>
                    <th className="text-left">Brand name</th>
                    <th className="text-center">Seller account</th>
                    <th className="text-center">Ads account</th>
                    <th className="text-center">Created</th>
                    <th className="text-center">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedClients.map((client) => {
                    const spApiBadge = getConnectionBadge(client.hasSpApi === true);
                    const adsApiBadge = getConnectionBadge(client.hasAdsApi === true);
                    const isDropdownOpen = openDropdownId === client._id;
                    return (
                      <tr key={client._id}>
                        <td>
                          <div className="bb-prod flex items-center">
                            <div className="bb-prod-img shrink-0 flex items-center justify-center bg-[#242A35]" style={{ width: 44, height: 44 }}>
                              <span className="text-[#D5DAE1] text-[0.875rem] font-semibold">
                                {(client.firstName?.[0] || '') + (client.lastName?.[0] || '')}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <div>
                                {client.firstName} {client.lastName}
                              </div>
                              <div className="bb-prod-sku flex items-center gap-1">
                                <Mail className="w-3 h-3 shrink-0 text-[#F2686C]" />
                                {client.email}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="text-[#D5DAE1]">{client.phone || '—'}</td>
                        <td className="text-[#D5DAE1]">{client.brandName || '—'}</td>
                        <td className="text-center">
                          <span className={`inline-flex text-[0.7813rem] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap ${spApiBadge.bg} ${spApiBadge.color}`}>
                            {spApiBadge.label}
                          </span>
                        </td>
                        <td className="text-center">
                          <span className={`inline-flex text-[0.7813rem] font-semibold px-2.5 py-1 rounded-full whitespace-nowrap ${adsApiBadge.bg} ${adsApiBadge.color}`}>
                            {adsApiBadge.label}
                          </span>
                        </td>
                        <td className="text-center text-[#9AA4B2] whitespace-nowrap">{formatDate(client.createdAt)}</td>
                        <td>
                          <div className="flex items-center justify-center">
                            <button
                              ref={isDropdownOpen ? triggerRef : undefined}
                              type="button"
                              onClick={(e) => {
                                if (isDropdownOpen) {
                                  setOpenDropdownId(null);
                                  setDropdownPosition(null);
                                } else {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setDropdownPosition({
                                    left: rect.right - 160,
                                    top: rect.bottom + 4,
                                  });
                                  setOpenDropdownId(client._id);
                                }
                              }}
                              className="p-1.5 rounded-lg text-[#9AA4B2] hover:bg-[#242A35] hover:text-[#F8FAFC] transition-colors"
                              aria-label="Actions"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}

            {filteredClients.length === 0 && (
              <div className="px-4 pb-6">
                <div className="rounded-lg border border-dashed border-[#3A4352] bg-[#1B202A] py-14 text-center">
                  <Users className="w-12 h-12 text-[#F2686C] mx-auto mb-3 block" />
                  <h4 className="text-[1rem] font-bold text-[#F8FAFC]">No clients yet</h4>
                  <p className="text-[0.875rem] text-[#9AA4B2] mt-1">Click &quot;Add client&quot; above to register a new client.</p>
                </div>
              </div>
            )}

            <div className="px-4 pb-4">
              <TablePagination
                page={currentPage}
                pageSize={pageSize}
                total={filteredClients.length}
                shown={paginatedClients.length}
                onPage={setCurrentPage}
                onPageSize={(n) => { setPageSize(n); setCurrentPage(1); }}
              />
            </div>
          </div>

          {loginLoadingId &&
            createPortal(
              <div
                className="fixed inset-0 z-[300] flex items-center justify-center bg-black/80"
                role="status"
                aria-live="polite"
                aria-label="Logging in as client"
              >
                <div className="flex flex-col items-center gap-4">
                  <Loader2 className="w-10 h-10 text-[#E5484D] animate-spin" aria-hidden="true" />
                  <p className="text-[0.875rem] font-medium text-[#D5DAE1]">Logging in as client...</p>
                </div>
              </div>,
              document.body
            )}

          {showAddClientModal &&
            createPortal(
              <div
                className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/70"
                onClick={() => setShowAddClientModal(false)}
                role="dialog"
                aria-modal="true"
                aria-labelledby="add-client-modal-title"
              >
                <div
                  className="bg-[#151922] rounded-[10px] border border-[#2E3542] w-full max-w-xl max-h-[90vh] overflow-y-auto shadow-[0_24px_64px_rgba(0,0,0,0.5)]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between p-4 md:p-5 border-b border-dashed border-[#3A4352]">
                    <div className="flex items-center gap-2">
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ background: 'rgba(229,72,77,0.12)' }}>
                        <UserPlus className="w-4 h-4 text-[#E5484D]" />
                      </div>
                      <div>
                        <h2 id="add-client-modal-title" className="text-[1.25rem] font-bold text-[#F8FAFC] m-0">
                          Add client
                        </h2>
                        <p className="text-[0.8125rem] text-[#9AA4B2] m-0">Create a new client under your agency</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAddClientModal(false)}
                      className="p-2 rounded-lg text-[#9AA4B2] hover:text-[#F2686C] hover:bg-[#242A35] transition-colors"
                      aria-label="Close"
                    >
                      <XIcon className="w-5 h-5" />
                    </button>
                  </div>
                  <div className="p-4 md:p-6">
                    <AddClientForm
                      showCancelButton
                      onCancel={() => setShowAddClientModal(false)}
                      agencyName={agencyName}
                    />
                  </div>
                </div>
              </div>,
              document.body
            )}

          {openDropdownId && dropdownPosition && (() => {
            const client = paginatedClients.find((c) => c._id === openDropdownId);
            if (!client) return null;
            return createPortal(
              <div
                ref={dropdownRef}
                className="fixed z-[100] min-w-[144px] py-1 rounded-lg bg-[#1B202A] border border-[#2E3542] shadow-[0_12px_32px_rgba(0,0,0,0.5)]"
                style={{
                  left: dropdownPosition.left,
                  top: Math.min(dropdownPosition.top, window.innerHeight - 120),
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setOpenDropdownId(null);
                    setDropdownPosition(null);
                    const slug = encodeURIComponent(agencyName || 'agency');
                    navigate(`/agency/${slug}/client/${client._id}/connect-to-amazon`);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] font-medium text-[#D5DAE1] hover:bg-[#242A35] transition-colors"
                >
                  <Settings className="w-3.5 h-3.5" />
                  Setup / Connect
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenDropdownId(null);
                    setDropdownPosition(null);
                    handleLoginAsClient(client);
                  }}
                  disabled={loginLoadingId === client._id}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] font-medium text-[#12B76A] hover:bg-[#242A35] disabled:opacity-50 transition-colors"
                >
                  {loginLoadingId === client._id ? (
                    <div className="w-3 h-3 border-2 border-[#12B76A] border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5" />
                  )}
                  Login as client
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenDropdownId(null);
                    setDropdownPosition(null);
                    setDeleteConfirmClient(client);
                  }}
                  disabled={deletingId === client._id}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] font-medium text-[#F2686C] hover:bg-[#242A35] disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove client
                </button>
              </div>,
              document.body
            );
          })()}

          {deleteConfirmClient && (
            <div
              className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4"
              onClick={() => !deletingId && setDeleteConfirmClient(null)}
            >
              <div
                className="bg-[#151922] rounded-[10px] max-w-md w-full p-6 border border-[#2E3542] shadow-[0_24px_64px_rgba(0,0,0,0.5)]"
                onClick={(e) => e.stopPropagation()}
              >
                <h3 className="text-[1.125rem] font-bold text-[#F8FAFC] mb-2">Remove client</h3>
                <p className="text-[0.875rem] text-[#9AA4B2] mb-4">
                  Are you sure you want to remove {deleteConfirmClient.firstName} {deleteConfirmClient.lastName}? This cannot be undone.
                </p>
                {deleteError && (
                  <p className="text-[0.8125rem] text-[#F2686C] mb-4">{deleteError}</p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => setDeleteConfirmClient(null)}
                    disabled={!!deletingId}
                    className="bb-btn-gray flex-1 px-4 py-2 text-[0.875rem]"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => handleRemoveClient(deleteConfirmClient)}
                    disabled={!!deletingId}
                    className="flex-1 px-4 py-2 rounded-lg text-[0.875rem] font-semibold bg-[#E5484D] text-white hover:bg-[#DC3E42] disabled:opacity-50 transition-colors"
                  >
                    {deletingId ? 'Removing…' : 'Remove'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default ManageAgencyUsers;
