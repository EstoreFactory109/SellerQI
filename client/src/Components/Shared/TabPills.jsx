import React from 'react';
import { COLORS } from './tokens.js';

/**
 * Bid Bison's tab switch (Automation: AI strategies / Rulebooks / Stock rules): the tabs sit in one raised,
 * rounded, hairline-bordered capsule; the open tab is a solid red pill with white text and the others are
 * quiet secondary text. `count` adds a small number after the label.
 *
 * tabs     [{ key, label, count?, disabled?, title? }]
 * value    the open tab's key
 * onChange (key) => void
 */
const TabPills = ({ tabs, value, onChange, className = '', ariaLabel = 'Tabs' }) => (
  <div className={`max-w-full overflow-x-auto ${className}`}>
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="inline-flex"
      style={{ background: COLORS.surfaceElevated, borderRadius: 9, padding: 4, border: `1px solid ${COLORS.border}`, gap: 2 }}
    >
      {tabs.map((tab) => {
        const active = tab.key === value;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={tab.disabled}
            title={tab.title}
            onClick={() => onChange?.(tab.key)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap hover:!text-white"
            style={{
              padding: '7px 22px',
              borderRadius: 6.3,
              border: 'none',
              fontSize: '0.8125rem',
              fontWeight: 600,
              cursor: tab.disabled ? 'not-allowed' : 'pointer',
              opacity: tab.disabled ? 0.5 : 1,
              transition: 'all 0.18s',
              background: active ? COLORS.accent : 'transparent',
              color: active ? '#fff' : COLORS.textSecondary,
            }}
          >
            {tab.label}
            {tab.count != null && (
              <span
                className="rounded-full tabular-nums"
                style={{ padding: '1px 7px', fontSize: '0.6875rem', fontWeight: 700, background: active ? 'rgba(255,255,255,0.22)' : COLORS.border, color: active ? '#fff' : COLORS.textSecondary }}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  </div>
);

export default TabPills;
