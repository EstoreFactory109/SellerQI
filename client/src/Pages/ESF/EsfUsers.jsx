import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  UserCog,
  Search,
  Trash2,
  MoreVertical,
  X as XIcon,
  Mail,
  UserPlus,
  Send,
  Clock,
  RefreshCw,
  Shield,
  ShieldCheck,
  Users,
  Crown,
  Pencil,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import axiosInstance from '../../config/axios.config.js';
import { TablePagination } from '../../Components/Shared/index.js';
import { Badge, ErrorBox } from '../Admin/bbConsole.jsx';
import EsfInviteUserForm from '../../Components/ESF/EsfInviteUserForm.jsx';
import EsfPagePermissionsModal from '../../Components/ESF/EsfPagePermissionsModal.jsx';
import EsfClientAccessModal from '../../Components/ESF/EsfClientAccessModal.jsx';
import { useEsfUser } from '../../contexts/EsfUserContext.js';
import RenameDialog from '../../Components/Shared/RenameDialog.jsx';

/** Badge styling per role. Owner is visually distinct — it is not assignable. */
const ROLE_BADGE = {
  owner: { label: 'Owner', tone: 'warning', Icon: Crown },
  admin: { label: 'Admin', tone: 'primary', Icon: Shield },
  member: { label: 'Member', tone: 'muted', Icon: null },
};

const ITEMS_PER_PAGE = 10;
const DROPDOWN_MENU_WIDTH = 160;
const DROPDOWN_MENU_HEIGHT = 165;

/** Staff who joined by invitation may have only a nickname, or nothing but an email. */
const nameOf = (user) => user.displayName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;
const initialsOf = (user) => {
  const name = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email || '';
  return name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
};

const EsfUsers = () => {
  const navigate = useNavigate();
  const signedInUser = useEsfUser();
  // Only the owner and admins may manage the team; members see it read-only.
  const canManageTeam = signedInUser?.esfRole === 'owner' || signedInUser?.esfRole === 'admin';
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(ITEMS_PER_PAGE);
  const [deletingId, setDeletingId] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteConfirmUser, setDeleteConfirmUser] = useState(null);
  const [openDropdownId, setOpenDropdownId] = useState(null);
  const [dropdownPosition, setDropdownPosition] = useState(null);
  const [showAddUserModal, setShowAddUserModal] = useState(false);
  const [invites, setInvites] = useState([]);
  const [permissionsMember, setPermissionsMember] = useState(null);
    const [clientsMember, setClientsMember] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);
  // In-page confirmation for "Make admin" / "Make member" (was window.confirm).
  const [roleTarget, setRoleTarget] = useState(null);
  const [roleSaving, setRoleSaving] = useState(false);
  const [roleError, setRoleError] = useState('');
  const dropdownRef = useRef(null);
  const openDropdownButtonRef = useRef(null);

  const fetchUsers = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await axiosInstance.get('/app/esf/users');
      if (res.data?.statusCode === 200 && Array.isArray(res.data.data)) {
        setUsers(res.data.data);
      } else {
        setError(res.data?.message || 'Failed to load team members');
      }
    } catch (err) {
      if (err.response?.status === 401) {
        localStorage.removeItem('isEsfAuth');
        navigate('/esf-login', { replace: true });
        return;
      }
      setError(err.response?.data?.message || 'Failed to load team members');
    } finally {
      setLoading(false);
    }
  };

  const fetchInvites = async () => {
    try {
      const res = await axiosInstance.get('/app/esf/invites');
      if (res.data?.statusCode === 200 && Array.isArray(res.data.data)) {
        setInvites(res.data.data);
      }
    } catch (_) {
      // A failed invite list must not blank the members table.
    }
  };

  useEffect(() => {
    fetchUsers();
    fetchInvites();
  }, []);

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

  const filteredUsers = users.filter((u) => {
    const name = nameOf(u).toLowerCase();
    const email = (u.email || '').toLowerCase();
    const q = searchQuery.toLowerCase().trim();
    return !q || name.includes(q) || email.includes(q);
  });

  const paginatedUsers = filteredUsers.slice(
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

  const handleRemoveUser = async (user) => {
    try {
      setDeletingId(user._id);
      setDeleteError('');
      const res = await axiosInstance.delete(`/app/esf/users/${user._id}`);
      if (res.data?.statusCode === 200) {
        setUsers((prev) => prev.filter((u) => u._id !== user._id));
        setDeleteConfirmUser(null);
      } else {
        setDeleteError(res.data?.message || 'Failed to remove team member');
      }
    } catch (err) {
      // No response at all means the request timed out or never reached the
      // server — say so, rather than implying the server refused it.
      setDeleteError(
        err.response
          ? (err.response.data?.message || 'Failed to remove team member')
          : 'No response from the server. The request timed out - please try again.'
      );
    } finally {
      setDeletingId(null);
    }
  };

  const nextRoleOf = (user) => (user.esfRole === 'admin' ? 'member' : 'admin');

  const openRoleConfirm = (user) => {
    setRoleError('');
    setRoleTarget(user);
  };

  const handleChangeRole = async () => {
    const user = roleTarget;
    const nextRole = nextRoleOf(user);
    setRoleSaving(true);
    setRoleError('');
    try {
      const res = await axiosInstance.patch(`/app/esf/users/${user._id}/role`, { role: nextRole });
      if (res.data?.statusCode === 200) {
        setUsers((prev) => prev.map((u) => (u._id === user._id ? { ...u, esfRole: nextRole } : u)));
        setRoleTarget(null);
      } else {
        setRoleError(res.data?.message || 'Failed to change role');
      }
    } catch (err) {
      setRoleError(err.response?.data?.message || 'Failed to change role');
    } finally {
      setRoleSaving(false);
    }
  };

  // Called by RenameDialog; throwing keeps the dialog open with the message.
  const saveName = async (name) => {
    const user = renameTarget;
    let res;
    try {
      res = await axiosInstance.patch(`/app/esf/users/${user._id}/name`, { name });
    } catch (err) {
      throw new Error(err.response?.data?.errors?.[0]?.msg || err.response?.data?.message || 'Failed to update the name');
    }
    if (res.data?.statusCode !== 200 || !res.data.data) {
      throw new Error(res.data?.message || 'Failed to update the name');
    }
    const updated = res.data.data;
    setUsers((prev) => prev.map((u) => (u._id === user._id
      ? { ...u, firstName: updated.firstName, lastName: updated.lastName, displayName: updated.displayName }
      : u)));
    setRenameTarget(null);
  };

  const handleResendInvite = async (invite) => {
    try {
      setDeletingId(invite._id);
      setError('');
      const res = await axiosInstance.post(`/app/esf/invites/${invite._id}/resend`);
      if (res.data?.statusCode === 200) fetchInvites();
      else setError(res.data?.message || 'Failed to resend the invitation');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to resend the invitation');
    } finally {
      setDeletingId(null);
    }
  };

  const handleRevokeInvite = async (invite) => {
    try {
      setDeletingId(invite._id);
      setError('');
      const res = await axiosInstance.delete(`/app/esf/invites/${invite._id}`);
      if (res.data?.statusCode === 200) setInvites((prev) => prev.filter((i) => i._id !== invite._id));
      else setError(res.data?.message || 'Failed to revoke the invitation');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to revoke the invitation');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="bb-con relative min-h-full w-full overflow-hidden bg-[#0E1116] p-4 md:p-6">
      <div className="relative max-w-[1440px] w-full">
        {/* Loading State */}
        {loading && (
          <div className="flex items-center justify-center bb-con-card py-20">
            <div className="bb-spinner" />
            <p className="ml-3 text-[0.875rem] m-0 text-gray-400">Loading team members…</p>
          </div>
        )}

        {/* Error State */}
        {error && !loading && (
          <ErrorBox message={`Error: ${error}`} onRetry={fetchUsers} className="mb-6" />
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
                      placeholder="Search name, email…"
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
                    <p className="m-0 text-[1.375rem] font-bold tabular-nums text-gray-50">{filteredUsers.length}</p>
                    <p className="m-0 text-[0.8125rem]" style={{ color: '#9AA4B2' }}>Team members</p>
                  </div>
                  {canManageTeam && (
                  <button
                    type="button"
                    onClick={() => setShowAddUserModal(true)}
                    className="bb-btn-primary"
                  >
                    <Send className="w-4 h-4" />
                    Invite user
                  </button>
                  )}
                </div>
              </div>
            </div>

            {/* Pending invitations — people who have been emailed but not joined yet */}
            {canManageTeam && invites.length > 0 && (
              <div className="bb-con-card mb-5 overflow-hidden">
                <div className="px-5 py-4 border-b border-dashed border-[#3A4352] flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-300" />
                  <h2 className="m-0 text-[0.9344rem] font-bold text-gray-50">
                    Pending invitations ({invites.length})
                  </h2>
                </div>
                <div className="divide-y divide-dashed divide-[#3A4352]">
                  {invites.map((invite) => (
                    <div key={invite._id} className="flex flex-wrap items-center gap-3 px-5 py-3.5 transition-colors hover:bg-[#1B202A]">
                      <Mail className="w-4 h-4 text-gray-500 shrink-0" />
                      <span className="text-[0.875rem] text-gray-100 break-all min-w-0 flex-1">
                        {invite.name && <span className="font-medium">{invite.name} · </span>}
                        {invite.email}
                      </span>

                      <Badge tone={(ROLE_BADGE[invite.role] || ROLE_BADGE.member).tone}>
                        {(ROLE_BADGE[invite.role] || ROLE_BADGE.member).label}
                      </Badge>

                      <span className={`text-[0.8125rem] ${invite.isExpired ? 'text-red-300' : 'text-gray-500'}`}>
                        {invite.isExpired ? 'Expired' : `Expires ${formatDate(invite.expiresAt)}`}
                      </span>

                      <button
                        type="button"
                        onClick={() => handleResendInvite(invite)}
                        disabled={deletingId === invite._id}
                        className="bb-btn-light"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Resend
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRevokeInvite(invite)}
                        disabled={deletingId === invite._id}
                        className="bb-btn-gray inline-flex items-center gap-1 px-3 py-1.5 text-[0.8125rem]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Table */}
            <div className="bb-con-card px-5 pt-2 pb-4">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[864px]">
                  <thead>
                    <tr>
                      <th className="text-left min-w-[135px]">Member</th>
                      <th className="text-center">Role</th>
                      <th className="text-center">Page Access</th>
                      <th className="text-center whitespace-nowrap">Client Access</th>
                      <th className="text-center whitespace-nowrap">Clients Added</th>
                      <th className="text-center whitespace-nowrap">Last Login</th>
                      <th className="text-center whitespace-nowrap">Joining Date</th>
                      <th className="text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedUsers.map((user) => {
                      const isDropdownOpen = openDropdownId === user._id;
                      return (
                        <tr key={user._id} className="group">
                          <td>
                            <div className="flex items-center gap-2">
                              <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0 border bg-violet-500/15 border-violet-400/20">
                                <span className="text-gray-100 text-xs font-semibold">
                                  {initialsOf(user)}
                                </span>
                              </div>
                              <div className="min-w-0">
                                <p className="m-0 text-[0.875rem] font-bold text-gray-50 break-words">
                                  {nameOf(user)}
                                </p>
                                <p className="m-0 text-[0.7813rem] break-all flex items-center gap-1 mt-0.5" style={{ color: '#9AA4B2' }}>
                                  <Mail className="w-3 h-3 shrink-0" />
                                  {user.email}
                                </p>
                                <p className="m-0 text-[0.7813rem]" style={{ color: '#9AA4B2' }}>{user.phone || '-'}</p>
                              </div>
                            </div>
                          </td>
                          <td className="text-center">
                            {(() => {
                              const badge = ROLE_BADGE[user.esfRole] || ROLE_BADGE.member;
                              const Icon = badge.Icon;
                              return (
                                <Badge tone={badge.tone}>
                                  {Icon && <Icon className="w-3 h-3 shrink-0" />}
                                  {badge.label}
                                </Badge>
                              );
                            })()}
                          </td>
                          <td className="text-center">
                            {user.isOwner ? (
                              <span className="text-xs text-gray-500">All pages</span>
                            ) : (user.esfDeniedPages?.length || 0) === 0 ? (
                              <Badge tone="muted">
                                All pages
                              </Badge>
                            ) : (
                              <Badge tone="warning">
                                {user.esfDeniedPages.length} blocked
                              </Badge>
                            )}
                          </td>
                          <td className="text-center">
                            {/* Owners and admins are exempt, so a count would be a lie.
                                Zero is amber because that member can see nothing. */}
                            {user.isOwner || user.esfRole === 'admin' ? (
                              <span className="text-xs text-gray-500">All clients</span>
                            ) : (user.esfAllowedClients?.length || 0) === 0 ? (
                              <Badge tone="warning">
                                None
                              </Badge>
                            ) : (
                              <Badge tone="muted" className="tabular-nums">
                                {user.esfAllowedClients.length} allocated
                              </Badge>
                            )}
                          </td>
                          <td className="text-center">
                            <Badge tone="muted" className="tabular-nums">
                              {user.clientsAdded ?? 0}
                            </Badge>
                          </td>
                          <td className="text-center text-xs text-gray-500 whitespace-nowrap">
                            {formatDate(user.lastLoginAt)}
                          </td>
                          <td className="text-center text-xs text-gray-500 whitespace-nowrap">
                            {formatDate(user.createdAt)}
                          </td>
                          <td>
                            <div className="flex items-center justify-center">
                              {(!canManageTeam || user.isOwner) ? (
                                <span
                                  className="text-xs"
                                  style={{ color: 'rgb(107 114 128)' }}
                                  title={user.isOwner ? 'The portal owner cannot be modified' : 'Only the owner and admins can manage team members'}
                                >
                                  —
                                </span>
                              ) : (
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
                                    const openAbove = spaceBelow < DROPDOWN_MENU_HEIGHT && rect.top >= spaceBelow;
                                    setDropdownPosition({
                                      left: Math.max(8, rect.right - DROPDOWN_MENU_WIDTH),
                                      top: openAbove ? rect.top - DROPDOWN_MENU_HEIGHT - 4 : rect.bottom + 4,
                                    });
                                    setOpenDropdownId(user._id);
                                  }
                                }}
                                className="bb-icon-btn"
                                aria-label="Actions"
                                aria-expanded={isDropdownOpen}
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                              )}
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
                shown={paginatedUsers.length}
                onPage={setCurrentPage}
                onPageSize={(n) => { setPageSize(n); setCurrentPage(1); }}
              />
            </div>

            {filteredUsers.length === 0 && (
              <div className="bb-con-card py-16 text-center mt-5">
                <div className="w-12 h-12 rounded-lg bg-[#242A35] flex items-center justify-center mx-auto mb-3">
                  <UserCog className="w-6 h-6 text-gray-500" />
                </div>
                <h4 className="text-[1rem] font-bold text-gray-100 m-0">No team members found</h4>
                <p className="text-[0.875rem] text-gray-400 mt-1 max-w-sm mx-auto">
                  Click &quot;Add user&quot; above to give a colleague access.
                </p>
              </div>
            )}

            {/* Add user modal */}
            {showAddUserModal && canManageTeam &&
              createPortal(
                <div
                  className="bb-con fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
                  onClick={() => setShowAddUserModal(false)}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="esf-add-user-modal-title"
                >
                  <div
                    className="bb-con-card w-full max-w-xl max-h-[90vh] overflow-y-auto shadow-2xl"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between p-4 md:p-5 border-b border-dashed border-[#3A4352]">
                      <div className="flex items-center gap-2">
                        <div className="w-10 h-10 rounded-lg bg-[#E5484D]/15 flex items-center justify-center">
                          <UserPlus className="w-4 h-4 text-blue-400" />
                        </div>
                        <div>
                          <h2 id="esf-add-user-modal-title" className="m-0 text-[1.0563rem] font-bold text-gray-50">
                            Invite a team member
                          </h2>
                          <p className="m-0 text-[0.7719rem]" style={{ color: '#6F7887' }}>They join straight from the emailed link</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowAddUserModal(false)}
                        className="bb-icon-btn"
                        aria-label="Close"
                      >
                        <XIcon className="w-5 h-5" />
                      </button>
                    </div>
                    <div className="p-4 md:p-6">
                      <EsfInviteUserForm
                        showCancelButton
                        onCancel={() => setShowAddUserModal(false)}
                        onSent={(invite) => {
                          setInvites((prev) => [invite, ...prev]);
                          setShowAddUserModal(false);
                        }}
                      />
                    </div>
                  </div>
                </div>,
                document.body
              )}

            {/* Actions dropdown (portal so it is not clipped by table overflow) */}
            {openDropdownId && dropdownPosition && (() => {
              const user = paginatedUsers.find((u) => u._id === openDropdownId);
              if (!user) return null;
              return createPortal(
                <div
                  ref={dropdownRef}
                  className="fixed z-[100] min-w-[144px] w-[144px] py-1 rounded-lg bg-[#151922] border border-[#2E3542] shadow-2xl"
                  style={{
                    left: dropdownPosition.left,
                    top: Math.max(8, Math.min(dropdownPosition.top, window.innerHeight - DROPDOWN_MENU_HEIGHT - 8)),
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      setPermissionsMember(user);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-blue-400 hover:bg-[#1B202A] hover:text-blue-300"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Page access
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      setClientsMember(user);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-blue-400 hover:bg-[#1B202A] hover:text-blue-300"
                  >
                    <Users className="w-3.5 h-3.5" />
                    Client access
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      setRenameTarget(user);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-gray-300 hover:bg-[#1B202A] hover:text-gray-100"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Set name
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      openRoleConfirm(user);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-gray-300 hover:bg-[#1B202A] hover:text-gray-100"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    {user.esfRole === 'admin' ? 'Make member' : 'Make admin'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDropdownId(null);
                      setDropdownPosition(null);
                      setDeleteConfirmUser(user);
                    }}
                    disabled={deletingId === user._id}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[0.8125rem] text-red-500 hover:bg-[#1B202A] hover:text-red-400 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove access
                  </button>
                </div>,
                document.body
              );
            })()}

            {/* Role change confirmation */}
            {roleTarget && createPortal(
              <div
                className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[210] p-4"
                onClick={() => !roleSaving && setRoleTarget(null)}
                role="dialog"
                aria-modal="true"
                aria-labelledby="esf-role-dialog-title"
              >
                <div
                  className="bb-con-card max-w-md w-full p-6 shadow-2xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-2 mb-3">
                    <div className="w-10 h-10 rounded-lg bg-[#E5484D]/15 flex items-center justify-center">
                      <Shield className="w-4 h-4 text-blue-400" />
                    </div>
                    <h3 id="esf-role-dialog-title" className="m-0 text-[0.9344rem] font-bold text-gray-50">
                      {nextRoleOf(roleTarget) === 'admin' ? 'Make admin' : 'Make member'}
                    </h3>
                  </div>
                  <p className="text-sm text-gray-400 mb-1">
                    Change <span className="text-gray-200 font-medium">{nameOf(roleTarget)}</span> from{' '}
                    <span className="text-gray-200">{(ROLE_BADGE[roleTarget.esfRole] || ROLE_BADGE.member).label}</span> to{' '}
                    <span className="text-gray-200">{(ROLE_BADGE[nextRoleOf(roleTarget)] || ROLE_BADGE.member).label}</span>?
                  </p>
                  <p className="text-xs text-gray-500 mb-4">
                    {nextRoleOf(roleTarget) === 'admin'
                      ? 'Admins can see client details, open client accounts, and manage team members.'
                      : 'Members work only on the clients assigned to them, can open only those client accounts, and cannot manage the team.'}
                  </p>
                  {roleError && <p className="text-xs text-red-400 mb-4">{roleError}</p>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setRoleTarget(null)}
                      disabled={roleSaving}
                      className="bb-btn-gray flex-1 px-4 py-2 text-sm"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleChangeRole}
                      disabled={roleSaving}
                      className="bb-btn-primary flex-1"
                    >
                      {roleSaving ? 'Saving…' : 'Change role'}
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

            <RenameDialog
              open={!!renameTarget}
              title="Set name"
              description={renameTarget?.email}
              initialValue={renameTarget ? `${renameTarget.firstName || ''} ${renameTarget.lastName || ''}`.trim() : ''}
              placeholder="e.g. Priya Sharma"
              tone="esf"
              onCancel={() => setRenameTarget(null)}
              onSave={saveName}
            />

            {permissionsMember && (
              <EsfPagePermissionsModal
                member={permissionsMember}
                onClose={() => setPermissionsMember(null)}
                onSaved={(userId, deniedPages) => {
                  setUsers((prev) => prev.map((u) => (u._id === userId ? { ...u, esfDeniedPages: deniedPages } : u)));
                  setPermissionsMember(null);
                }}
              />
            )}

            {clientsMember && (
              <EsfClientAccessModal
                member={clientsMember}
                onClose={() => setClientsMember(null)}
                onSaved={(userId, clientIds) => {
                  setUsers((prev) => prev.map((u) => (
                    u._id === userId ? { ...u, esfAllowedClients: clientIds } : u
                  )));
                  setClientsMember(null);
                }}
              />
            )}

            {/* Remove confirmation */}
            {deleteConfirmUser && (
              <div
                className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[210] p-4"
                onClick={() => !deletingId && setDeleteConfirmUser(null)}
              >
                <div
                  className="bb-con-card max-w-md w-full p-6 shadow-2xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <h3 className="text-[0.9344rem] font-bold text-gray-50 mb-2">Remove access</h3>
                  <p className="text-sm text-gray-400 mb-4">
                    Permanently delete the account for {nameOf(deleteConfirmUser)}
                    {deleteConfirmUser.email && nameOf(deleteConfirmUser) !== deleteConfirmUser.email ? ` (${deleteConfirmUser.email})` : ''}? Their account and data are
                    removed from the database and they can no longer sign in. This cannot be undone — you would
                    need to invite them again.
                  </p>
                  {deleteError && <p className="text-xs text-red-400 mb-4">{deleteError}</p>}
                  <div className="flex gap-2">
                    <button
                      onClick={() => setDeleteConfirmUser(null)}
                      disabled={!!deletingId}
                      className="bb-btn-gray flex-1 px-4 py-2 text-sm"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => handleRemoveUser(deleteConfirmUser)}
                      disabled={!!deletingId}
                      className="bb-btn-primary flex-1"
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
    </div>
  );
};

export default EsfUsers;
