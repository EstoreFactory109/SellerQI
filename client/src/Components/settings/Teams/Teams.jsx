import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Mail,
  User,
  Send,
  Loader2,
  CheckCircle,
  AlertCircle,
  Clock,
  RefreshCw,
  Trash2,
  Pencil,
  ShieldCheck,
} from 'lucide-react';
import { useSelector } from 'react-redux';
import axiosInstance from '../../../config/axios.config.js';
import RenameDialog from '../../Shared/RenameDialog.jsx';
import { PageAccessPicker, MemberPageAccessModal, accessLabel, deniedFrom } from './MemberPageAccess.jsx';
import { SetHead } from '../SettingsUi.jsx';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

/**
 * "Add member" — invite people to help run this seller account.
 *
 * Mirrors the ESF portal's team page, for a seller: invite by email (with an
 * optional name and page access). Opening the emailed link signs the member
 * straight in to this account; there is no form and no password. Next time they
 * use "Log in as a member" on the sign-in page, which emails them a one-time link.
 *
 * Page access is the owner's to set. A member inviting someone passes on their
 * own limits (the server enforces both).
 */
const Teams = () => {
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [inviting, setInviting] = useState(false);

  const [busyId, setBusyId] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);

  // Page access: the pages that can be switched on/off, what the invite grants,
  // and the member whose access is being edited.
  const isMemberSession = useSelector((state) => state.Auth?.user?.isMemberSession === true);
  const [pages, setPages] = useState([]);
  const [inviteAllowed, setInviteAllowed] = useState(new Set());
  const [customiseAccess, setCustomiseAccess] = useState(false);
  const [accessTarget, setAccessTarget] = useState(null);

  const flash = (setter, message) => {
    setter(message);
    setTimeout(() => setter(''), 5000);
  };

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const [res, pagesRes] = await Promise.all([
        axiosInstance.get('/app/members'),
        axiosInstance.get('/app/members/pages'),
      ]);
      if (res.data?.statusCode === 200 && Array.isArray(res.data.data)) setMembers(res.data.data);
      const catalogue = Array.isArray(pagesRes.data?.data) ? pagesRes.data.data : [];
      setPages(catalogue);
      setInviteAllowed(new Set(catalogue.map((page) => page.key)));
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load members');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleInvite = async (e) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return setFieldError('Email is required');
    if (!EMAIL_REGEX.test(trimmed)) return setFieldError('Enter a valid email address');
    if (name.trim() && name.trim().length < 2) return setFieldError('Name must be at least 2 characters');

    setInviting(true);
    setError('');
    try {
      const res = await axiosInstance.post('/app/members/invite', {
        email: trimmed,
        name: name.trim(),
        deniedPages: deniedFrom(pages, inviteAllowed),
      });
      if (res.data?.statusCode === 201 && res.data.data) {
        setMembers((prev) => [res.data.data, ...prev]);
        setEmail('');
        setName('');
        setInviteAllowed(new Set(pages.map((page) => page.key)));
        setCustomiseAccess(false);
        flash(setSuccess, `Invitation sent to ${trimmed}`);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Could not send the invitation. Please try again.');
    } finally {
      setInviting(false);
    }
  };

  const handleResend = async (member) => {
    setBusyId(member._id);
    setError('');
    try {
      const res = await axiosInstance.post(`/app/members/${member._id}/resend`);
      if (res.data?.data) setMembers((prev) => prev.map((m) => (m._id === member._id ? res.data.data : m)));
      flash(setSuccess, `Invitation resent to ${member.email}`);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not resend the invitation');
    } finally {
      setBusyId(null);
    }
  };

  // Called by RenameDialog; throwing keeps the dialog open with the message.
  const saveName = async (name) => {
    const member = renameTarget;
    try {
      const res = await axiosInstance.patch(`/app/members/${member._id}`, { name });
      if (res.data?.data) setMembers((prev) => prev.map((m) => (m._id === member._id ? res.data.data : m)));
      setRenameTarget(null);
    } catch (err) {
      throw new Error(err.response?.data?.message || 'Could not update the name');
    }
  };

  const handleRemove = async (member) => {
    setBusyId(member._id);
    setError('');
    try {
      await axiosInstance.delete(`/app/members/${member._id}`);
      setMembers((prev) => prev.filter((m) => m._id !== member._id));
      setConfirmRemove(null);
      flash(setSuccess, member.status === 'pending' ? 'Invitation revoked' : `${member.name || member.email} no longer has access`);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not remove this member');
    } finally {
      setBusyId(null);
    }
  };

  const inputClass = (hasError) => `bbs-input has-icon${hasError ? ' is-error' : ''}`;

  return (
    <div className="bbs-card">
      {/* Header */}
      <SetHead
        title="Add member"
        subtitle="Add members to manage your business account easily — share the work without sharing your password."
      />

      <div className="bbs-body space-y-5">
        {/* How it works */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            { Icon: Mail, title: 'Invite by email', text: 'Enter their email address. We send them an invitation.' },
            { Icon: ShieldCheck, title: 'One click to join', text: 'Opening the link signs them straight in — no form, no password.' },
            { Icon: Users, title: 'You choose the pages', text: 'Give access to every page or only some. Change it or remove them any time.' },
          ].map(({ Icon, title, text }) => (
            <div key={title} className="bbs-box bbs-box-hover">
              <div className="flex items-center gap-2 mb-1">
                <Icon className="w-4 h-4 text-[#F2686C]" />
                <p className="m-0 text-[0.875rem] font-semibold text-[#F8FAFC]">{title}</p>
              </div>
              <p className="m-0 text-[0.8125rem] text-[#9AA4B2]">{text}</p>
            </div>
          ))}
        </div>

        {/* Invite form */}
        <form onSubmit={handleInvite} className="bbs-box" style={{ padding: 14.4 }}>
          <h3 className="bbs-h3">Invite a member</h3>
          <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3 items-start">
            <div>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-[#6F7887] w-4 h-4" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setFieldError('');
                  }}
                  className={inputClass(!!fieldError)}
                  placeholder="name@company.com"
                  autoComplete="off"
                />
              </div>
            </div>
            <div>
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 text-[#6F7887] w-4 h-4" />
                <input
                  type="text"
                  value={name}
                  maxLength={50}
                  onChange={(e) => {
                    setName(e.target.value);
                    setFieldError('');
                  }}
                  className={inputClass(false)}
                  placeholder="Name (optional)"
                  autoComplete="off"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={inviting}
              className="bbs-btn bbs-btn-primary"
              style={{ height: 42 }}
            >
              {inviting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              Invite member
            </button>
          </div>
          {fieldError && <p className="text-[#F2686C] text-[0.75rem] mt-2 mb-0">{fieldError}</p>}

          {/* Page access for the invitee */}
          {pages.length > 0 && (
            <div className="mt-3 rounded-lg border border-[#2E3542] bg-[#151922] px-3 py-2.5">
              {isMemberSession ? (
                <p className="m-0 text-[0.8125rem] text-[#9AA4B2] flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#F2686C] shrink-0" />
                  They will get the same page access as you. Only the account owner can change it.
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <p className="m-0 text-[0.8125rem] text-[#D5DAE1] flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#F2686C] shrink-0" />
                      Page access: <span className="font-semibold text-[#F8FAFC]">{accessLabel(pages, deniedFrom(pages, inviteAllowed))}</span>
                    </p>
                    <button
                      type="button"
                      onClick={() => setCustomiseAccess((open) => !open)}
                      className="bbs-btn-link"
                    >
                      {customiseAccess ? 'Done' : 'Customise'}
                    </button>
                  </div>
                  {customiseAccess && (
                    <div className="mt-3">
                      <PageAccessPicker pages={pages} allowed={inviteAllowed} onChange={setInviteAllowed} />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <p className="text-[0.75rem] text-[#9AA4B2] mt-3 mb-0">
            The address must not already have its own SellerQI account. The invitation expires in 7 days. Next time,
            members choose &quot;Log in as a member&quot; on the sign-in page to get a sign-in link.
          </p>
        </form>

        {success && (
          <div className="bbs-alert is-ok">
            <CheckCircle className="w-4 h-4 shrink-0 mt-0.5" />
            {success}
          </div>
        )}
        {error && (
          <div className="bbs-alert is-err">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            {error}
          </div>
        )}

        {/* Members */}
        <div>
          <h3 className="bbs-h3">
            Members {members.length > 0 && <span className="text-[#6F7887] font-normal">({members.length})</span>}
          </h3>

          {loading ? (
            <div className="bbs-loading">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading members…
            </div>
          ) : members.length === 0 ? (
            <div className="bbs-empty">
              <Users className="w-6 h-6 text-[#6F7887] mx-auto" />
              <p className="bbs-empty-title">No members yet</p>
              <p className="bbs-empty-text">Invite someone above to help manage this account.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="bb-table bb-table-roomy w-full" style={{ minWidth: 648 }}>
                <thead>
                  <tr>
                    <th className="text-left">Member</th>
                    <th className="text-left">Status</th>
                    {pages.length > 0 && <th className="text-left">Page access</th>}
                    <th className="text-left">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const busy = busyId === member._id;
                    const pending = member.status === 'pending';
                    return (
                      <tr key={member._id}>
                        <td>
                          <div className="flex items-center gap-3">
                            <div className="bbs-icon-chip" style={{ width: 34, height: 34 }}>
                              <span className="text-[0.75rem] font-bold">
                                {(member.name || member.email).slice(0, 2).toUpperCase()}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <p className="m-0 text-[0.875rem] font-semibold text-[#F8FAFC] break-all">
                                {member.name || member.email}
                                {member.isYou && (
                                  <span className="bbs-pill is-info ml-2 align-middle" style={{ padding: '1px 7.2px', fontSize: '0.6875rem' }}>
                                    You
                                  </span>
                                )}
                              </p>
                              {member.name && <p className="m-0 text-[0.75rem] text-[#9AA4B2] break-all">{member.email}</p>}
                            </div>
                          </div>
                        </td>
                        <td>
                          {pending ? (
                            <span className={`bbs-pill ${member.isExpired ? 'is-error' : 'is-amber'}`}>
                              <Clock className="w-3 h-3" />
                              {member.isExpired ? 'Invitation expired' : `Invited · expires ${formatDate(member.inviteExpiresAt)}`}
                            </span>
                          ) : (
                            <span className="bbs-pill is-success">
                              <CheckCircle className="w-3 h-3" />
                              Active · last sign-in {formatDate(member.lastLoginAt)}
                            </span>
                          )}
                        </td>
                        {pages.length > 0 && (
                          <td>
                            <span className="bbs-pill">
                              <ShieldCheck className="w-3 h-3" />
                              {accessLabel(pages, member.deniedPages || [])}
                            </span>
                          </td>
                        )}
                        <td>
                          <div className="flex flex-wrap items-center gap-3">
                            {!isMemberSession && pages.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setAccessTarget(member)}
                                disabled={busy}
                                className="bbs-btn-link"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                Page access
                              </button>
                            )}
                            {pending && (
                              <button
                                type="button"
                                onClick={() => handleResend(member)}
                                disabled={busy}
                                className="bbs-btn-link"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                Resend
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setRenameTarget(member)}
                              disabled={busy}
                              className="bbs-btn-link is-grey"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Name
                            </button>
                            {/* A member can rename themselves but not remove themselves (the server refuses too). */}
                            {!member.isYou && (
                              <button
                                type="button"
                                onClick={() => setConfirmRemove(member)}
                                disabled={busy}
                                className="bbs-btn-link is-red"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {pending ? 'Revoke' : 'Remove'}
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
          )}
        </div>
      </div>

      {accessTarget && (
        <MemberPageAccessModal
          member={accessTarget}
          pages={pages}
          onClose={() => setAccessTarget(null)}
          onSaved={(updated) => {
            if (updated) setMembers((prev) => prev.map((m) => (m._id === updated._id ? updated : m)));
            setAccessTarget(null);
            flash(setSuccess, 'Page access updated');
          }}
        />
      )}

      <RenameDialog
        open={!!renameTarget}
        title="Edit name"
        description={renameTarget?.email}
        initialValue={renameTarget?.name || ''}
        placeholder="e.g. Priya"
        tone="seller"
        onCancel={() => setRenameTarget(null)}
        onSave={saveName}
      />

      {/* Remove confirmation */}
      {confirmRemove && (
        <div
          className="bbs-overlay"
          onClick={() => !busyId && setConfirmRemove(null)}
        >
          <div
            className="bbs-modal max-w-md p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[1.125rem] font-bold text-[#F8FAFC] mb-2 mt-0">
              {confirmRemove.status === 'pending' ? 'Revoke invitation' : 'Remove member'}
            </h3>
            <p className="text-[0.875rem] text-[#9AA4B2] mb-4">
              {confirmRemove.status === 'pending'
                ? `The invitation link sent to ${confirmRemove.email} will stop working.`
                : `${confirmRemove.name || confirmRemove.email} will be signed out and can no longer open this account. You can invite them again later.`}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setConfirmRemove(null)}
                disabled={!!busyId}
                className="bbs-btn bbs-btn-gray flex-1"
              >
                Cancel
              </button>
              <button
                onClick={() => handleRemove(confirmRemove)}
                disabled={!!busyId}
                className="bbs-btn bbs-btn-primary flex-1"
              >
                {busyId ? 'Removing…' : confirmRemove.status === 'pending' ? 'Revoke' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Teams;