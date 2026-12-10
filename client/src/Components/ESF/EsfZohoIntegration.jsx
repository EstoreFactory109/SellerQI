import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Loader2, CheckCircle, AlertCircle, AlertTriangle, Link2, Unlink, RefreshCw,
} from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { Badge } from '../../Pages/Admin/bbConsole.jsx';
import { useEsfUser } from '../../contexts/EsfUserContext.js';

/**
 * Zoho Projects connection card for the ESF portal.
 *
 * One org-wide connection shared by the whole portal, so this shows a single state
 * rather than anything per-user. Connect/disconnect are owner/admin only — the server
 * enforces that too; hiding the buttons is presentation, not the security boundary.
 */
export default function EsfZohoIntegration() {
  const esfUser = useEsfUser();
  const [searchParams, setSearchParams] = useSearchParams();

  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);   // { kind, text } from the OAuth round-trip
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  // Only the owner and admins may change a credential the whole portal shares.
  const canManage = esfUser?.isOwner || ['owner', 'admin'].includes(esfUser?.esfRole);

  const loadStatus = useCallback(async () => {
    try {
      const res = await axiosInstance.get('/api/zoho/status');
      setStatus(res.data?.data || { connected: false });
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not read the Zoho connection status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadStatus(); }, [loadStatus]);

  // The OAuth callback redirects back here with ?zoho=connected|partial|error. Read it
  // once, then strip it from the URL so a refresh does not replay a stale banner.
  useEffect(() => {
    const outcome = searchParams.get('zoho');
    if (!outcome) return;

    const reason = searchParams.get('reason');
    const portal = searchParams.get('portal');
    setNotice(
      outcome === 'connected'
        ? { kind: 'success', text: portal ? `Connected to the “${portal}” portal.` : 'Zoho Projects connected.' }
        : outcome === 'partial'
          ? { kind: 'warn', text: reason || 'Connected, but setup is incomplete.' }
          : { kind: 'error', text: reason || 'Could not connect to Zoho Projects.' }
    );

    const next = new URLSearchParams(searchParams);
    ['zoho', 'reason', 'portal'].forEach((k) => next.delete(k));
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const handleConnect = async () => {
    setBusy(true);
    setError('');
    try {
      // The server mints a single-use CSRF state alongside the URL, so the consent link
      // has to come from it rather than being assembled here.
      const res = await axiosInstance.get('/api/zoho/auth/url');
      const url = res.data?.data?.authorizationUrl;
      if (!url) throw new Error('No authorization URL was returned');
      window.location.href = url;   // full navigation: Zoho will redirect back
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not start the Zoho connect flow');
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setError('');
    try {
      await axiosInstance.delete('/api/zoho/disconnect');
      setConfirmingDisconnect(false);
      setNotice({ kind: 'success', text: 'Zoho Projects disconnected.' });
      await loadStatus();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not disconnect Zoho Projects');
    } finally {
      setBusy(false);
    }
  };

  const connected = Boolean(status?.connected);

  return (
    <div className="bb-con bb-con-card mt-4 p-5">
      <div className="flex items-start justify-between gap-4 flex-wrap pb-4 border-b border-dashed border-[#3A4352]">
        <div>
          <h2 className="bb-con-title">Zoho Projects</h2>
          <p className="bb-con-sub max-w-xl">
            One shared connection for the whole portal. Once connected, the portal can list and
            create projects and read task updates from your Zoho Projects account.
          </p>
        </div>

        {!loading && (
          <Badge tone={connected ? 'success' : 'muted'}>
            {connected ? <CheckCircle className="w-3.5 h-3.5" /> : <Unlink className="w-3.5 h-3.5" />}
            {connected ? 'Connected' : 'Not connected'}
          </Badge>
        )}
      </div>

      {notice && (
        <div
          className={`mt-4 flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${
            notice.kind === 'success' ? 'bg-[#12B76A]/10 text-[#12B76A] border border-[#12B76A]/40'
              : notice.kind === 'warn' ? 'bg-[#F5A524]/10 text-[#F5A524] border border-[#F5A524]/40'
              : 'bg-[#E5484D]/10 text-[#F2686C] border border-[#E5484D]/40'
          }`}
        >
          {notice.kind === 'success' ? <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
            : notice.kind === 'warn' ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="mt-5 flex items-center gap-2 text-sm text-gray-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Checking connection…
        </div>
      ) : (
        <>
          {connected && (
            <dl className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Portal</dt>
                <dd className="text-[0.875rem] text-gray-50">{status.portalName || status.portalId || '-'}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Data center</dt>
                <dd className="text-[0.875rem] text-gray-50 break-all">
                  {status.apiDomain ? status.apiDomain.replace(/^https?:\/\//, '') : '-'}
                </dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Connected</dt>
                <dd className="text-[0.875rem] text-gray-50">
                  {status.connectedAt ? new Date(status.connectedAt).toLocaleString() : '-'}
                </dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Token last refreshed</dt>
                <dd className="text-[0.875rem] text-gray-50">
                  {status.lastRefreshAt ? new Date(status.lastRefreshAt).toLocaleString() : '-'}
                </dd>
              </div>
            </dl>
          )}

          {/* A connection can be present but broken (revoked grant, wrong data center).
              lastError is the only thing that explains it without reading server logs. */}
          {connected && status.lastError && (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                Last Zoho call failed: {status.lastError}
                <br />
                Reconnecting usually fixes this.
              </span>
            </div>
          )}

          {connected && !status.portalId && (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>No Zoho portal was resolved, so project calls will fail. Reconnect to fix it.</span>
            </div>
          )}

          <div className="mt-5 flex items-center gap-3 flex-wrap">
            {canManage ? (
              <>
                <button
                  type="button"
                  onClick={handleConnect}
                  disabled={busy}
                  className="bb-btn-primary"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" />
                    : connected ? <RefreshCw className="w-4 h-4" />
                    : <Link2 className="w-4 h-4" />}
                  {connected ? 'Reconnect' : 'Connect Zoho account'}
                </button>

                {connected && (
                  confirmingDisconnect ? (
                    <span className="inline-flex items-center gap-2 text-sm">
                      <span className="text-gray-300">Disconnect for everyone?</span>
                      <button
                        type="button"
                        onClick={handleDisconnect}
                        disabled={busy}
                        className="bb-btn-primary !px-3 !py-1.5 !text-[0.8125rem]"
                      >
                        Yes, disconnect
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingDisconnect(false)}
                        className="bb-btn-gray px-3 py-1.5 text-[0.8125rem]"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingDisconnect(true)}
                      disabled={busy}
                      className="bb-btn-gray inline-flex items-center gap-2 px-4 py-2 text-sm"
                    >
                      <Unlink className="w-4 h-4" /> Disconnect
                    </button>
                  )
                )}
              </>
            ) : (
              <p className="text-[0.875rem] text-gray-500">
                Only the portal owner and admins can change this connection.
              </p>
            )}
          </div>

          {canManage && connected && (
            <p className="mt-3 text-[0.8125rem] text-gray-500">
              Reconnect only when necessary — Zoho allows 20 refresh tokens per account and
              silently invalidates the oldest. Disconnecting here does not revoke access on
              Zoho’s side; do that in Zoho Accounts → Connected Apps.
            </p>
          )}
        </>
      )}
    </div>
  );
}
