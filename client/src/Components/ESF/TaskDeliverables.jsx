import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, FileArchive, FileImage, FileVideo, FileSpreadsheet, Link2, X as XIcon, Eye, EyeOff, RotateCcw, Loader2, Package } from 'lucide-react';
import axiosInstance from '../../config/axios.config.js';
import downloadFile from '../../utils/downloadFile.js';
import { Badge } from '../../Pages/Admin/bbConsole.jsx';

/**
 * The work the Estore Factory team delivered on a task — files and links from Zoho — on the
 * client's Status page. The server sends only the deliverables (judged by AI, corrected by
 * staff); ESF staff logged in as the client also get the hidden ones, greyed, with the AI's
 * reason and Show / Hide controls. Files come through our own endpoint (Zoho needs our
 * token); links are the team's share links and open directly.
 */

const BASE = '/api/pagewise/esf/project-status';
const fileUrl = (key, preview = false) => `${BASE}/files/${encodeURIComponent(key)}${preview ? '?preview=1' : ''}`;
export const zipUrl = (taskId) => `${BASE}/tasks/${encodeURIComponent(taskId)}/files.zip`;

/** Same label the server's day-by-day summary uses ("3 Feb", "1 Sept"), so files sit under their day. */
const DAY_LABEL = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const dayLabelOf = (value) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : DAY_LABEL.format(d);
};

const isImage = (d) => d.kind === 'file' && /^image\/(png|jpe?g|gif|webp)$/i.test(d.mimeType || '');

const iconFor = (d) => {
  if (d.kind === 'link') return Link2;
  const t = String(d.mimeType || '');
  if (t.startsWith('image/')) return FileImage;
  if (t.startsWith('video/')) return FileVideo;
  if (/zip|compressed|archive/.test(t)) return FileArchive;
  if (/sheet|excel|csv/.test(t)) return FileSpreadsheet;
  return FileText;
};

const sizeLabel = (bytes) => {
  const b = Number(bytes) || 0;
  if (!b) return null;
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

const errorText = (err) => (err?.response?.status === 503
  ? "Files can't be downloaded yet — your team is finishing the setup."
  : 'Could not download this file. Please try again.');

/** An image thumbnail fetched through our server (cookies), shown from a blob URL. */
const Thumb = ({ item, onOpen, canManage, onVisibility, busy }) => {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url = null;
    let cancelled = false;
    axiosInstance.get(fileUrl(item.key, true), { responseType: 'blob' })
      .then((res) => { if (!cancelled) { url = URL.createObjectURL(res.data); setSrc(url); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [item.key]);

  return (
    <div className="relative h-[64.8px] w-[64.8px] flex-none">
      <button
        type="button"
        onClick={() => onOpen(item)}
        title={item.name}
        className="h-full w-full overflow-hidden rounded-[7.2px] border border-[#2E3542] bg-[#1B202A] transition-colors hover:border-[#E5484D]"
      >
        {src ? <img src={src} alt={item.name} className="h-full w-full object-cover" />
          : failed ? <FileImage className="m-auto h-6 w-6 text-[#6F7887]" />
            : <Loader2 className="m-auto h-4 w-4 animate-spin text-[#6F7887]" />}
      </button>
      {/* Staff only: take back an image the AI showed. */}
      {canManage && (
        <button
          type="button"
          onClick={() => onVisibility(item, 'hide')}
          disabled={busy}
          title="Hide from client"
          aria-label={`Hide ${item.name} from client`}
          className="absolute right-1 top-1 rounded-[5.4px] bg-black/70 p-1 text-[#D5DAE1] hover:bg-black/90 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <EyeOff className="h-3 w-3" />}
        </button>
      )}
    </div>
  );
};

/** Full-size image preview. */
const Lightbox = ({ item, onClose, onDownload }) => {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let url = null;
    axiosInstance.get(fileUrl(item.key), { responseType: 'blob' })
      .then((res) => { url = URL.createObjectURL(res.data); setSrc(url); })
      .catch((err) => setError(errorText(err)));
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [item.key]);
  return createPortal(
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/80 p-6" role="dialog" aria-modal="true" aria-label={item.name} onClick={onClose}>
      <div className="relative max-h-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center gap-3 text-sm text-[#D5DAE1]">
          <span className="truncate">{item.name}</span>
          <button type="button" onClick={() => onDownload(item)} className="bb-btn-gray ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 text-[0.8125rem]">
            <Download className="h-3.5 w-3.5" /> Download
          </button>
          <button type="button" onClick={onClose} aria-label="Close" className="bb-icon-btn"><XIcon className="h-4 w-4" /></button>
        </div>
        {src ? <img src={src} alt={item.name} className="max-h-[80vh] rounded-[10px] object-contain" />
          : error ? <div className="rounded-[10px] border border-[#2E3542] bg-[#151922] p-8 text-sm text-[#D5DAE1]">{error}</div>
            : <Loader2 className="m-8 h-6 w-6 animate-spin text-[#9AA4B2]" />}
      </div>
    </div>,
    document.body
  );
};

/** One file or link. Staff see hidden items greyed with the AI's reason and the controls. */
const Chip = ({ item, canManage, onDownload, onVisibility, busy }) => {
  const Icon = iconFor(item);
  const hidden = canManage && item.shown === false;
  const meta = [sizeLabel(item.size)].filter(Boolean).join(' · ');
  const body = (
    <>
      <Icon className="h-4 w-4 flex-none" />
      <span className="min-w-0 truncate">{item.name}</span>
      {meta && <span className="flex-none text-[0.75rem] text-[#6F7887]">{meta}</span>}
    </>
  );
  return (
    <div className={`flex max-w-full items-center gap-2 rounded-[7.2px] border px-3 py-1.5 text-[0.8125rem] ${hidden ? 'border-dashed border-[#3A4352] text-[#6F7887]' : 'border-[#2E3542] bg-[#1B202A] text-[#D5DAE1]'}`}>
      {item.kind === 'link'
        ? <a href={item.url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-center gap-2 hover:text-[#F2686C]">{body}</a>
        : <button type="button" onClick={() => onDownload(item)} className="flex min-w-0 items-center gap-2 text-left hover:text-[#F2686C]">{body}<Download className="h-3.5 w-3.5 flex-none opacity-60" /></button>}
      {canManage && (
        <span className="ml-1 flex flex-none items-center gap-1 border-l border-[#2E3542] pl-2">
          {hidden && item.aiReason && <span className="max-w-[162px] truncate text-[0.75rem] italic text-[#6F7887]" title={item.aiReason}>{item.aiReason}</span>}
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (
            <>
              <button type="button" title={hidden ? 'Show to client' : 'Hide from client'} aria-label={hidden ? `Show ${item.name} to client` : `Hide ${item.name} from client`}
                onClick={() => onVisibility(item, hidden ? 'show' : 'hide')} className="rounded p-0.5 hover:bg-white/10">
                {hidden ? <Eye className="h-3.5 w-3.5 text-[#F2686C]" /> : <EyeOff className="h-3.5 w-3.5 text-[#9AA4B2]" />}
              </button>
              {item.override && (
                <button type="button" title="Let the AI decide" aria-label={`Let the AI decide for ${item.name}`} onClick={() => onVisibility(item, 'auto')} className="rounded p-0.5 hover:bg-white/10">
                  <RotateCcw className="h-3.5 w-3.5 text-[#9AA4B2]" />
                </button>
              )}
            </>
          )}
        </span>
      )}
    </div>
  );
};

/** Shared actions (download, preview, staff visibility) for a task's deliverables. */
export const useDeliverableActions = ({ onChanged }) => {
  const [lightbox, setLightbox] = useState(null);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState(null);

  const download = async (item) => {
    setError('');
    try { await downloadFile(fileUrl(item.key), item.name); } catch (err) { setError(errorText(err)); }
  };
  const open = (item) => (isImage(item) ? setLightbox(item) : download(item));
  const setVisibility = async (item, visibility) => {
    setBusyKey(item.key);
    setError('');
    try {
      await axiosInstance.post(`${fileUrl(item.key)}/visibility`, { visibility });
      onChanged?.(item.key, visibility);
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not save that change.');
    } finally {
      setBusyKey(null);
    }
  };
  const overlay = lightbox ? <Lightbox item={lightbox} onClose={() => setLightbox(null)} onDownload={download} /> : null;
  return { download, open, setVisibility, busyKey, error, setError, overlay };
};

/** A list of deliverables: image thumbnails first, then file and link chips. */
export const DeliverableList = ({ items, canManage, actions, compact = false }) => {
  if (!items.length) return null;
  const images = items.filter((i) => isImage(i) && (!canManage || i.shown !== false));
  const others = items.filter((i) => !images.includes(i));
  return (
    <div className={`flex flex-col ${compact ? 'gap-2 mt-2' : 'gap-2.5'}`}>
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((i) => (
            <Thumb key={i.key} item={i} onOpen={actions.open} canManage={canManage} onVisibility={actions.setVisibility} busy={actions.busyKey === i.key} />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {others.map((i) => (
            <Chip key={i.key} item={i} canManage={canManage} onDownload={actions.open} onVisibility={actions.setVisibility} busy={actions.busyKey === i.key} />
          ))}
        </div>
      )}
    </div>
  );
};

/** Header line for a task's deliverables: count and "Download all". */
export const DeliverablesBar = ({ task, items, actions }) => {
  const [zipping, setZipping] = useState(false);
  const files = items.filter((i) => i.kind === 'file' && i.shown !== false);
  if (!items.length) return null;
  const downloadAll = async () => {
    setZipping(true);
    actions.setError('');
    try { await downloadFile(zipUrl(task.id), `${task.name || 'deliverables'}.zip`); } catch (err) { actions.setError(errorText(err)); } finally { setZipping(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="inline-flex items-center gap-1.5 text-[0.875rem] font-semibold text-[#F8FAFC]">
        <Package className="h-4 w-4 text-[#9AA4B2]" /> Delivered
      </span>
      {files.length > 1 && (
        <button type="button" onClick={downloadAll} disabled={zipping} className="bb-btn-gray inline-flex items-center gap-1.5 px-3 py-1.5 text-[0.8125rem]">
          {zipping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          Download all ({files.length})
        </button>
      )}
      {actions.error && <span className="text-[0.8125rem] text-[#F5A524]">{actions.error}</span>}
    </div>
  );
};

/** Small "📎 3" count for a collapsed task row. */
export const DeliverableCount = ({ items }) => {
  const shown = items.filter((i) => i.shown !== false).length;
  if (!shown) return null;
  return (
    <Badge tone="info" className="flex-none !gap-1 !px-1.5 !py-0.5" title={`${shown} delivered file${shown === 1 ? '' : 's'}`}>
      <Package className="h-3 w-3" /> {shown}
    </Badge>
  );
};
