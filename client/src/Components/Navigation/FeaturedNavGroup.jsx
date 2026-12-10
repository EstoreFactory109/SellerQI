import React from 'react';
import { ChevronDown } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';

/**
 * "Your Growth Team", the group only eStore Factory-managed clients have. It used to be a tinted
 * card; now it is an ordinary group row of the sidebar menu (Bid Bison's submenu: icon, label, a
 * thin arrow at the right, its pages beneath with a round bullet), so it reads like the rest.
 *
 * Same behaviour as the sidebars' NavDropdown (a row that opens its pages beneath it), so the
 * desktop and tablet navs both use it. `caption` and `compact` are kept for the callers and no
 * longer change the look (a caption is only the row's tooltip).
 */
const FeaturedNavGroup = ({
  icon: Icon,
  label,
  badge,
  caption,
  open,
  onToggle,
  isActive,
  childrenClassName = '',
  children,
}) => (
  <div>
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={Boolean(open)}
      title={caption || undefined}
      className={`bb-nav-item is-group flex w-[calc(100%-0.5rem)] items-center gap-[0.625rem] text-left${isActive ? ' is-active' : ''}`}
    >
      <Icon aria-hidden="true" className="flex-shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge && (
        <span
          className="flex-shrink-0 rounded px-1.5 py-px text-[0.5625rem] font-bold uppercase"
          style={{ letterSpacing: '.08em', background: 'rgba(247, 144, 9,.18)', color: '#FEC84B' }}
        >
          {badge}
        </span>
      )}
      <motion.span
        aria-hidden="true"
        animate={{ rotate: open ? 180 : 0 }}
        transition={{ duration: 0.25, ease: 'easeInOut' }}
        className="flex flex-shrink-0 items-center justify-center"
      >
        <ChevronDown className="h-[0.625rem] w-[0.625rem]" strokeWidth={2} />
      </motion.span>
    </button>
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.25, ease: 'easeInOut' }}
          className={`overflow-hidden ${childrenClassName}`}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  </div>
);

export default FeaturedNavGroup;
