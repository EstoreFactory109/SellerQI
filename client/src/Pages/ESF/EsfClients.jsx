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
  FolderGit2,
  Lock,
  Radio,
  Receipt,
} from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination, TabPills } from '../../Components/Shared/index.js';
import { Badge, ErrorBox } from '../Admin/bbConsole.jsx';
import EsfAddClientForm from '../../Components/ESF/EsfAddClientForm.jsx';
import EsfExistingUsersPicker from '../../Components/ESF/EsfExistingUsersPicker.jsx';
import EsfConnectProjectModal from '../../Components/ESF/EsfConnectProjectModal.jsx';
import EsfConnectBillingModal from '../../Components/ESF/EsfConnectBillingModal.jsx';
import { useEsfUser } from '../../contexts/EsfUserContext.js';
import LastActiveBadge from '../../Components/Activity/LastActiveBadge.jsx';
import UserActivityDrawer from '../../Components/Activity/UserActivityDrawer.jsx';
import { canViewClientActivity, canManageClientBilling, canAddExistingUsers } from '../../utils/esfActivityAccess.js';

const ITEMS_PER_PAGE = 10;
const DROPDOWN_MENU_WIDTH = 180;
const DROPDOWN_MENU_ITEM_HEIGHT = 45;

// Opening a client (and coming back via "Switch account") is a full page load, so the
// list's view state and last-fetched rows are kept per tab in sessionStorage. Coming
// back then lands on the same page/search instantly while the list refreshes quietly.
const VIEW_STATE_KEY = 'esfClientsViewState';
const readViewState = (userId) => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(VIEW_STATE_KEY) || 'null');
    // Never show one staff member's cached list to another who signs in on the same tab.
    if (!saved || !userId || saved.userId !== String(userId)) return null;
    return saved;
  } catch {
    return null;
  }
};
const writeViewState = (userId, state) => {
  if (!userId) return;
  try {
    sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify({ userId: String(userId), ...state }));
  } catch {
    // Storage full or blocked: the page still works, it just won't restore.
  }
};

const EsfClients = () => {
  const navigate = useNavigate();
  const signedInUser = useEsfUser();
  // Members may open a client, but only the owner and admins may detach one.
  // The server enforces the same rule on DELETE /app/esf/clients/:id.
  const canRemoveClients = signedInUser?.esfRole === 'owner' || signedInUser?.esfRole === 'admin';
  // Activity monitoring is for the owner and admins; the server sends members no activity at all.
  const showActivity = canViewClientActivity(signedInUser);
  // Linking a client's Zoho Billing customer is financial: owner and admins only (the server agrees).
  const showBilling = canManageClientBilling(signedInUser);
  // The Existing users list names every SellerQI seller who is not a client yet: owner and admins only (the server agrees).
  const showExistingUsers = canAddExistingUsers(signedInUser);
  const menuHeight = DROPDOWN_MENU_ITEM_HEIGHT * (2 + (canRemoveClients ? 1 : 0) + (showActivity ? 1 : 0) + (showBilling ? 1 : 0));
  const [activityClient, setActivityClient] = useState(null);
  const [billingModalClient, setBillingModalClient] = useState(null);
  const signedInUserId = signedInUser?._id;
  const [savedView] = useState(() => readViewState(signedInUserId));
  const [clients, setClients] = useState(() => (Array.isArray(savedView?.clients) ? savedView.clients : []));
  // With a cached list there is nothing to wait for; the refetch below runs in the background.
  const [loading, setLoading] = useState(() => !Array.isArray(savedView?.clients));
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState(() => (typeof savedView?.searchQuery === 'string' ? savedView.searchQuery : ''));
  const [currentPage, setCurrentPage] = useState(() => (Number(savedView?.currentPage) >= 1 ? Number(savedView.currentPage) : 1));
  const [pageSize, setPageSize] = useState(ITEMS_PER_PAGE);
  const hasLoadedRef = useRef(Array.isArray(savedView?.clients));
  const [loginLoadingId, setLoginLoadingId] = useState(null);
  const [notice, setNotice] = useState('');
  const [successNotice, setSuccessNotice] = useState('');
  const [deletingId, setDeletingId] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteConfirmClient, setDeleteConfirmClient] = useState(null);
  const [openDropdownId, setOpenDropdownId] = useState(null);
  const [dropdownPosition, setDropdownPosition] = useState(null);
  const [showAddClientModal, setShowAddClientModal] = useState(false);
  const [projectModalClient, setProjectModalClient] = useState(null);
  const [addClientTab, setAddClientTab] = useState('new'); // 'new' | 'existing'
  const dropdownRef = useRef(null);
  const openDropdownButtonRef = useRef(null);

  const fetchClients = async () => {
    try {
      // Only the very first load shows the spinner; refreshes keep the current rows on screen.
      if (!hasLoadedRef.current) setLoading(true);
      setError('');
      const res = await axiosInstance.get('/app/esf/clients');
      if (res.data?.statusCode === 200 && Array.isArray(res.data.data)) {
        setClients(res.data.data);
        hasLoadedRef.current = true;
      } else {
        setError(res.data?.message || 'Failed to load clients');
      }
    } catch (err) {
      if (err.response?.status === 401) {
        localStorage.removeItem('isEsfAuth');
        navigate('/esf-login', { replace: true });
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
    if (!hasLoadedRef.current) return;
    writeViewState(signedInUserId, { currentPage, searchQuery, clients });
  }, [signedInUserId, currentPage, searchQuery, clients]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target) &&
        openDropdownButtonRef.current &&
        !openDropdownButtonRef.current.contains(e.target)
      ) {
        setOpenDropdownId(null);
        setDropdownPosition(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredClients = clients.filter((c) => {
    // Includes the label so search still works for a member, who has no name to match on.
    const name = `${c.firstName || ''} ${c.lastName || ''} ${c.label || ''}`.toLowerCase();
    const email = (c.email || '').toLowerCase();
    const brand = (c.brandName || '').toLowerCase();
    const q = searchQuery.toLowerCase().trim();
    return !q || name.includes(q) || email.includes(q) || brand.includes(q);
  });

  const totalPages = Math.max(1, Math.ceil(filteredClients.length / pageSize));

  // A restored page can be past the end if the list shrank since (e.g. a client was removed).
  useEffect(() => {
    if (!loading && currentPage > totalPages) setCurrentPage(totalPages);
  }, [loading, currentPage, totalPages]);
  const paginatedClients = filteredClients.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  const formatDate = (dateString) => {
    if (!dateString) return '-';
    return new Date(dateString).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  };

  // Swaps the IBEX* cookies to the client, then opens their dashboard.
  // The ESFToken cookie is untouched, so the portal session survives underneath.
  const handleLoginAsClient = async (client) => {
    try {
      setLoginLoadingId(client._id);
      setNotice('');

      const res = await axiosInstance.post('/app/esf/clients/switch', { clientId: client._id });

      if (res.data?.statusCode === 200) {
        // From the switch response, not the list row: a member's list is redacted, so
        // the row has a label in place of the client's name and email.
        const opened = res.data.data || {};
        localStorage.setItem(
          'loggedInAsClient',
          JSON.stringify({
            clientId: opened.userId || client._id,
            firstName: opened.firstName,
            lastName: opened.lastName,
            email: opened.email,
          })
        );
        localStorage.setItem('isAuth', 'true');
        window.location.href = '/seller-central-checker/dashboard';
      } else {
        setNotice(res.data?.message || 'Failed to open this client');
        setLoginLoadingId(null);
      }
    } catch (err) {
      setNotice(err.response?.data?.message || 'Failed to open this client');
      setLoginLoadingId(null);
    }
  };

  const handleRemoveClient = async (client) => {
    try {
      setDeletingId(client._id);
      setDeleteError('');
      const res = await axiosInstance.delete(`/app/esf/clients/${client._id}`);
      if (res.data?.statusCode === 200) {
        setClients((prev) => prev.filter((c) => c._id !== client._id));
        setDeleteConfirmClient(null);
      } else {
        setDeleteError(res.data?.message || 'Failed to remove client');
      }
    } catch (err) {
      setDeleteError(err.response?.data?.message || 'Failed to remove client');
    } finally {
      setDeletingId(null);
    }
  };

  const connectionCell = (connected, label) =>
    connected ? (
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-green-500/10 border border-green-500/20">
        <Check className="w-4 h-4 text-green-400" aria-label={`${label} connected`} />
      </span>
    ) : (
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-red-500/10 border border-red-500/20">
        <XIcon className="w-4 h-4 text-red-400" aria-label={`${label} not connected`} />
      </span>
    );

  return (
    <div className="bb-con relative min-h-full w-full overflow-hidden bg-[#0E1116] p-4 md:p-6">
      <div className="relative max-w-[1440px] w-full">
        {/* Loading State */}
        {loading && (
          <div className="flex items-center justify-center bb-con-card py-20">
            <div className="bb-spinner" />
            <p className="ml-3 text-[0.875rem] m-0 text-gray-400">Loading clients…</p>
          </div>
        )}

        {/* Error State */}
        {error && !loading && (
          <ErrorBox message={`Error: ${error}`} onRetry={fetchClients} className="mb-6" />
        )}

        {successNotice && (
          <div className="bb-alert bb-alert--ok mb-6">
            <p className="m-0 text-[0.875rem] font-medium">{successNotice}</p>
            <button
              onClick={() => setSuccessNotice('')}
              className="bb-btn-gray mt-2 px-3 py-2 text-sm"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Action-level failures (opening a client, removing one) */}
        {notice && (
          <div className="bb-alert mb-6">
            <p className="m-0 text-[0.875rem] font-medium">{notice}</p>
            <button
              onClick={() => setNotice('')}
              className="bb-btn-gray mt-2 px-3 py-2 text-sm"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Login-in-progress overlay */}
        {loginLoadingId &&
          createPortal(
            <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-sm">
              <div className="bb-con-card shadow-2xl px-8 py-6 flex flex-col items-center gap-4 min-w-[216px]">
                <div className="w-12 h-12 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
                <p className="text-gray-200 font-medium">Logging in as client…</p>
                <p className="text-gray-500 text-sm">Please wait</p>
              </div>
            </div>,
            document.body
          )}

        {!loading && !error && (
          <>
            {/* Search and Actions */}
            <div className="bb-con-card p-4 md:p-5 mb-5">
              <div className="flex flex-col xl:flex-row gap-5 items-stretch">
                <div className="flex flex-col gap-3 w-full xl:w-[52%] 2xl:w-[50%] bb-con-box p-4">
                  <div className="relative flex-1 min-w-0">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
                    <input
                      type="text"
                      placeholder="Search name, email, brand…"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setCurrentPage(1);
                      }}
                      className="w-full pl-8 pr-3 py-2.5 text-sm"
                    />
                  </div>
                </div>

                <div className="flex flex-1 items-center justify-end gap-4">
                  <div className="bb-con-box px-4 py-3">
                    <p className="m-0 text-[1.375rem] font-bold tabular-nums text-gray-50">{filteredClients.length}</p>
                    <p className="m-0 text-[0.8125rem]" style={{ color: '#9AA4B2' }}>Total clients</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setAddClientTab('new'); setShowAddClientModal(true); }}
                    className="bb-btn-primary"
                  >
                    <UserPlus className="w-4 h-4" />
                    Add client
                  </button>
                </div>
              </div>
            </div>

            {/* Table */}
            <div className="bb-con-card px-5 pt-2 pb-4">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[882px]">
                  <thead>
                    <tr>
                      <th className="text-left min-w-[135px]">Client</th>
                      <th className="text-left">Brand</th>
                      <th className="text-left">Project</th>
                      {showBilling && (
                        <th className="text-left">Billing</th>
                      )}
                      <th className="text-center">SpAPI</th>
                      <th className="text-center">Ads</th>
                      <th className="text-center">Added By</th>
                      {showActivity && (
                        <th className="text-center whitespace-nowrap">Last active</th>
                      )}
                      <th className="text-center whitespace-nowrap">Joining Date</th>
                      <th className="text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedClients.map((client) => {
                      const isDropdownOpen = openDropdownId === client._id;
                      return (
                        <tr key={client._id} className="group">
                          <td>
                            <div className="flex items-center gap-2">
                              <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0 border bg-sky-500/10 border-sky-400/20">
                                <span className="text-gray-100 text-xs font-semibold">
                                  {client.identityRedacted
                                    ? (client.label?.[0] || '?').toUpperCase()
                                    : (client.firstName?.[0] || '') + (client.lastName?.[0] || '')}
                                </span>
                              </div>

                              {/*
                                Members see the client's label — the same Zoho project or
                                brand the Messages page uses — never their name, email or
                                phone. The server has already withheld those fields; this
                                only decides what to show in their place. Reading the label
                                in the inbox and then finding the person here would have made
                                that redaction pointless.
                              */}
                              {client.identityRedacted ? (
                                <div className="min-w-0">
                                  <p className="m-0 text-[0.875rem] font-bold text-gray-50 break-words">
                                    {client.label || '-'}
                                  </p>
                                  <p className="m-0 text-[0.7813rem] flex items-center gap-1 mt-0.5" style={{ color: '#9AA4B2' }}>
                                    <Lock className="w-3 h-3 shrink-0" />
                                    Contact details hidden
                                  </p>
                                </div>
                              ) : (
                                <div className="min-w-0">
                                  <p className="m-0 text-[0.875rem] font-bold text-gray-50 break-words">
                                    {client.firstName} {client.lastName}
                                  </p>
                                  <p className="m-0 text-[0.7813rem] break-all flex items-center gap-1 mt-0.5" style={{ color: '#9AA4B2' }}>
                                    <Mail className="w-3 h-3 shrink-0" />
                                    {client.email}
                                  </p>
                                  <p className="m-0 text-[0.7813rem]" style={{ color: '#9AA4B2' }}>{client.phone || '-'}</p>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="text-xs text-gray-400">
                            <span className="line-clamp-2">{client.brandName || '-'}</span>
                          </td>
                          <td className="text-xs">
                            {client.zohoProject?.projectId ? (
                              <span className="line-clamp-2 text-gray-300" title={client.zohoProject.projectName}>
                                {client.zohoProject.projectName}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setProjectModalClient(client)}
                                className="bb-btn-light"
                              >
                                Connect
                              </button>
                            )}
                          </td>
                          {showBilling && (
                            <td className="text-xs">
                              {client.billing?.linked ? (
                                <span
                                  className="line-clamp-2 text-gray-300"
                                  title={client.billing.linkSource === 'manual' ? 'Linked by hand' : 'Linked automatically by email'}
                                >
                                  {client.billing.customerName || 'Linked'}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setBillingModalClient(client)}
                                  className="bb-btn-light"
                                >
                                  Link
                                </button>
                              )}
                            </td>
                          )}
                          <td className="text-center text-xs">
                            {connectionCell(client.hasSpApi === true, 'Seller account')}
                          </td>
                          <td className="text-center text-xs">
                            {connectionCell(client.hasAdsApi === true, 'Ads account')}
                          </td>
                          <td className="text-center">
                            <Badge tone="muted">
                              {client.addedByName || '-'}
                            </Badge>
                          </td>
                          {showActivity && (
                            <td className="text-center">
                              <LastActiveBadge lastActiveAt={client.lastActiveAt} isActiveNow={client.isActiveNow} />
                            </td>
                          )}
                          <td className="text-center text-xs text-gray-500 whitespace-nowrap">
                            {formatDate(client.createdAt)}
                          </td>
                          <td>
                            <div className="flex items-center justify-center">
                              <button
                                type="button"
                                ref={isDropdownOpen ? openDropdownButtonRef : undefined}
                                onClick={(e) => {
                                  if (isDropdownOpen) {
                                    setOpenDropdownId(null);
                                    setDropdownPosition(null);
                                  } else {
                                    openDropdownButtonRef.current = e.currentTarget;
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const spaceBelow = window.innerHeight - rect.bottom;
                                    const openAbove = spaceBelow < menuHeight && rect.top >= spaceBelow;
                                    setDropdownPosition({
                                      left: Math.max(8, rect.right - DROPDOWN_MENU_WIDTH),
                                      top: openAbove ? rect.top - menuHeight - 4 : rect.bottom + 4,
                                    });
                                    setOpenDropdownId(client._id);
                                  }
                                }}
                                className="bb-icon-btn"
                                aria-label="Actions"
                                aria-expanded={isDropdownOpen}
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

              <TablePagination
                page={currentPage}
                pageSize={pageSize}
                total={filteredClients.length}
                shown={paginatedClients.length}
                onPage={setCurrentPage}
                onPageSize={(n) => { setPageSize(n); setCurrentPage(1); }}
              />
            </div>

            {filteredClients.length === 0 && (
              <div className="bb-con-card py-16 text-center mt-5">
                <div className="w-12 h-12 rounded-lg bg-[#242A35] flex items-center justify-center mx-auto mb-3">
                  <Users className="w-6 h-6 text-gray-500" />
                </div>
                <h4 className="text-[1rem] font-bold text-gray-100 m-0">No clients found</h4>
                <p className="text-[0.875rem] text-gray-400 mt-1 max-w-sm mx-auto">
                  Click &quot;Add client&quot; above to register a new client.
                </p>
              </div>
            )}

            {/* Add client modal */}
            {showAddClientModal &&
              createPortal(
                <div
                  className="bb-con fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
                  onClick={() => setShowAddClientModal(false)}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="esf-add-client-modal-title"
                >
                  <div
                    className="bb-con-card w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between p-4 md:p-5 border-b border-dashed border-[#3A4352]">
                      <div className="flex items-center gap-2">
                        <div className="w-10 h-10 rounded-lg bg-[#E5484D]/15 flex items-center justify-center">
                          <UserPlus className="w-4 h-4 text-blue-400" />
                        </div>
                        <div>
                          <h2 id="esf-add-client-modal-title" className="m-0 text-[1.0563rem] font-bold text-gray-50">
                            Add client
                          </h2>
                          <p className="m-0 text-[0.7719rem]" style={{ color: '#6F7887' }}>
                            {addClientTab === 'new' || !showExistingUsers
                              ? 'Create a brand new client account'
                              : 'Adopt an existing SellerQI seller'}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowAddClientModal(false)}
                        className="bb-icon-btn"
                        aria-label="Close"
                      >
                        <XIcon className="w-5 h-5" />
                      </button>
                    </div>
                    {/* Two ways in: create a fresh account, or adopt a seller
                        who already has one. */}
                    {showExistingUsers && (
                      <div className="px-4 md:px-6 pt-4">
                        <TabPills
                          ariaLabel="Add client"
                          value={addClientTab}
                          onChange={setAddClientTab}
                          tabs={[
                            { key: 'new', label: 'New client' },
                            { key: 'existing', label: 'Existing users' },
                          ]}
                        />
                      </div>
                    )}

                    <div className="p-4 md:p-6">
                      {addClientTab === 'new' || !showExistingUsers ? (
                        <EsfAddClientForm
                          showCancelButton
                          onCancel={() => setShowAddClientModal(false)}
                          onCreated={(client) => {
                            setClients((prev) => [client, ...prev]);
                            setShowAddClientModal(false);
                            setCurrentPage(1);
                            // TEMPORARY: onboarding is bypassed, so go straight to
                            // the dashboard. Restore the line below to send a new
                            // client into the Amazon connect flow instead.
                            // navigate(`/esf/client/${client._id}/connect-to-amazon`);
                            window.location.href = '/seller-central-checker/dashboard';
                          }}
                        />
                      ) : (
                        <EsfExistingUsersPicker
                          onCancel={() => setShowAddClientModal(false)}
                          onLinked={(message) => {
                            setShowAddClientModal(false);
                            setSuccessNotice(message || 'Clients added successfully');
                            setCurrentPage(1);
                            fetchClients();
                          }}
                        />
                      )}
                    </div>
                  </div>
                </div>,
                document.body
              )}

            {/* Actions dropdown (portal so it is not clipped by table overflow) */}
            {openDropdownId && dropdownPosition && (() => {
              const client = paginatedClients.find((c) => c._id === openDropdownId);
              if (!client) return null;
              return createPortal(
                <div
                  ref={dropdownRef}
                  className="fixed z-[100] min-w-[162px] w-[162px] py-1 rounded-lg bg-[#151922] border border-[#2E3542] shadow-2xl"
                  style={{
                    left: dropdownPosition.left,
                    top: Math.max(8, Math.min(dropdownPosition.top, window.innerHeight - menuHeight - 8)),
                  }}
                >
                  {showActivity && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenDropdownId(null);
                        setDropdownPosition(null);
                        setActivityClient(client);
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-blue-300 hover:bg-[#1B202A] hover:text-blue-200"
                    >
                      <Radio className="w-3.5 h-3.5" />
                      View activity
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      handleLoginAsClient(client);
                    }}
                    disabled={loginLoadingId === client._id}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-green-500 hover:bg-[#1B202A] hover:text-green-400 disabled:opacity-50"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Login as client
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      setProjectModalClient(client);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-gray-300 hover:bg-[#1B202A] hover:text-gray-100"
                  >
                    <FolderGit2 className="w-3.5 h-3.5" />
                    {client.zohoProject?.projectId ? 'Change project' : 'Connect a project'}
                  </button>
                  {showBilling && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenDropdownId(null);
                        setDropdownPosition(null);
                        setBillingModalClient(client);
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-gray-300 hover:bg-[#1B202A] hover:text-gray-100"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      {client.billing?.linked ? 'Change billing' : 'Link billing'}
                    </button>
                  )}
                  {canRemoveClients && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      setDeleteConfirmClient(client);
                    }}
                    disabled={deletingId === client._id}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-red-500 hover:bg-[#1B202A] hover:text-red-400 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove from portal
                  </button>
                  )}
                </div>,
                document.body
              );
            })()}

            {/* Remove confirmation */}
            {deleteConfirmClient && canRemoveClients && (
              <div
                className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[210] p-4"
                onClick={() => !deletingId && setDeleteConfirmClient(null)}
              >
                <div
                  className="bb-con-card max-w-md w-full p-6 shadow-2xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <h3 className="text-[0.9344rem] font-bold text-gray-50 mb-2">Remove from portal</h3>
                  <p className="text-sm text-gray-400 mb-4">
                    Remove {deleteConfirmClient.firstName} {deleteConfirmClient.lastName}
                    {deleteConfirmClient.email ? ` (${deleteConfirmClient.email})` : ''} from the eStore Factory
                    portal? Their SellerQI account, Amazon connection and data are kept — they simply stop being
                    an ESF client, and the team can no longer open or manage their account.
                  </p>
                  <p className="text-xs text-gray-500 mb-4">
                    Deleting a seller account entirely is done by a super admin, not from this portal.
                  </p>
                  {deleteError && <p className="text-xs text-red-400 mb-4">{deleteError}</p>}
                  <div className="flex gap-2">
                    <button
                      onClick={() => setDeleteConfirmClient(null)}
                      disabled={!!deletingId}
                      className="bb-btn-gray flex-1 px-4 py-2 text-sm"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleRemoveClient(deleteConfirmClient)}
                      disabled={!!deletingId}
                      className="bb-btn-primary flex-1"
                    >
                      {deletingId ? 'Removing…' : 'Remove from portal'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        <UserActivityDrawer
          open={Boolean(activityClient)}
          onClose={() => setActivityClient(null)}
          timelineUrl={activityClient ? `/app/esf/activity/clients/${activityClient._id}` : null}
          title={activityClient?.label || `${activityClient?.firstName || ''} ${activityClient?.lastName || ''}`.trim()}
        />

        {/* Connect this client to an existing Zoho project. Refetches the list on
            success so the Project column reflects the change immediately. */}
        {projectModalClient && (
          <EsfConnectProjectModal
            client={projectModalClient}
            onClose={() => setProjectModalClient(null)}
            onChanged={fetchClients}
          />
        )}

        {billingModalClient && showBilling && (
          <EsfConnectBillingModal
            client={billingModalClient}
            baseUrl={`/app/esf/clients/${billingModalClient._id}`}
            onClose={() => setBillingModalClient(null)}
            onChanged={fetchClients}
          />
        )}
      </div>
    </div>
  );
};

export default EsfClients;
