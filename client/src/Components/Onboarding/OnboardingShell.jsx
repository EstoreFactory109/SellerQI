import React, { useEffect } from 'react';
import { COLORS } from '../Shared/index.js';

// Onboarding-specific surface shades (between bgBase and surface) used by the
// wizard chrome. Not part of the shared token set since only this flow uses them.
const SIDEBAR_BG = '#0E1116';
const PANEL_BG = '#151922';

/**
 * The 4 steps of the real onboarding flow.
 *
 * These map onto the real pages/routes as follows:
 *  1. Create your account      → /sign-up
 *  2. Connect Seller Central   → /connect-to-amazon (marketplace) + /connect-accounts (SP-API OAuth)
 *  3. Connect Amazon Ads       → /connect-accounts (Ads OAuth) + /profile-selection (Ads profile)
 *  4. See your findings        → /analyse-account
 *
 * The old step 4, "Choose a plan" (Stripe checkout / trial), was removed when
 * payments were disabled - see the commented entry in buildSteps below to restore.
 */
const buildSteps = (trialDays) => [
  { label: 'Create your account', short: 'Account', sub: 'Name, email, password', time: '30s' },
  { label: 'Connect Seller Central', short: 'Seller Central', sub: 'One click on Amazon, read-only', time: '60s', tag: 'Required', tagTone: 'req' },
  { label: 'Connect Amazon Ads', short: 'Amazon Ads', sub: 'Where the wasted spend hides', time: '40s', tag: 'Recommended', tagTone: 'rec' },
  // ===== PAYMENT DISABLED - 'Choose a plan' step removed from onboarding =====
  // { label: 'Choose a plan', short: 'Plan', sub: `Free for ${trialDays} days, cancel anytime`, time: '60s' },
  { label: 'See your findings', short: 'Findings', sub: 'Scan runs while you finish', time: 'auto' },
];

/**
 * Horizontal step indicator shown above the content on every onboarding screen.
 * Mirrors the sidebar tracker, and is the only progress cue on narrow screens
 * where the sidebar is hidden.
 */
const ProgressStepper = ({ steps, currentStep, doneSteps, skippedSteps }) => (
  <div className="flex items-start" style={{ marginBottom: 30.6 }}>
    {steps.map((s, i) => {
      const stepNo = i + 1;
      const done = doneSteps.includes(stepNo);
      const skipped = !done && skippedSteps.includes(stepNo);
      const current = stepNo === currentStep;

      const circleStyle = done
        ? { background: COLORS.good, borderColor: COLORS.good, color: '#fff' }
        : current
          ? { background: COLORS.accent, borderColor: COLORS.accent, color: '#fff' }
          : { background: COLORS.surface, borderColor: COLORS.border, color: COLORS.textMuted };

      return (
        <React.Fragment key={s.label}>
          <div className="flex flex-col items-center flex-shrink-0">
            <div
              className={`flex items-center justify-center ${current && !done ? 'sq-onb-pulse' : ''} ${done ? 'sq-onb-pop' : ''}`}
              style={{
                width: 36,
                height: 36,
                borderRadius: '50%',
                border: '2px solid',
                fontSize: '0.8125rem',
                fontWeight: 600,
                position: 'relative',
                zIndex: 1,
                transition: 'background .3s, border-color .3s, color .3s, box-shadow .3s',
                ...circleStyle,
              }}
            >
              {done ? '✓' : skipped ? '–' : stepNo}
            </div>
            <div
              className="whitespace-nowrap"
              style={{
                fontSize: '0.6875rem',
                marginTop: 6.3,
                fontWeight: current || done ? 600 : 500,
                transition: 'color .3s',
                color: done ? COLORS.good : current ? '#F2686C' : COLORS.textMuted,
              }}
            >
              {s.short}
            </div>
          </div>
          {i < steps.length - 1 && (
            <div
              className="flex-1"
              style={{ height: 2, borderRadius: 1.8, background: COLORS.border, margin: '15.3px 5.4px 0', overflow: 'hidden' }}
            >
              <div
                style={{
                  height: '100%',
                  borderRadius: 1.8,
                  background: COLORS.good,
                  transform: done ? 'scaleX(1)' : 'scaleX(0)',
                  transformOrigin: 'left',
                  transition: 'transform .5s ease .1s',
                }}
              />
            </div>
          )}
        </React.Fragment>
      );
    })}
  </div>
);

const TIME_LEFT_LABELS = [
  'about 4 minutes left',
  'about 3 minutes left',
  'about 2 minutes left',
  'about a minute left',
  'nearly done',
];

/**
 * Shared onboarding wizard shell: fixed left step-tracker sidebar + centred content area.
 *
 * @param {number} currentStep  1-based index of the active step (1-4).
 * @param {number[]} doneSteps  step numbers already completed (shown with a checkmark).
 * @param {number[]} skippedSteps step numbers the user chose to skip (shown with a dash).
 * @param {number} trialDays    unused while payments are disabled; kept for the
 *                              commented-out "Choose a plan" sub-label.
 * @param {string} maxWidth     content column max width (mock uses 620px for most steps).
 */
const OnboardingShell = ({
  currentStep = 1,
  doneSteps = [],
  skippedSteps = [],
  trialDays = 7,
  maxWidth = '620px',
  children,
}) => {
  const steps = buildSteps(trialDays);
  const idx = Math.min(Math.max(currentStep - 1, 0), steps.length - 1);
  const progressWidth = `${Math.round(((idx + 1) / steps.length) * 100)}%`;

  // Onboarding is forward-only. Going back would let a user re-enter a step they
  // already cleared and re-trigger an Amazon connection, so Back is neutralised
  // here for every route that renders through this shell.
  //
  // How it works: we seed a duplicate history entry for the current URL, then
  // re-seed it on every popstate. Because the sentinel carries the *same* URL, a
  // Back press lands on an identical location — React Router sees no route change
  // and renders nothing new, so there's no flash. This covers the Back button,
  // Alt/Cmd+Left, the mouse back button and trackpad swipe-back alike, since all
  // of them surface as popstate. Forward navigation via navigate() is untouched,
  // and the listener is torn down on unmount so Back works normally once the user
  // leaves onboarding.
  useEffect(() => {
    const lockedUrl = window.location.href;
    window.history.pushState(null, '', lockedUrl);
    const handlePopState = () => {
      window.history.pushState(null, '', lockedUrl);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  return (
    <div
      className="h-screen overflow-hidden grid grid-cols-1 lg:grid-cols-[380px_minmax(0,1fr)]"
      style={{ background: COLORS.bgBase, color: COLORS.textPrimary }}
    >
      {/* The app hides the document scrollbar globally, so the content column owns
          the scroll here and gets a visible bar of its own. */}
      <style>{`
        .sq-onb-scroll { scrollbar-width: thin; scrollbar-color: ${COLORS.border} transparent; }
        .sq-onb-scroll::-webkit-scrollbar { width: 10px; height: 10px; display: block; }
        .sq-onb-scroll::-webkit-scrollbar-track { background: transparent; }
        .sq-onb-scroll::-webkit-scrollbar-thumb { background: ${COLORS.border}; border-radius: 7.2px; }
        .sq-onb-scroll::-webkit-scrollbar-thumb:hover { background: ${COLORS.borderStrong}; }

        /* Bid Bison's onboarding card (modules/pages/onboarding/onboarding.css): a surface card with a
           hairline border and a 16px radius; the step content fades in from the right. */
        .sq-onb-card { width: 100%; margin: 0 auto; background: ${COLORS.surface}; border: 1px solid ${COLORS.border}; border-radius: 16px; padding: 36px 44px 40px; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28); }
        .sq-onb-content { animation: sqOnbFadeIn .28s ease-out both; }
        .sq-onb-card h1 { font-weight: 700 !important; }
        .sq-onb-pulse { box-shadow: 0 0 0 4px rgba(229, 72, 77, 0.18); animation: sqOnbPulse 2s infinite; }
        .sq-onb-pop { animation: sqOnbCheckPop .4s cubic-bezier(.34, 1.56, .64, 1) both; }
        /* Tiles and cards lift and turn red on hover, like Bid Bison's marketplace / profile cards */
        .sq-onb-card button[aria-pressed], .sq-onb-card [role="radio"], .sq-onb-card [role="option"] { transition: border-color .2s, background .2s, transform .2s, box-shadow .2s; }
        .sq-onb-card button[aria-pressed]:hover:not(:disabled), .sq-onb-card [role="radio"]:hover, .sq-onb-card [role="option"]:hover { border-color: ${COLORS.accent} !important; transform: translateY(-1px); box-shadow: 0 4px 16px rgba(229, 72, 77, 0.10); }
        .sq-onb-card button:not(:disabled) { transition: background-color .18s ease, border-color .18s ease, color .18s ease, transform .18s ease; }
        .sq-onb-card button[style*="rgb(229, 72, 77)"]:hover:not(:disabled) { background-color: #DC3E42 !important; }
        .sq-onb-card .bb-table tbody tr[data-selected] > td, .sq-onb-card .bb-table tbody tr[data-selected]:hover > td { background: rgba(229, 72, 77, 0.10); }
        @keyframes sqOnbFadeIn { from { opacity: 0; transform: translateX(18px); } to { opacity: 1; transform: translateX(0); } }
        @keyframes sqOnbCheckPop { 0% { transform: scale(0) rotate(-45deg); opacity: 0; } 60% { transform: scale(1.2) rotate(5deg); } 100% { transform: scale(1) rotate(0); opacity: 1; } }
        @keyframes sqOnbPulse { 0% { box-shadow: 0 0 0 0 rgba(229, 72, 77, 0.35); } 70% { box-shadow: 0 0 0 8px rgba(229, 72, 77, 0); } 100% { box-shadow: 0 0 0 0 rgba(229, 72, 77, 0); } }
        @media (max-width: 768px) { .sq-onb-card { padding: 24px 18px 28px; } }
        @media (prefers-reduced-motion: reduce) { .sq-onb-content, .sq-onb-pulse, .sq-onb-pop { animation: none; } }
      `}</style>
      <aside
        className="hidden lg:flex flex-col min-h-0 overflow-y-auto scrollbar-hide"
        style={{ borderRight: `1px solid ${COLORS.border}`, background: SIDEBAR_BG, padding: '27px 28.8px', gap: '27px' }}
      >
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center flex-shrink-0"
            style={{ width: 30, height: 30, borderRadius: 7.2, background: COLORS.accent, fontSize: '0.9375rem', fontWeight: 700, color: '#fff' }}
          >
            Q
          </div>
          <div style={{ fontSize: '1.0625rem', fontWeight: 600, letterSpacing: '-0.01em' }}>SellerQI</div>
        </div>

        <div className="flex flex-col" style={{ gap: '19.8px', flex: 1, minHeight: 0 }}>
          <div>
            <div className="flex items-baseline justify-between" style={{ marginBottom: 8.1 }}>
              <span style={{ fontSize: '0.8125rem', fontWeight: 600 }}>Step {idx + 1} of {steps.length}</span>
              <span style={{ fontSize: '0.75rem', color: COLORS.textMuted }}>{TIME_LEFT_LABELS[idx]}</span>
            </div>
            <div style={{ height: 6, borderRadius: 3.6, background: COLORS.surfaceElevated, overflow: 'hidden' }}>
              <div style={{ height: '100%', borderRadius: 3.6, background: COLORS.accent, transition: 'width .45s ease', width: progressWidth }} />
            </div>
          </div>

          <div className="flex flex-col" style={{ gap: 2 }}>
            {steps.map((s, i) => {
              const stepNo = i + 1;
              const done = doneSteps.includes(stepNo);
              const skipped = !done && skippedSteps.includes(stepNo);
              const current = stepNo === idx + 1;

              const dotStyle = done
                ? { background: 'rgba(18, 183, 106,.16)', color: COLORS.good, border: '1px solid rgba(18, 183, 106,.4)' }
                : current
                  ? { background: COLORS.accent, color: '#fff', border: `1px solid ${COLORS.accent}` }
                  : { background: 'transparent', color: COLORS.textMuted, border: `1px solid ${COLORS.border}` };

              return (
                <div
                  key={s.label}
                  className="flex"
                  style={{
                    gap: 11.7,
                    padding: '9.9px 10.8px',
                    borderRadius: 10,
                    background: current ? 'rgba(229, 72, 77,.10)' : 'transparent',
                    border: `1px solid ${current ? 'rgba(229, 72, 77,.3)' : 'transparent'}`,
                  }}
                >
                  <div
                    className="flex-none flex items-center justify-center"
                    style={{ width: 24, height: 24, borderRadius: 999, fontSize: '0.75rem', fontWeight: 700, ...dotStyle }}
                  >
                    {done ? '✓' : skipped ? '–' : stepNo}
                  </div>
                  <div className="flex-1 min-w-0" style={{ paddingTop: 1 }}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span style={{ fontSize: '0.8125rem', fontWeight: 500, color: current || done ? COLORS.textPrimary : COLORS.textSecondary }}>
                        {s.label}
                      </span>
                      {s.tag && !done && (
                        <span
                          style={{
                            padding: '1px 5.4px',
                            borderRadius: 4.5,
                            fontSize: '0.625rem',
                            fontWeight: 700,
                            letterSpacing: '.04em',
                            textTransform: 'uppercase',
                            background: s.tagTone === 'req' ? 'rgba(229, 72, 77,.14)' : 'rgba(229, 72, 77,.14)',
                            color: s.tagTone === 'req' ? '#F2686C' : '#F2686C',
                          }}
                        >
                          {s.tag}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.75rem', lineHeight: '15.3px', color: COLORS.textMuted, marginTop: 2 }}>{s.sub}</div>
                  </div>
                  <div className="flex-none" style={{ fontSize: '0.6875rem', color: '#4A5363', paddingTop: 2 }}>{s.time}</div>
                </div>
              );
            })}
          </div>

          <div style={{ marginTop: 'auto', padding: '12.6px 13.5px', border: `1px solid ${COLORS.border}`, borderRadius: 10, background: PANEL_BG }}>
            <div className="flex items-center gap-2" style={{ fontSize: '0.75rem', fontWeight: 600, marginBottom: 4.5 }}>
              <span style={{ color: COLORS.good }}>◷</span>Your progress is saved
            </div>
            <div style={{ fontSize: '0.75rem', lineHeight: '16.2px', color: COLORS.textMuted }}>
              Close this tab and pick up right where you left off. Nothing is lost.
            </div>
          </div>
        </div>

        <div style={{ fontSize: '0.6875rem', color: '#4A5363' }}>Amazon-approved SP-API developer</div>
      </aside>

      <main
        className="min-w-0 min-h-0 overflow-y-auto flex flex-col items-center sq-onb-scroll"
        style={{ padding: '41.4px 36px 63px' }}
      >
        <div className="sq-onb-card" style={{ maxWidth: `calc(${maxWidth} + 90px)` }}>
          <ProgressStepper
            steps={steps}
            currentStep={idx + 1}
            doneSteps={doneSteps}
            skippedSteps={skippedSteps}
          />
          <div className="sq-onb-content">{children}</div>
        </div>
      </main>
    </div>
  );
};

export default OnboardingShell;
