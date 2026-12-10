import React from 'react';
import StatusPill from './StatusPill.jsx';
import { COLORS, STATUS, getStatusConfig } from './tokens.js';

// Component 2.5 — Verdict Banner: the single most important takeaway at the
// top of a data-heavy page, color-coded to the overall status, with one CTA.
const VerdictBanner = ({ status, eyebrow = "Today's verdict", children, actionLabel, onAction }) => {
  const config = getStatusConfig(status);

  return (
    <section
      className="relative overflow-hidden rounded-[10px] flex items-center gap-4 px-4 py-3"
      style={{
        border: `1px solid ${config.color}47`,
        background: `linear-gradient(90deg, ${config.color}1A, ${config.color}05 55%, transparent)`,
      }}
    >
      <div className="absolute left-0 top-0 bottom-0 w-[2.7px]" style={{ background: config.color }} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <StatusPill status={status} />
          <span className="text-xs" style={{ color: COLORS.textMuted }}>{eyebrow}</span>
        </div>
        <p className="m-0 text-[0.9375rem] leading-6 font-medium tracking-[-0.01em]" style={{ color: COLORS.textPrimary }}>
          {children}
        </p>
      </div>
      {actionLabel && (
        <button
          type="button"
          onClick={onAction}
          className="flex-none px-3.5 py-2 rounded-lg text-[0.8125rem] font-semibold"
          style={{ background: config.color, color: status === STATUS.WATCH ? '#3F2E00' : '#fff' }}
        >
          {actionLabel}
        </button>
      )}
    </section>
  );
};

export default VerdictBanner;
