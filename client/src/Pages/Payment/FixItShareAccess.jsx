import React, { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, Check, CheckCircle2, Clock, ExternalLink, LifeBuoy, ListChecks,
  Loader2, Maximize2, PlayCircle, Sparkles, X,
} from 'lucide-react';
import { COLORS } from '../../Components/Shared/index.js';
import stripeService from '../../services/stripeService.js';
import { esfAccessShared } from '../../redux/slices/authSlice.js';
import sellerQILogo from '../../assets/Logo/sellerQILogo.png';
import esfLogo from '../../assets/Logo/esf-logo.png';
import videoThumbnail from '../../assets/esf-access/video-thumbnail.jpg';
import step1 from '../../assets/esf-access/step-1-settings.png';
import step2 from '../../assets/esf-access/step-2-inventory.png';
import step3 from '../../assets/esf-access/step-3-performance-advertising.png';
import step4 from '../../assets/esf-access/step-4-media-services-reporting-pricing.png';
import step5 from '../../assets/esf-access/step-5-store-design-amazon-ads.png';
import step6 from '../../assets/esf-access/step-6-reports.png';
import step7 from '../../assets/esf-access/step-7-orders-brand-benefits.png';
import step8 from '../../assets/esf-access/step-8-authorization-checkbox.png';
import step9 from '../../assets/esf-access/step-9-authorize-button.png';

/**
 * How a Fix it buyer shares their Seller Central access with eStore Factory — the team cannot
 * start without it. The same guide as esfaccess.netlify.app (authorization link, nine steps with
 * screenshots, the video), dressed in the app's own look.
 *
 * A buyer who has not shared access is sent here after paying (FixItSuccess, ?from=purchase);
 * the reminder banner on the Dashboard and Tasks page links here too. "Completed" records it
 * (POST /app/stripe/fix-it/esf-access — the team is emailed to check) and opens the Dashboard.
 * The per-step ticks are only the buyer's own checklist; nothing is saved for them.
 */
export const AUTHORIZATION_URL = 'https://sellercentral.amazon.com/apps/authorize/global/serviceConsent?solution_id=amzn1.sp.solution.200995b2-dcaa-443c-83c5-00d37838ecfb';
export const VIDEO_URL = 'https://www.youtube.com/watch?v=HTtnAPqs22c';
const DASHBOARD = '/seller-central-checker/dashboard';
const SUPPORT_EMAIL = 'support@sellerqi.com';

// The same red-to-orange as the Fix it buttons on the Tasks page.
const BRAND_GRADIENT = 'linear-gradient(135deg, #EF4444, #F97316)';
const BRAND_SHADOW = '0 10px 28px -10px rgba(239,68,68,.75)';

const Edit = () => (
  <strong
    className="rounded px-1.5 py-0.5 text-[13px] font-semibold"
    style={{ background: 'rgba(59,130,246,.16)', color: '#93C5FD' }}
  >
    Edit
  </strong>
);

export const STEPS = [
  { title: 'Give us Edit access under Settings', image: step1, alt: 'Settings permissions set to Edit',
    body: <>You'll now see the permissions page. Under the Settings section, select <Edit /> for each row.</> },
  { title: 'Do the same for Inventory', image: step2, alt: 'Inventory permissions set to Edit',
    body: <>Scroll down to the Inventory section and select <Edit /> for each row there too.</> },
  { title: 'Then Performance and Advertising', image: step3, alt: 'Performance and Advertising permissions set to Edit',
    body: <>Keep going. In both the Performance and Advertising sections, set every row to <Edit />.</> },
  { title: 'Cover Media, Services, Reporting and Pricing', image: step4, alt: 'Media Upload, Services, Reporting and Pricing set to Edit',
    body: <>A few more sections here: Media Upload, Services, Reporting Dashboards, and Pricing. Set <Edit /> across all of them.</> },
  { title: 'Same for Store Design and Amazon Ads', image: step5, alt: 'Store Design and Amazon Ads set to Edit',
    body: <>Select <Edit /> for the rows under Store Design and Amazon Ads.</> },
  { title: 'Almost there, now Reports', image: step6, alt: 'Reports permissions set to Edit',
    body: <>Set <Edit /> for the rows under Reports.</> },
  { title: 'Last section: Orders and Brand Benefits', image: step7, alt: 'Orders and Brand Benefits set to Edit',
    body: <>Scroll to the bottom of the list and set <Edit /> for Orders and Brand Benefits.</> },
  { title: 'Check the authorization box', image: step8, alt: 'Authorization checkbox',
    body: <>Have a quick read of the terms, then tick the box giving Amazon permission to share your account access with us.</> },
  { title: 'Click Authorize', image: step9, alt: 'Authorize button',
    body: <>Click the orange <strong style={{ color: COLORS.textPrimary }}>Authorize</strong> button and you're done.</> },
];

const formatDay = (value) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
};

/** Payment → share access → the team starts. */
function Progress({ shared }) {
  const nodes = [
    { label: 'Payment', state: 'done' },
    { label: 'Share access', state: shared ? 'done' : 'current' },
    { label: 'We start fixing', state: shared ? 'current' : 'todo' },
  ];
  return (
    <ol className="m-0 flex list-none items-start p-0" aria-label="Progress">
      {nodes.map((node, i) => (
        <li key={node.label} className="relative flex flex-1 flex-col items-center text-center">
          {i > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-1/2 top-[15px] h-0.5 w-full -translate-y-1/2"
              style={{ background: node.state === 'todo' ? COLORS.border : nodes[i - 1].state === 'done' ? COLORS.good : COLORS.border }}
            />
          )}
          <span
            className={`relative z-10 flex h-[30px] w-[30px] items-center justify-center rounded-full text-xs font-bold ${node.state === 'current' ? 'motion-safe:animate-pulse' : ''}`}
            style={
              node.state === 'done'
                ? { background: COLORS.good, color: '#04120A' }
                : node.state === 'current'
                  ? { background: BRAND_GRADIENT, color: '#fff', boxShadow: '0 0 0 4px rgba(239,68,68,.18)' }
                  : { background: COLORS.surfaceElevated, color: COLORS.textMuted, border: `1px solid ${COLORS.borderStrong}` }
            }
          >
            {node.state === 'done' ? <Check size={16} strokeWidth={3} /> : i + 1}
          </span>
          <span
            className="mt-2 text-[12px] font-semibold"
            style={{ color: node.state === 'todo' ? COLORS.textMuted : COLORS.textPrimary }}
          >
            {node.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A screenshot in a small "browser window", click to enlarge. */
function Screenshot({ step, onZoom }) {
  return (
    <div className="overflow-hidden rounded-xl border" style={{ borderColor: COLORS.border, background: '#fff' }}>
      <div className="flex items-center gap-1.5 border-b px-3 py-2" style={{ background: '#F1F3F7', borderColor: '#E2E6EE' }}>
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: '#FF5F57' }} />
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: '#FEBC2E' }} />
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: '#28C840' }} />
        <span className="ml-2 truncate text-[11px] font-medium" style={{ color: '#6B7486' }}>Amazon Seller Central</span>
      </div>
      <button
        type="button"
        onClick={() => onZoom(step)}
        aria-label={`Enlarge screenshot: ${step.alt}`}
        className="group relative block w-full cursor-zoom-in p-2 sm:p-3"
      >
        <img src={step.image} alt={step.alt} loading="lazy" className="block h-auto w-full rounded-md" />
        <span
          className="absolute right-3 top-3 flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          style={{ background: 'rgba(11,14,20,.85)', color: '#fff' }}
        >
          <Maximize2 size={12} /> Enlarge
        </span>
      </button>
    </div>
  );
}

export default function FixItShareAccess() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [searchParams] = useSearchParams();
  const fromPurchase = searchParams.get('from') === 'purchase';
  const sharedAt = useSelector((state) => state.Auth?.user?.esfAccessSharedAt) || null;
  const [tab, setTab] = useState('steps');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [doneSteps, setDoneSteps] = useState(() => new Set());
  const [zoom, setZoom] = useState(null);

  useEffect(() => {
    if (!zoom) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setZoom(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);

  const goToDashboard = () => navigate(DASHBOARD);

  const toggleStep = (index) => setDoneSteps((current) => {
    const next = new Set(current);
    if (next.has(index)) next.delete(index); else next.add(index);
    return next;
  });

  const complete = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await stripeService.markEsfAccessShared();
      dispatch(esfAccessShared(result?.esfAccessSharedAt || new Date().toISOString()));
      navigate(DASHBOARD);
    } catch (err) {
      setError(err.response?.data?.message || 'We could not save that. Please try again.');
      setSaving(false);
    }
  };

  const tabStyle = (on) => (on
    ? { background: COLORS.surfaceElevated, color: COLORS.textPrimary, boxShadow: '0 1px 4px rgba(0,0,0,.45), inset 0 0 0 1px rgba(255,255,255,.06)' }
    : { background: 'transparent', color: COLORS.textSecondary });

  const doneCount = doneSteps.size;

  return (
    <div className="relative min-h-screen overflow-x-hidden" style={{ background: COLORS.bgBase, color: COLORS.textPrimary }}>
      {/* Soft ambient glow behind the header, like the Fix it cards */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[560px]"
        style={{ background: 'radial-gradient(55% 70% at 12% 0%, rgba(239,68,68,.17), transparent 70%), radial-gradient(45% 65% at 92% 0%, rgba(59,130,246,.15), transparent 70%)' }}
      />

      <div className="relative mx-auto max-w-[920px] px-4 pb-48 pt-7 sm:px-6">
        {/* Brand header: SellerQI × eStore Factory */}
        <header className="mb-7 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img src={sellerQILogo} alt="SellerQI" className="h-6 w-auto sm:h-7" />
            <span aria-hidden="true" className="text-lg font-light" style={{ color: COLORS.textMuted }}>×</span>
            <span className="flex items-center rounded-lg bg-white px-2.5 py-1.5">
              <img src={esfLogo} alt="eStore Factory" className="h-[18px] w-auto sm:h-5" />
            </span>
          </div>
          <span
            className="hidden items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider sm:inline-flex"
            style={{ borderColor: COLORS.border, background: COLORS.surface, color: COLORS.textSecondary }}
          >
            <Sparkles size={12} style={{ color: '#F97316' }} /> Client onboarding
          </span>
        </header>

        {fromPurchase && !sharedAt && (
          <div
            role="status"
            className="mb-4 flex items-start gap-3 rounded-xl border px-4 py-3"
            style={{ borderColor: 'rgba(34,197,94,.35)', background: 'rgba(34,197,94,.10)' }}
          >
            <CheckCircle2 size={20} className="mt-0.5 flex-shrink-0" style={{ color: COLORS.good }} />
            <p className="m-0 text-sm leading-relaxed" style={{ color: COLORS.textPrimary }}>
              <strong>Payment received — thank you!</strong> One last step so our team can start on your tasks:
              share your Seller Central access with us.
            </p>
          </div>
        )}

        {/* Hero */}
        <section
          className="relative mb-4 overflow-hidden rounded-2xl border"
          style={{
            borderColor: 'rgba(239,68,68,.35)',
            background: 'linear-gradient(135deg, rgba(239,68,68,.14) 0%, rgba(21,26,35,1) 48%, rgba(21,26,35,1) 100%)',
            boxShadow: '0 12px 40px -14px rgba(239,68,68,.35)',
          }}
        >
          <div className="absolute inset-x-0 top-0 h-1" style={{ background: 'linear-gradient(90deg, #EF4444, #F97316)' }} />
          <div className="grid gap-7 px-5 pb-6 pt-7 sm:px-7 lg:grid-cols-[1.4fr_1fr] lg:items-center">
            <div className="min-w-0">
              <h1 className="m-0 text-[28px] font-extrabold leading-[1.15] tracking-tight sm:text-[36px]">
                Share your Seller Central access with <span style={{ color: '#F97316' }}>eStore Factory</span>
              </h1>
              <p className="m-0 mt-3 max-w-[520px] text-[15px] leading-relaxed sm:text-base" style={{ color: COLORS.textSecondary }}>
                It only takes a couple of minutes. Open the page below to get started, then either follow the steps or watch the quick video.
              </p>
              <div className="mt-5 flex flex-wrap gap-2">
                {[[Clock, 'A couple of minutes'], [ListChecks, `${STEPS.length} simple steps`], [Sparkles, 'Screenshot for every step']].map(([Icon, label]) => (
                  <span
                    key={label}
                    className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium"
                    style={{ borderColor: COLORS.border, background: 'rgba(255,255,255,.03)', color: COLORS.textSecondary }}
                  >
                    <Icon size={13} style={{ color: COLORS.accent }} /> {label}
                  </span>
                ))}
              </div>
            </div>
            <div className="rounded-xl border px-4 py-5" style={{ borderColor: COLORS.border, background: 'rgba(11,14,20,.55)' }}>
              <Progress shared={Boolean(sharedAt)} />
            </div>
          </div>
        </section>

        {sharedAt && (
          <p
            role="status"
            className="m-0 mb-4 flex items-center gap-2 rounded-xl border px-4 py-3 text-sm"
            style={{ borderColor: 'rgba(34,197,94,.35)', background: 'rgba(34,197,94,.10)', color: COLORS.textPrimary }}
          >
            <CheckCircle2 size={18} className="flex-shrink-0" style={{ color: COLORS.good }} />
            You marked this as completed on {formatDay(sharedAt)}. Our team has been told.
          </p>
        )}

        {/* Where to start */}
        <section
          className="mb-8 flex flex-col gap-4 rounded-2xl border p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6"
          style={{ borderColor: COLORS.border, background: COLORS.surface }}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: '#F97316' }}>Start here</div>
            <p className="m-0 mt-1 text-[15px] font-semibold">Open Amazon's authorization page</p>
            <p className="m-0 mt-1 text-[13px] leading-relaxed" style={{ color: COLORS.textSecondary }}>
              It opens in a new tab. Come back here once you have clicked Authorize.
            </p>
          </div>
          <a
            href={AUTHORIZATION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="group inline-flex flex-shrink-0 items-center justify-center gap-2 rounded-xl px-6 py-3.5 text-[15px] font-bold text-white transition-transform hover:scale-[1.02] active:scale-[.99]"
            style={{ background: BRAND_GRADIENT, boxShadow: BRAND_SHADOW }}
          >
            Open the authorization page
            <ArrowRight size={17} className="transition-transform group-hover:translate-x-0.5" />
          </a>
        </section>

        {/* Steps or video */}
        <div role="tablist" aria-label="How to share access" className="mb-6 inline-flex gap-1 rounded-xl border p-1" style={{ background: COLORS.surface, borderColor: COLORS.border }}>
          <button type="button" role="tab" aria-selected={tab === 'steps'} onClick={() => setTab('steps')}
            className="inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors" style={tabStyle(tab === 'steps')}>
            <ListChecks size={16} aria-hidden="true" /> Follow the steps
          </button>
          <button type="button" role="tab" aria-selected={tab === 'video'} onClick={() => setTab('video')}
            className="inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors" style={tabStyle(tab === 'video')}>
            <PlayCircle size={16} aria-hidden="true" /> Watch the video
          </button>
        </div>

        {tab === 'video' ? (
          <div className="overflow-hidden rounded-2xl border" style={{ borderColor: COLORS.border, background: COLORS.surface, boxShadow: '0 20px 40px -24px rgba(0,0,0,.6)' }}>
            <a
              href={VIDEO_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Watch the video on YouTube"
              className="group relative block aspect-video w-full bg-cover bg-center"
              style={{ backgroundImage: `url(${videoThumbnail})` }}
            >
              <span aria-hidden="true" className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(11,14,20,.05) 40%, rgba(11,14,20,.55) 100%)' }} />
              <span
                aria-hidden="true"
                className="absolute left-1/2 top-1/2 flex h-[76px] w-[76px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full transition-transform group-hover:scale-110"
                style={{ background: BRAND_GRADIENT, boxShadow: '0 0 0 10px rgba(239,68,68,.22), 0 16px 36px -8px rgba(239,68,68,.8)' }}
              >
                <span className="ml-1 h-0 w-0" style={{ borderTop: '14px solid transparent', borderBottom: '14px solid transparent', borderLeft: '22px solid #fff' }} />
              </span>
            </a>
            <div className="flex items-center justify-between gap-3 px-5 py-4 text-sm" style={{ color: COLORS.textSecondary }}>
              <span>This video plays on YouTube. Click the thumbnail to open it in a new tab.</span>
              <ExternalLink size={16} className="flex-shrink-0" style={{ color: COLORS.textMuted }} />
            </div>
          </div>
        ) : (
          <>
            {/* Your own checklist */}
            <div className="mb-5 flex items-center gap-3 rounded-xl border px-4 py-3" style={{ borderColor: COLORS.border, background: COLORS.surface }}>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3 text-[12px] font-semibold">
                  <span style={{ color: COLORS.textSecondary }}>Tick each step off as you go</span>
                  <span className="tabular-nums" style={{ color: doneCount === STEPS.length ? COLORS.good : COLORS.textPrimary }}>
                    {doneCount} of {STEPS.length} done
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: 'rgba(255,255,255,.07)' }}>
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${(doneCount / STEPS.length) * 100}%`, background: doneCount === STEPS.length ? COLORS.good : BRAND_GRADIENT }}
                  />
                </div>
              </div>
            </div>

            <ol className="m-0 flex list-none flex-col gap-4 p-0">
              {STEPS.map((step, i) => {
                const done = doneSteps.has(i);
                return (
                  <li key={step.title} className="flex gap-3 sm:gap-5">
                    <div className="flex w-9 flex-shrink-0 flex-col items-center sm:w-10">
                      <span
                        className="flex h-9 w-9 items-center justify-center rounded-full text-[15px] font-bold text-white sm:h-10 sm:w-10"
                        style={done ? { background: COLORS.good, color: '#04120A' } : { background: BRAND_GRADIENT, boxShadow: BRAND_SHADOW }}
                      >
                        {done ? <Check size={18} strokeWidth={3} /> : i + 1}
                      </span>
                      {i < STEPS.length - 1 && <span className="mt-2 w-0.5 flex-1 rounded-full" style={{ background: done ? 'rgba(34,197,94,.45)' : COLORS.border }} />}
                    </div>
                    <article
                      className="min-w-0 flex-1 rounded-2xl border p-4 transition-colors sm:p-5"
                      style={{ borderColor: done ? 'rgba(34,197,94,.35)' : COLORS.border, background: COLORS.surface }}
                    >
                      <div className="mb-1 flex flex-wrap items-start justify-between gap-2">
                        <h3 className="m-0 text-[18px] font-bold leading-snug">{step.title}</h3>
                        <button
                          type="button"
                          aria-pressed={done}
                          aria-label={`Mark step ${i + 1} as done`}
                          onClick={() => toggleStep(i)}
                          className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors"
                          style={done
                            ? { borderColor: 'rgba(34,197,94,.45)', background: 'rgba(34,197,94,.14)', color: '#86EFAC' }
                            : { borderColor: COLORS.borderStrong, background: 'transparent', color: COLORS.textSecondary }}
                        >
                          <Check size={13} strokeWidth={3} /> {done ? 'Done' : 'Mark done'}
                        </button>
                      </div>
                      <p className="m-0 mb-4 text-[15px] leading-relaxed" style={{ color: COLORS.textSecondary }}>{step.body}</p>
                      <Screenshot step={step} onZoom={setZoom} />
                    </article>
                  </li>
                );
              })}
            </ol>
          </>
        )}

        <div className="mt-10 flex items-center gap-3 rounded-xl border px-4 py-3.5" style={{ borderColor: COLORS.border, background: COLORS.surface }}>
          <LifeBuoy size={18} className="flex-shrink-0" style={{ color: COLORS.accent }} />
          <p className="m-0 text-[13px] leading-relaxed" style={{ color: COLORS.textSecondary }}>
            Stuck on a step? Write to{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`} className="font-semibold underline-offset-2 hover:underline" style={{ color: COLORS.textPrimary }}>{SUPPORT_EMAIL}</a>
            {' '}and we'll help you through it.
          </p>
        </div>
      </div>

      {/* Always in reach: tell us when you're done */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t backdrop-blur-xl" style={{ background: 'rgba(11,14,20,.88)', borderColor: COLORS.border }}>
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-px" style={{ background: 'linear-gradient(90deg, transparent, rgba(249,115,22,.7), transparent)' }} />
        <div className="mx-auto flex max-w-[920px] flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <p className="m-0 text-sm font-semibold">
              {sharedAt ? 'Access already shared' : 'Done all the steps and clicked Authorize?'}
            </p>
            {error ? (
              <p role="alert" className="m-0 mt-0.5 text-xs" style={{ color: COLORS.fix }}>{error}</p>
            ) : (
              <p className="m-0 mt-0.5 text-xs" style={{ color: COLORS.textMuted }}>
                {sharedAt ? 'Nothing more to do here.' : 'Let us know, and our team will check it and get started.'}
              </p>
            )}
          </div>
          <div className="flex items-center gap-4">
            {sharedAt ? (
              <button type="button" onClick={goToDashboard} className="rounded-xl px-5 py-2.5 text-sm font-bold" style={{ background: COLORS.accent, color: '#061021' }}>
                Go to Dashboard
              </button>
            ) : (
              <>
                <button type="button" onClick={goToDashboard} className="text-xs font-medium underline-offset-2 hover:underline" style={{ color: COLORS.textSecondary }}>
                  I&rsquo;ll do this later
                </button>
                <button
                  type="button"
                  onClick={complete}
                  disabled={saving}
                  className="inline-flex items-center gap-2 rounded-xl px-6 py-3 text-[15px] font-bold transition-transform hover:scale-[1.02] active:scale-[.99] disabled:opacity-60 disabled:hover:scale-100"
                  style={{ background: 'linear-gradient(135deg, #22C55E, #16A34A)', color: '#04120A', boxShadow: '0 10px 26px -10px rgba(34,197,94,.7)' }}
                >
                  {saving ? <Loader2 size={17} className="animate-spin" /> : <CheckCircle2 size={17} />}
                  Completed
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {zoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoom.alt}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-8"
          style={{ background: 'rgba(5,8,14,.88)' }}
          onClick={() => setZoom(null)}
        >
          <button
            type="button"
            aria-label="Close"
            onClick={() => setZoom(null)}
            className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full border"
            style={{ borderColor: COLORS.borderStrong, background: COLORS.surface, color: COLORS.textPrimary }}
          >
            <X size={18} />
          </button>
          <img
            src={zoom.image}
            alt=""
            onClick={(e) => e.stopPropagation()}
            className="max-h-full max-w-full rounded-lg bg-white object-contain"
            style={{ boxShadow: '0 30px 80px -20px rgba(0,0,0,.8)' }}
          />
        </div>
      )}
    </div>
  );
}
