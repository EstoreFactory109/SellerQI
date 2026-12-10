import React from 'react';
import './bbConsole.css';

/**
 * Small pieces shared by the Admin console and ESF portal pages, in Bid Bison's look.
 * Pair with the `bb-con` class on the page root (see bbConsole.css).
 */

const TONES = {
  success: 'bb-badge--success',
  danger: 'bb-badge--danger',
  warning: 'bb-badge--warning',
  info: 'bb-badge--info',
  primary: 'bb-badge--primary',
  muted: 'bb-badge--muted',
};

/** Badge tone for a Tailwind text-colour class such as 'text-yellow-500' or 'text-green-500'. */
export const toneFromTextClass = (cls = '') => (
  /yellow|amber|orange/.test(cls) ? 'warning'
    : /green|emerald/.test(cls) ? 'success'
      : /red/.test(cls) ? 'danger'
        : /blue|sky|teal|cyan/.test(cls) ? 'info'
          : 'muted'
);

/** A tinted status pill (Bid Bison's `badge badge-light-*`). */
export const Badge = ({ tone = 'muted', children, className = '', ...rest }) => (
  <span className={`bb-badge ${TONES[tone] || TONES.muted} ${className}`} {...rest}>{children}</span>
);

/** Spinner + label, centred, for a page that is still loading. */
export const LoadingBlock = ({ label = 'Loading…' }) => (
  <div className="flex items-center justify-center py-16" role="status">
    <div className="bb-spinner" />
    <span className="ml-3 text-[0.875rem]" style={{ color: '#9AA4B2' }}>{label}</span>
  </div>
);

/** The red error box with a Retry button. */
export const ErrorBox = ({ message, onRetry, className = '' }) => (
  <div className={`bb-alert ${className}`} role="alert">
    <p className="m-0">{message}</p>
    {onRetry && <button type="button" onClick={onRetry} className="bb-btn-primary mt-2">Retry</button>}
  </div>
);

/** "Nothing here" message in a dashed box. */
export const EmptyState = ({ children, className = '' }) => (
  <div className={`bb-con-box text-center py-10 px-4 text-[0.875rem] ${className}`} style={{ color: '#9AA4B2' }}>{children}</div>
);

/** Card with Bid Bison's heading: bold title, muted subtitle, dashed rule beneath. */
export const ConCard = ({ title, subtitle, right, children, className = '', bodyClassName = '' }) => (
  <section className={`bb-con-card ${className}`}>
    {(title || right) && (
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5 pb-4 mb-0" style={{ borderBottom: '1px dashed #3A4352' }}>
        <div className="min-w-0">
          {title && <h2 className="bb-con-title">{title}</h2>}
          {subtitle && <p className="bb-con-sub">{subtitle}</p>}
        </div>
        {right}
      </div>
    )}
    <div className={bodyClassName}>{children}</div>
  </section>
);
