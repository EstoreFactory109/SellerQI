import React, { useState } from 'react';
import { ArrowUp, ArrowDown, Minus } from 'lucide-react';
import { COLORS } from './tokens.js';
import { changeTone, formatChange } from '../../utils/previousPeriod.js';

/**
 * The small Dashboard card, in Bid Bison's style: a dashed border, the label and the figure on the
 * left, a tinted icon box on the right, a dashed divider, and under it either the previous
 * period's figure with a red / green up-or-down badge, or a note of the card's own (`footer`).
 *
 * Every card has the same height, so a row always lines up.
 *
 * tone     colour of the icon box: 'good' (green) | 'bad' (red) | 'watch' (amber) | 'neutral'
 *          When `change` is given and `tone` is not, the tone follows the change.
 * change   percent change from the previous period (number | null); `goodWhen` says which
 *          direction is good news ('up' for sales, 'down' for ACoS / CPC / wasted spend).
 * prev     the previous period's figure, already formatted ("$1,204.00").
 */
// Six small cards to a row when the page is wide enough, three when it is not.
export const STAT_GRID = 'grid grid-cols-2 sm:grid-cols-3 min-[1320px]:grid-cols-6 gap-3';

export const TONES = {
  good: { fg: '#12B76A', bg: 'rgba(18,183,106,0.14)' },
  bad: { fg: '#F2686C', bg: 'rgba(229,72,77,0.14)' },
  watch: { fg: '#F5A524', bg: 'rgba(245,165,36,0.14)' },
  neutral: { fg: '#9AA4B2', bg: 'rgba(255,255,255,0.06)' },
};

export const ChangeBadge = ({ change, goodWhen = 'up' }) => {
  const tone = changeTone(change, goodWhen);
  if (tone == null) {
    return (
      <span className="inline-flex items-center rounded-md px-1.5 py-[2px] text-[0.6563rem] font-semibold" style={{ background: TONES.neutral.bg, color: COLORS.textMuted }} title="No figure for the previous period to compare with">
        —
      </span>
    );
  }
  const { fg, bg } = tone === 'good' ? TONES.good : tone === 'bad' ? TONES.bad : TONES.neutral;
  const Icon = tone === 'flat' ? Minus : change > 0 ? ArrowUp : ArrowDown;
  return (
    <span className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-[2px] text-[0.6563rem] font-bold tabular-nums whitespace-nowrap" style={{ background: bg, color: fg }}>
      <Icon className="w-2.5 h-2.5" strokeWidth={3} aria-hidden="true" />
      {tone === 'flat' ? '0%' : formatChange(change)}
      <span className="sr-only">{change > 0 ? ' up' : ' down'} from the previous period</span>
    </span>
  );
};

// The label itself shows the explanation on hover / focus: a "?" beside it would take room a narrow card does not have.
const CardLabel = ({ label, tooltip }) => {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="relative min-w-0 inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      tabIndex={tooltip ? 0 : undefined}
    >
      <span className={`text-xs font-semibold truncate ${tooltip ? 'cursor-help' : ''}`} style={{ color: COLORS.textSecondary }} title={label}>{label}</span>
      {tooltip && open && (
        <div role="tooltip" className="absolute left-0 top-5 z-40 w-60 rounded-[10px] p-2.5 text-xs leading-[16.2px] font-normal shadow-xl pointer-events-none" style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.borderStrong}`, color: '#D5DAE1' }}>
          {tooltip}
        </div>
      )}
    </span>
  );
};

const StatCard = ({
  label,
  tooltip,
  value,
  icon: Icon,
  tone,
  labelBadge,
  change,
  goodWhen = 'up',
  prev,
  prevLoading = false,
  footer,
  loading = false,
  onClick,
  className = '',
  dense = false,
}) => {
  const clickable = typeof onClick === 'function';
  const hasChange = change !== undefined;
  const effectiveTone = tone || (hasChange ? (changeTone(change, goodWhen) === 'good' ? 'good' : changeTone(change, goodWhen) === 'bad' ? 'bad' : 'neutral') : 'neutral');
  const colors = TONES[effectiveTone] || TONES.neutral;

  const base = `rounded-lg ${dense ? 'px-2.5 py-2 h-[81px]' : 'px-3 py-2.5 h-[88.2px]'} flex flex-col justify-between transition-colors ${clickable ? 'cursor-pointer hover:border-[#3A4352]' : ''} ${className}`;
  const style = { border: '1px dashed #3A4352', background: COLORS.surfaceElevated };

  if (loading) {
    return (
      <div className={base} style={style} aria-busy="true">
        <div className="flex justify-between gap-3">
          {/* The card's name and "Loading…" in words: a box of grey bars read as missing data. */}
          <div className="flex-1 flex flex-col gap-2 min-w-0">
            {typeof label === 'string' && label ? (
              <div className="text-xs leading-3 truncate" style={{ color: COLORS.textSecondary }}>{label}</div>
            ) : (
              <div className="h-3 w-20 rounded animate-pulse" style={{ background: COLORS.border }} />
            )}
            <div className="text-[0.8125rem] leading-5 animate-pulse" style={{ color: COLORS.textMuted }}>Loading…</div>
          </div>
          <div className="w-8 h-8 rounded-lg animate-pulse" style={{ background: COLORS.border }} />
        </div>
        <div className="h-5 w-full rounded animate-pulse" style={{ background: COLORS.border }} />
      </div>
    );
  }

  return (
    <div
      className={base}
      style={style}
      onClick={onClick}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e); } } : undefined}
    >
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <CardLabel label={label} tooltip={tooltip} />
            {labelBadge && (
              <span className="flex-none rounded-full px-2 py-px text-[0.625rem] font-bold uppercase tracking-wide whitespace-nowrap" style={{ background: `${labelBadge.color}24`, color: labelBadge.color }}>
                {labelBadge.text}
              </span>
            )}
          </div>
          <div className={`mt-0.5 ${dense ? 'text-[1rem] leading-5' : 'text-[1.1875rem] leading-6'} font-bold tracking-tight tabular-nums truncate` } style={{ color: COLORS.textPrimary }} title={typeof value === 'string' ? value : undefined}>
            {value}
          </div>
        </div>
        {Icon && (
          <span className={`flex-none ${dense ? 'w-7 h-7' : 'w-8 h-8'} rounded-lg grid place-items-center`} style={{ background: colors.bg, color: colors.fg }}>
            <Icon className={dense ? 'w-3.5 h-3.5' : 'w-4 h-4'} aria-hidden="true" />
          </span>
        )}
      </div>

      <div className="h-0 border-t border-dashed" style={{ borderColor: '#3A4352' }} />

      <div className="flex items-center justify-between gap-2 min-h-[19.8px] min-w-0">
        {footer !== undefined ? footer : (
          <>
            {prevLoading ? (
              <span className="h-3.5 w-20 rounded animate-pulse" style={{ background: COLORS.border }} />
            ) : (
              <span className="text-xs tabular-nums truncate" style={{ color: COLORS.textMuted }} title={prev ? `Previous period: ${prev}` : undefined}>
                {prev ? prev : 'No previous data'}
              </span>
            )}
            {!prevLoading && <ChangeBadge change={change} goodWhen={goodWhen} />}
          </>
        )}
      </div>
    </div>
  );
};

export default StatCard;
