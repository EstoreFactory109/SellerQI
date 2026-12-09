import React, { useEffect, useState } from 'react';
import BrandSplash from './BrandSplash.jsx';

/**
 * Full-screen loader: the Bid Bison brand splash.
 *
 * `isDataReady` switches the splash to its filled state for a moment, then it fades out and
 * `onComplete` is called. With no props it simply shows the splash until its parent replaces it
 * (how the route guards use it).
 *
 *   const [showLoader, setShowLoader] = useState(true);
 *   return showLoader
 *     ? <Loader isDataReady={ready} onComplete={() => setShowLoader(false)} />
 *     : <Dashboard />;
 */
const READY_HOLD_MS = 700;
const FADE_MS = 400;

const Loader = ({ onComplete, isDataReady = false }) => {
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (!isDataReady) return undefined;
    const fade = setTimeout(() => setFading(true), READY_HOLD_MS);
    const done = setTimeout(() => { if (onComplete) onComplete(); }, READY_HOLD_MS + FADE_MS);
    return () => { clearTimeout(fade); clearTimeout(done); };
  }, [isDataReady, onComplete]);

  return (
    <div style={{ width: '100%', opacity: fading ? 0 : 1, transition: `opacity ${FADE_MS}ms ease` }}>
      <BrandSplash done={isDataReady} />
    </div>
  );
};

export default Loader;
