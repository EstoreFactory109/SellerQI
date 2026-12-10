import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { COLORS } from '../Shared/index.js';

/** A plain dialog frame for forms that prepare a change (the change itself is approved in ChangeRequestModal). */
const Dialog = ({ title, subtitle, onClose, children, footer, wide = false, labelId = 'action-dialog-title' }) => {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[1100] flex items-center justify-center p-4 bg-black/60" role="dialog" aria-modal="true" aria-labelledby={labelId} onClick={onClose}>
      <div
        className={`w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-[0.6906rem] border shadow-2xl max-h-[90vh] flex flex-col`}
        style={{ background: COLORS.surface, borderColor: COLORS.border }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-4" style={{ borderBottom: `1px dashed ${COLORS.borderStrong}` }}>
          <div className="min-w-0">
            <h2 id={labelId} className="m-0 text-[1.125rem] leading-6 font-bold" style={{ color: COLORS.textPrimary }}>{title}</h2>
            {subtitle && <p className="m-0 mt-1 text-[0.8125rem]" style={{ color: COLORS.textMuted }}>{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="bb-btn-gray p-1.5 flex-shrink-0">
            <X size={16} />
          </button>
        </div>
        <div className="px-6 pt-4 pb-2 overflow-y-auto min-h-0">{children}</div>
        {footer && <div className="px-6 pt-3 pb-6 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
};

export const fieldStyle = { borderColor: COLORS.border, background: COLORS.surfaceElevated, color: COLORS.textPrimary };
export const Field = ({ label, htmlFor, hint, children }) => (
  <div className="flex flex-col gap-1.5 min-w-0">
    <label htmlFor={htmlFor} className="text-[0.8125rem] font-semibold" style={{ color: COLORS.textSecondary }}>{label}</label>
    {children}
    {hint && <p className="m-0 text-xs" style={{ color: COLORS.textMuted }}>{hint}</p>}
  </div>
);
export const PrimaryButton = ({ children, disabled, onClick, type = 'button' }) => (
  <button type={type} onClick={onClick} disabled={disabled} className="px-4 py-2 rounded-lg text-[0.875rem] font-semibold transition-colors hover:brightness-110" style={{ background: COLORS.accent, color: '#fff', opacity: disabled ? 0.6 : 1 }}>{children}</button>
);
export const SecondaryButton = ({ children, onClick, disabled }) => (
  <button type="button" onClick={onClick} disabled={disabled} className="bb-btn-gray px-4 py-2 text-[0.875rem]">{children}</button>
);

export default Dialog;
