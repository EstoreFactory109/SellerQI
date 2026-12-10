import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ShieldCheck, Loader2, X as XIcon, AlertCircle } from 'lucide-react';
import axiosInstance from '../../../config/axios.config.js';
import '../settings.css';

/**
 * Page access for members of a seller account — the seller-app twin of the ESF
 * portal's EsfPagePermissionsModal.
 *
 * The UI is an ALLOW list (ticked = can open), while the API stores a blocklist
 * so pages added later are visible by default. The inversion happens here.
 */

/** Blocklist to send, from the ticked (allowed) pages. */
export const deniedFrom = (pages, allowed) => pages.map((p) => p.key).filter((key) => !allowed.has(key));

/** Ticked (allowed) pages, from a stored blocklist. */
export const allowedFrom = (pages, deniedPages = []) => {
  const denied = new Set(deniedPages);
  return new Set(pages.map((p) => p.key).filter((key) => !denied.has(key)));
};

/** "All pages" / "5 of 18 pages" for a member row. */
export const accessLabel = (pages, deniedPages = []) => {
  const blocked = deniedPages.filter((key) => pages.some((p) => p.key === key)).length;
  return blocked === 0 ? 'All pages' : `${pages.length - blocked} of ${pages.length} pages`;
};

/** Grouped checkboxes. Controlled: `allowed` is a Set of page keys. */
export const PageAccessPicker = ({ pages, allowed, onChange }) => {
  const groups = useMemo(() => {
    const byGroup = new Map();
    pages.forEach((page) => {
      if (!byGroup.has(page.group)) byGroup.set(page.group, []);
      byGroup.get(page.group).push(page);
    });
    return [...byGroup.entries()];
  }, [pages]);

  const toggle = (key) => {
    const next = new Set(allowed);
    if (next.has(key)) next.delete(key); else next.add(key);
    onChange(next);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <p className="m-0 text-[0.8125rem] text-[#9AA4B2]">
          <span className="text-[#F8FAFC] font-semibold tabular-nums">{allowed.size}</span> of{' '}
          <span className="tabular-nums">{pages.length}</span> pages allowed
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onChange(new Set(pages.map((p) => p.key)))}
            className="bbs-btn bbs-btn-gray bbs-btn-sm"
          >
            Allow all
          </button>
          <button
            type="button"
            onClick={() => onChange(new Set())}
            className="bbs-btn bbs-btn-gray bbs-btn-sm"
          >
            Block all
          </button>
        </div>
      </div>
      <div className="space-y-3">
        {groups.map(([group, items]) => (
          <div key={group} className="bbs-box">
            <p className="bbs-label" style={{ marginBottom: 7.2 }}>{group}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
              {items.map((page) => (
                <label
                  key={page.key}
                  className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[#242A35] transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={allowed.has(page.key)}
                    onChange={() => toggle(page.key)}
                    className="w-4 h-4 rounded border-[#2E3542] bg-[#1B202A] accent-[#E5484D] cursor-pointer"
                  />
                  <span className={`text-[0.875rem] ${allowed.has(page.key) ? 'text-[#F8FAFC]' : 'text-[#6F7887]'}`}>{page.label}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/** Change an existing member's page access (owner only). */
export const MemberPageAccessModal = ({ member, pages, onClose, onSaved }) => {
  const [allowed, setAllowed] = useState(() => allowedFrom(pages, member.deniedPages));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await axiosInstance.put(`/app/members/${member._id}/permissions`, { deniedPages: deniedFrom(pages, allowed) });
      onSaved(res.data?.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to save page access');
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="bbs-overlay"
      onClick={() => !saving && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-access-title"
    >
      <div
        className="bbs-modal max-w-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bbs-modal-head shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="bbs-icon-chip">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 id="member-access-title" className="m-0 text-[1.125rem] font-bold text-[#F8FAFC] truncate">Page access</h2>
              <p className="m-0 text-[0.8125rem] text-[#9AA4B2] truncate">What {member.name || member.email} can open in this account</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="bbs-x shrink-0"
            aria-label="Close"
          >
            <XIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 md:p-5 overflow-y-auto">
          {error && (
            <div className="mb-4 bbs-alert is-err">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <p className="m-0">{error}</p>
            </div>
          )}
          <PageAccessPicker pages={pages} allowed={allowed} onChange={setAllowed} />
          <p className="mt-4 mb-0 text-[0.75rem] text-[#9AA4B2] border-t border-dashed border-[#3A4352] pt-4">
            Blocked pages are hidden from their sidebar and their data is refused by the server.
          </p>
        </div>

        <div className="bbs-modal-foot shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="bbs-btn bbs-btn-gray"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="bbs-btn bbs-btn-primary"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            Save access
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
