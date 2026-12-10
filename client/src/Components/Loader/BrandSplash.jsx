import React from 'react';

/**
 * The brand splash (Bid Bison's loader): the product name is drawn in as a red outline, then
 * filled. Centres itself and scales through the SVG viewBox, so it stays proportional at every
 * width. index.html carries a static copy (#boot-loader) shown before the app's code loads; keep
 * the look in step with it. The animation lives in index.css (.bb-splash).
 *
 * `fullScreen`  stands in for the whole app (session checks, route code loading)
 * `done`        stops the drawing and shows the filled name (data is ready)
 * `label`       one quiet line under the name
 */
const BrandSplash = ({ fullScreen = true, done = false, label = '', text = 'SellerQI' }) => (
  <div
    className={`bb-splash ${fullScreen ? 'bb-splash--full' : ''} ${done ? 'bb-splash--done' : ''}`}
    role="status"
    aria-live="polite"
    aria-label={`${text} is loading`}
    style={label ? { flexDirection: 'column', gap: 10.8 } : undefined}
  >
    <svg viewBox="0 0 680 160" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <text x="50%" y="50%" dy=".35em" textAnchor="middle">{text}</text>
    </svg>
    {label && <div className="text-sm" style={{ color: 'var(--color-text-muted)' }}>{label}</div>}
  </div>
);

export default BrandSplash;
