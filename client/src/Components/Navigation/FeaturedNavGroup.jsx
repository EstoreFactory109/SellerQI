import React from 'react';
import { ChevronRight } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { COLORS } from '../Shared/index.js';

/**
 * A nav group that stands out from the plain rows around it — "Your Growth Team", which only
 * eStore Factory-managed clients have. A softly tinted card (the same red-to-orange as the
 * Fix it buttons, with a hint of blue), a gradient icon tile, a small badge and a caption; it
 * glows a little more while open or while one of its pages is showing.
 *
 * Same behaviour as the sidebars' NavDropdown (a row that opens its pages beneath it), so the
 * desktop and tablet navs both use it. `compact` is the tablet's slightly smaller type.
 */
const FeaturedNavGroup = ({
  icon: Icon,
  label,
  badge,
  caption,
  open,
  onToggle,
  isActive,
  compact = false,
  childrenClassName = '',
  children,
}) => {
  const emphasised = Boolean(open || isActive);
  return (
    <div
      className="rounded-xl border transition-[box-shadow,border-color] duration-300"
      style={{
        borderColor: emphasised ? 'rgba(249,115,22,.45)' : 'rgba(249,115,22,.26)',
        background: 'linear-gradient(135deg, rgba(239,68,68,.12) 0%, rgba(59,130,246,.07) 100%)',
        boxShadow: emphasised ? '0 8px 24px -12px rgba(239,68,68,.6)' : 'none',
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={Boolean(open)}
        className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 text-left ${compact ? 'py-2.5' : 'py-2'}`}
      >
        <span
          aria-hidden="true"
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg"
          style={{ background: 'linear-gradient(135deg, #EF4444, #F97316)', boxShadow: '0 4px 12px -4px rgba(239,68,68,.75)' }}
        >
          <Icon className="h-4 w-4 text-white" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={`truncate font-semibold ${compact ? 'text-[13px]' : 'text-sm'}`} style={{ color: COLORS.textPrimary }}>{label}</span>
            {badge && (
              <span
                className="flex-shrink-0 rounded px-1.5 py-px text-[9px] font-bold uppercase"
                style={{ letterSpacing: '.08em', background: 'rgba(249,115,22,.18)', color: '#FDBA74' }}
              >
                {badge}
              </span>
            )}
          </span>
          {caption && <span className="block truncate text-[11px] leading-4" style={{ color: COLORS.textMuted }}>{caption}</span>}
        </span>
        <motion.span
          aria-hidden="true"
          animate={{ rotate: open ? 90 : 0 }}
          transition={{ duration: 0.25, ease: 'easeInOut' }}
          className="flex flex-shrink-0 items-center justify-center"
        >
          <ChevronRight className="h-4 w-4" style={{ color: '#FDBA74', opacity: 0.85 }} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            className={`mb-2 ml-5 mr-2 space-y-0 overflow-hidden pl-2 ${childrenClassName}`}
            style={{ borderLeft: '1px solid rgba(249,115,22,.32)' }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default FeaturedNavGroup;
