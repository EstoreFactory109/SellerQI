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
        borderColor: emphasised ? 'rgba(247, 144, 9,.45)' : 'rgba(247, 144, 9,.26)',
        background: 'rgba(229, 72, 77,.10)',
        boxShadow: emphasised ? '0 8px 24px -12px rgba(229, 72, 77,.6)' : 'none',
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
          style={{ background: '#E5484D', boxShadow: '0 4px 12px -4px rgba(229, 72, 77,.75)' }}
        >
          <Icon className="h-4 w-4 text-white" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={`truncate font-semibold ${compact ? 'text-[0.8125rem]' : 'text-sm'}`} style={{ color: COLORS.textPrimary }}>{label}</span>
            {badge && (
              <span
                className="flex-shrink-0 rounded px-1.5 py-px text-[0.5625rem] font-bold uppercase"
                style={{ letterSpacing: '.08em', background: 'rgba(247, 144, 9,.18)', color: '#FEC84B' }}
              >
                {badge}
              </span>
            )}
          </span>
          {caption && <span className="block truncate text-[0.6875rem] leading-4" style={{ color: COLORS.textMuted }}>{caption}</span>}
        </span>
        <motion.span
          aria-hidden="true"
          animate={{ rotate: open ? 90 : 0 }}
          transition={{ duration: 0.25, ease: 'easeInOut' }}
          className="flex flex-shrink-0 items-center justify-center"
        >
          <ChevronRight className="h-4 w-4" style={{ color: '#FEC84B', opacity: 0.85 }} />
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
            style={{ borderLeft: '1px solid rgba(247, 144, 9,.32)' }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default FeaturedNavGroup;
