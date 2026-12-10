import { useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Download, Loader2, CheckCircle2, AlertCircle, X } from 'lucide-react';
import useExportPolling from '../../hooks/useExportPolling.js';
import { dismissExport, isActiveExport } from '../../redux/slices/exportsSlice.js';
import downloadFile from '../../utils/downloadFile.js';

const KIND_LABEL = { 'your-products': 'Your Products report', tasks: 'Tasks report' };

const formatTime = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

const Row = ({ item, onDismiss }) => {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const label = KIND_LABEL[item.kind] || 'Report';

  const download = async () => {
    setDownloading(true);
    setDownloadError('');
    try {
      await downloadFile(`/api/exports/${item.id}/download`, item.fileName || 'report');
    } catch (error) {
      setDownloadError(error?.response?.status === 410 ? 'This report has expired. Please prepare it again.' : 'The download did not work. Please try again.');
    } finally {
      setDownloading(false);
    }
  };

  let icon = <Loader2 className="w-4 h-4 animate-spin text-[#7EA8F8]" />;
  let body = null;
  if (isActiveExport(item)) {
    const rows = item.progress?.rowsDone || 0;
    body = (
      <>
        <p className="text-sm font-medium text-[#F5F7FA]">Preparing your {label.toLowerCase()}</p>
        <p className="text-xs text-[#9AA4B2]">
          {item.status === 'queued' ? 'Waiting to start' : (item.progress?.stage || 'Working')}
          {rows > 0 ? ` · ${rows.toLocaleString()} rows` : ''}
        </p>
        <p className="text-xs text-[#9AA4B2] mt-1">You can leave this page or close the browser.</p>
      </>
    );
  } else if (item.status === 'ready') {
    icon = <CheckCircle2 className="w-4 h-4 text-[#22C55E]" />;
    body = (
      <>
        <p className="text-sm font-medium text-[#F5F7FA]">Your {label.toLowerCase()} is ready</p>
        <p className="text-xs text-[#9AA4B2]">Available until {formatTime(item.expiresAt)}</p>
        <button
          type="button"
          onClick={download}
          disabled={downloading}
          className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#3B82F6] hover:bg-[#2F6FD6] text-white text-xs font-medium disabled:opacity-60"
        >
          {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          {downloading ? 'Downloading…' : 'Download'}
        </button>
        {downloadError && <p className="text-xs text-[#F87171] mt-1">{downloadError}</p>}
      </>
    );
  } else if (item.status === 'failed') {
    icon = <AlertCircle className="w-4 h-4 text-[#F87171]" />;
    body = (
      <>
        <p className="text-sm font-medium text-[#F5F7FA]">Your {label.toLowerCase()} could not be prepared</p>
        <p className="text-xs text-[#9AA4B2]">{item.error || 'Please try again in a few minutes.'}</p>
      </>
    );
  } else {
    icon = <AlertCircle className="w-4 h-4 text-[#F5A623]" />;
    body = (
      <>
        <p className="text-sm font-medium text-[#F5F7FA]">Your {label.toLowerCase()} has expired</p>
        <p className="text-xs text-[#9AA4B2]">Reports are kept for 1 hour. Use Export to prepare it again.</p>
      </>
    );
  }

  return (
    <div className="flex gap-3 p-3 rounded-lg bg-[#151A23] border border-[#252C3A] shadow-lg" data-testid={`export-${item.status}`}>
      <div className="pt-0.5">{icon}</div>
      <div className="flex-1 min-w-0">{body}</div>
      {!isActiveExport(item) && (
        <button type="button" aria-label="Dismiss" onClick={() => onDismiss(item.id)} className="text-[#9AA4B2] hover:text-white self-start">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};

/**
 * Lives in the main layout, so it stays visible while the seller moves between pages. Everything it
 * shows comes from the server's list of the seller's exports, so it also survives a reload or a
 * closed browser: a report that finished meanwhile is here, ready to download, until it expires.
 */
const ExportTray = () => {
  useExportPolling();
  const dispatch = useDispatch();
  const enabled = useSelector((state) => state.exports?.enabled === true);
  const items = useSelector((state) => state.exports?.items || []);
  const dismissed = useSelector((state) => state.exports?.dismissed || []);

  const visible = items.filter((item) => !dismissed.includes(item.id));
  if (!enabled || visible.length === 0) return null;

  return (
    <div className="fixed bottom-4 left-4 z-[60] w-[320px] max-w-[calc(100vw-2rem)] flex flex-col gap-2" data-testid="export-tray">
      {visible.slice(0, 3).map((item) => (
        <Row key={item.id} item={item} onDismiss={(id) => dispatch(dismissExport(id))} />
      ))}
    </div>
  );
};

export default ExportTray;
