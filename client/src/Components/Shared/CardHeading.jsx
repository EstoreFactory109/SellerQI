import React from 'react';
import { COLORS } from './tokens.js';

/**
 * A card's own title, the way Bid Bison writes one (the "What changed in your ads" card): bold,
 * near-white, with a muted one-line description under it. Section headings (red) are SectionHeading.
 */
const CardHeading = ({ title, subtitle, right, className = '' }) => (
  <div className={`flex flex-wrap items-start justify-between gap-3 ${className}`}>
    <div className="min-w-0">
      <h2 className="m-0 mb-1 font-bold" style={{ color: COLORS.textPrimary, fontSize: '1.0563rem', lineHeight: 1.25 }}>{title}</h2>
      {subtitle && <p className="m-0" style={{ color: COLORS.textMuted, fontSize: '0.7719rem' }}>{subtitle}</p>}
    </div>
    {right}
  </div>
);

export default CardHeading;
