import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Loader2, CheckCircle, AlertCircle, AlertTriangle, Link2, Unlink, RefreshCw, FolderOpen,
} from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import { Badge } from '../../Pages/Admin/bbConsole.jsx';
import { useEsfUser } from '../../contexts/EsfUserContext.js';

const when = (v) => (v ? new Date(v).toLocaleString() : '-');

/**
 * Google Drive connection card for the ESF portal.
 *
 * The clients' weekly, bi-weekly, monthly and quarterly report PDFs — the same ones they
 * are emailed — are also saved to this Drive under "SellerQI Reports / <brand> / <cadence>".
 * One connection for the whole portal; connect/disconnect are owner/admin only (the server
 * enforces that too).
 */
export default function EsfDriveIntegration() {
  const esfUser = useEsfUser();
  const [searchParams, setSearchParams] = useSearchParams();

  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);

  const canManage = esfUser?.isOwner || ['owner', 'admin'].includes(esfUser?.esfRole);

  const loadStatus = useCallback(async () => {
    try {
      const res = await axiosInstance.get('/api/gdrive/status');
      setStatus(res.data?.data || { connected: false });
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not read the Google Drive connection status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadStatus(); }, [loadStatus]);

  // The OAuth callback lands here with ?gdrive=connected|error. Read once, then strip it.
  useEffect(() => {
    const outcome = searchParams.get('gdrive');
    if (!outcome) return;
    const account = searchParams.get('account');
    setNotice(outcome === 'connected'
      ? { kind: 'success', text: account ? `Connected to ${account}.` : 'Google Drive connected.' }
      : { kind: 'error', text: searchParams.get('reason') || 'Could not connect Google Drive.' });
    const next = new URLSearchParams(searchParams);
    ['gdrive', 'reason', 'account'].forEach((k) => next.delete(k));
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const handleConnect = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await axiosInstance.get('/api/gdrive/auth/url');
      const url = res.data?.data?.authorizationUrl;
      if (!url) throw new Error('No authorization URL was returned');
      window.location.href = url;
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not start the Google Drive connect flow');
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setError('');
    try {
      await axiosInstance.delete('/api/gdrive/disconnect');
      setConfirmingDisconnect(false);
      setNotice({ kind: 'success', text: 'Google Drive disconnected. The reports already saved stay in Drive.' });
      await loadStatus();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not disconnect Google Drive');
    } finally {
      setBusy(false);
    }
  };

  const connected = Boolean(status?.connected);

  return (
    <div className="bb-con bb-con-card mt-4 p-5">
      <div className="flex items-start justify-between gap-4 flex-wrap pb-4 border-b border-dashed border-[#3A4352]">
        <div>
          <h2 className="bb-con-title">Google Drive</h2>
          <p className="bb-con-sub max-w-xl">
            Every report PDF emailed to an ESF client is also saved here, in
            “{status?.rootFolderName || 'SellerQI Reports'} / brand / Weekly, Bi-weekly, Monthly or Quarterly”.
            Only ESF can see these folders; nothing is shared with clients.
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
            notice.kind === 'success' ? 'bg-[#12B76A]/10 text-[#12B76A] border border-[#12B76A]/40' : 'bg-[#E5484D]/10 text-[#F2686C] border border-[#E5484D]/40'
          }`}
        >
          {notice.kind === 'success' ? <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />}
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
          {!status?.configured && (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>The server has no Google Drive credentials yet (GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GDRIVE_REDIRECT_URI).</span>
            </div>
          )}

          {connected && (
            <dl className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Google account</dt>
                <dd className="text-[0.875rem] text-gray-50 break-all">{status.emailAddress || '-'}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Saving reports</dt>
                <dd className="text-[0.875rem] text-gray-50">{status.enabled ? 'On' : 'Off (GDRIVE_REPORTS_ENABLED=false on the server)'}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Last report saved</dt>
                <dd className="text-[0.875rem] text-gray-50">{when(status.lastSavedAt)}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Client folders</dt>
                <dd className="text-[0.875rem] text-gray-50">{status.clientFolders ?? 0}</dd>
              </div>
              <div>
                <dt className="text-[0.8125rem] font-semibold text-gray-400">Connected</dt>
                <dd className="text-[0.875rem] text-gray-50">{when(status.connectedAt)}</dd>
              </div>
              {status.rootFolderUrl && (
                <div>
                  <dt className="text-[0.8125rem] font-semibold text-gray-400">Folder</dt>
                  <dd>
                    <a href={status.rootFolderUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-blue-400 hover:text-blue-300">
                      <FolderOpen className="w-4 h-4" /> Open in Google Drive
                    </a>
                  </dd>
                </div>
              )}
            </dl>
          )}

          {connected && status.lastErrorCurrent && status.lastError && (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                Last save failed ({when(status.lastErrorAt)}): {status.lastError}
                <br />
                The client still got their email. Reconnecting fixes an expired connection.
              </span>
            </div>
          )}

          <div className="mt-5 flex items-center gap-3 flex-wrap">
            {canManage ? (
              <>
                <button
                  type="button"
                  onClick={handleConnect}
                  disabled={busy || !status?.configured}
                  className="bb-btn-primary"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" />
                    : connected ? <RefreshCw className="w-4 h-4" />
                    : <Link2 className="w-4 h-4" />}
                  {connected ? 'Reconnect' : 'Connect Google Drive'}
                </button>

                {connected && (
                  confirmingDisconnect ? (
                    <span className="inline-flex items-center gap-2 text-sm">
                      <span className="text-gray-300">Stop saving reports to Drive?</span>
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
              <p className="text-[0.875rem] text-gray-500">Only the portal owner and admins can change this connection.</p>
            )}
          </div>

          {canManage && !connected && (
            <p className="mt-3 text-[0.8125rem] text-gray-500">
              Sign in with the ESF Google account that should hold the reports. SellerQI can only
              see the folders and files it creates there, nothing else in that Drive.
            </p>
          )}
        </>
      )}
    </div>
  );
}
