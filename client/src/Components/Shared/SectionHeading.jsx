import React from 'react';
import { BRAND, TEXT } from '../../styles/tokens.js';

/**
 * A section heading in Bid Bison's style: bold brand-red title (their `text-primary fw-bold fs-3`,
 * 1.0238rem + 0.12vw; `size="sm"` = their fs-5, 0.9344rem, for a group inside a section) with a muted line under it (`text-muted fs-7`, 0.7719rem).
 */
const SectionHeading = ({ title, subtitle, className = '', size = 'lg' }) => (
  <div className={className}>
    <h3 className="m-0 mb-0.5 font-bold leading-tight tracking-[-0.005em]" style={{ color: BRAND.primary, fontSize: size === 'sm' ? '0.9344rem' : 'calc(1.0238rem + 0.12vw)' }}>
      {title}
    </h3>
    {subtitle && <div className={`${size === 'sm' ? 'text-[0.6906rem]' : 'text-[0.7719rem]'} leading-snug`} style={{ color: TEXT.muted }}>{subtitle}</div>}
  </div>
);

export default SectionHeading;
