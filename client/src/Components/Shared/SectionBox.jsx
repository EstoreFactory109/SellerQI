import React from 'react';
import { COLORS } from './tokens.js';

/**
 * The rounded box every Dashboard section sits in, like Bid Bison's `card`: a solid surface, a
 * soft border and padding all round, so nothing inside ever touches a corner.
 */
const SectionBox = ({ children, className = '', as: Tag = 'section', ...rest }) => (
  <Tag
    className={`rounded-[12.6px] border p-4 md:p-5 ${className}`}
    style={{ background: COLORS.surface, borderColor: COLORS.border }}
    {...rest}
  >
    {children}
  </Tag>
);

export default SectionBox;
