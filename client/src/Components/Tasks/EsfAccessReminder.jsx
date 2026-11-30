import React, { useState } from 'react';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { KeyRound, X } from 'lucide-react';
import { COLORS } from '../Shared/index.js';

const DISMISS_KEY = 'sqi_esf_access_reminder_dismissed';

/**
 * Reminds a Fix it buyer who has not yet shared their Seller Central access with eStore
 * Factory (the team cannot start without it), linking to the guide. Shown on the Dashboard and
 * the Tasks page until they click "Completed" there; can be hidden for the browser session.
 */
export default function EsfAccessReminder() {
  const user = useSelector((state) => state.Auth?.user);
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
  });

  if (!user?.fixItHistory || user.esfAccessSharedAt || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try { sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* private mode: hidden until reload */ }
  };

  return (
    <div
      role="region"
      aria-label="Share your Seller Central access"
      className="mb-3 rounded-xl border px-4 py-3 flex flex-wrap items-center gap-3"
      style={{ borderColor: 'rgba(245,166,35,0.40)', background: 'rgba(245,166,35,0.10)' }}
    >
      <KeyRound size={18} className="flex-shrink-0" style={{ color: COLORS.watch }} />
      <p className="m-0 flex-1 min-w-0 text-sm" style={{ color: COLORS.textPrimary }}>
        Share your Seller Central access so our team can start on your tasks.
      </p>
      <Link
        to="/fix-it/share-access"
        className="px-3 py-1.5 rounded-lg text-xs font-semibold"
        style={{ background: COLORS.watch, color: '#061021' }}
      >
        Show me how
      </Link>
      <button type="button" onClick={dismiss} aria-label="Hide this reminder" className="p-1 rounded" style={{ color: COLORS.textSecondary }}>
        <X size={14} />
      </button>
    </div>
  );
}
