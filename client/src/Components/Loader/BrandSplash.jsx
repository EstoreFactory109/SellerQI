import React, { useState } from 'react';
import { ESF_LOGO_VIEWBOX, ESF_LOGO_PATHS } from './esfLogoPaths.js';

/**
 * The brand splash: the eStore Factory logo is drawn in as a red outline, then filled in its own colours (red mark, blue lettering).
 * Centres itself and scales through the SVG viewBox, so it stays proportional at every width.
 * index.html carries a static copy (#boot-loader) shown before the app's code loads; keep the
 * look in step with it. The animation lives in index.css (.bb-splash).
 *
 * `fullScreen`  stands in for the whole app (session checks, route code loading)
 * `done`        stops the drawing and shows the filled logo (data is ready)
 * `label`       one quiet line under the logo
 * `text`        the name read out to screen readers
 */
// One full drawing: the outline is traced, the logo fills in its colours and holds, then it starts over from
// the outline for as long as loading goes on (3 s, repeating; the same in index.html).
export const SPLASH_CYCLE_MS = 3000;

/**
 * How far into its drawing the splash is, counted from the first splash shown (the one in index.html
 * stamps window.__splashT0; without it the first one mounted does). Start-up swaps one splash for
 * another (the page's own, then the session check, then the route guard), and each is a new element,
 * so without this each would begin its drawing again from nothing. A negative animation-delay of
 * this many ms makes the new one carry on from where the last one was.
 */
export const splashPhaseMs = (now = performance.now()) => {
  if (typeof window === 'undefined') return 0;
  if (window.__splashT0 == null) window.__splashT0 = now;
  return Math.max(0, now - window.__splashT0) % SPLASH_CYCLE_MS;
};

const BrandSplash = ({ fullScreen = true, done = false, label = '', text = 'eStore Factory' }) => {
  const [phase] = useState(splashPhaseMs);
  return (
  <div
    className={`bb-splash ${fullScreen ? 'bb-splash--full' : ''} ${done ? 'bb-splash--done' : ''}`}
    role="status"
    aria-live="polite"
    aria-label={`${text} is loading`}
    style={label ? { flexDirection: 'column', gap: 10.8 } : undefined}
  >
    <svg viewBox={ESF_LOGO_VIEWBOX} preserveAspectRatio="xMidYMid meet" aria-hidden="true" style={{ '--bb-splash-delay': `${-Math.round(phase)}ms` }}>
      {ESF_LOGO_PATHS.map((d, i) => <path key={i} d={d} pathLength="1" fillRule="evenodd" />)}
    </svg>
    {label && <div className="text-sm" style={{ color: 'var(--color-text-muted)' }}>{label}</div>}
  </div>
  );
};

export default BrandSplash;
