import React from 'react';
import './settings.css';

/**
 * Card header in Bid Bison's style: bold near-white title, muted subtitle, optional actions on the right and a
 * dashed rule under it. Used by every Settings tab so they read as one set. Styles live in settings.css.
 */
export const SetHead = ({ title, subtitle, right, titleId, className = '' }) => (
  <div className={`bbs-head ${className}`}>
    <div className="min-w-0">
      <h2 id={titleId} className="bbs-title">{title}</h2>
      {subtitle && <p className="bbs-sub">{subtitle}</p>}
    </div>
    {right}
  </div>
);

/** The rounded surface card. */
export const SetCard = ({ children, className = '', as: Tag = 'div', ...rest }) => (
  <Tag className={`bbs-card ${className}`} {...rest}>{children}</Tag>
);

export default SetCard;
