import React, { useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { COLORS } from '../../Components/Shared/index.js';
import stripeService from '../../services/stripeService.js';
import { esfAccessShared } from '../../redux/slices/authSlice.js';
import esfLogo from '../../assets/esf-access/esf-logo.avif';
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
 * start without it. The same guide as esfaccess.netlify.app: the authorization link, nine
 * steps with screenshots, and the video.
 *
 * A buyer who has not shared access is sent here after paying (FixItSuccess, ?from=purchase);
 * the reminder banner on the Dashboard and Tasks page links here too. "Completed" records it
 * (POST /app/stripe/fix-it/esf-access — the team is emailed to check) and opens the Dashboard.
 */
export const AUTHORIZATION_URL = 'https://sellercentral.amazon.com/apps/authorize/global/serviceConsent?solution_id=amzn1.sp.solution.200995b2-dcaa-443c-83c5-00d37838ecfb';
export const VIDEO_URL = 'https://www.youtube.com/watch?v=HTtnAPqs22c';
const DASHBOARD = '/seller-central-checker/dashboard';
const ESF_RED = '#C8392B';

const Edit = () => <strong style={{ color: COLORS.textPrimary }}>Edit</strong>;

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

export default function FixItShareAccess() {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [searchParams] = useSearchParams();
  const fromPurchase = searchParams.get('from') === 'purchase';
  const sharedAt = useSelector((state) => state.Auth?.user?.esfAccessSharedAt) || null;
  const [tab, setTab] = useState('steps');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const goToDashboard = () => navigate(DASHBOARD);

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

  const tabStyle = (on) => ({
    background: on ? COLORS.surfaceElevated : 'transparent',
    color: on ? COLORS.textPrimary : COLORS.textSecondary,
    boxShadow: on ? '0 1px 3px rgba(0,0,0,0.35)' : 'none',
  });

  return (
    <div className="min-h-screen" style={{ background: COLORS.bgBase, color: COLORS.textPrimary }}>
      <div className="mx-auto max-w-[860px] px-4 sm:px-6 pt-10 pb-40">
        {fromPurchase && !sharedAt && (
          <div
            role="status"
            className="mb-8 flex items-start gap-3 rounded-xl border px-4 py-3"
            style={{ borderColor: 'rgba(34,197,94,0.35)', background: 'rgba(34,197,94,0.10)' }}
          >
            <CheckCircle2 size={20} className="flex-shrink-0 mt-0.5" style={{ color: COLORS.good }} />
            <p className="m-0 text-sm leading-relaxed" style={{ color: COLORS.textPrimary }}>
              <strong>Payment received — thank you!</strong> One last step so our team can start on your tasks:
              share your Seller Central access with us.
            </p>
          </div>
        )}

        <img src={esfLogo} alt="eStore Factory" className="block h-[30px] w-auto mb-10 rounded" />

        <div className="mb-3 text-[13px] font-bold uppercase tracking-[1.6px]" style={{ color: ESF_RED }}>Client onboarding</div>
        <h1 className="m-0 mb-4 text-3xl sm:text-[40px] font-bold leading-tight tracking-tight">
          Share your Seller Central access with eStore Factory
        </h1>
        <p className="m-0 mb-8 max-w-[600px] text-[17px] leading-relaxed" style={{ color: COLORS.textSecondary }}>
          It only takes a couple of minutes. Open the page below to get started, then either follow the steps or watch the quick video.
        </p>

        {sharedAt && (
          <p role="status" className="m-0 mb-6 text-sm" style={{ color: COLORS.good }}>
            You marked this as completed on {formatDay(sharedAt)}. Our team has been told.
          </p>
        )}

        <a
          href={AUTHORIZATION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="mb-12 inline-flex items-center gap-2.5 rounded-[14px] px-7 sm:px-9 py-5 text-lg font-bold text-white transition-opacity hover:opacity-90"
          style={{ background: ESF_RED, boxShadow: '0 12px 28px -8px rgba(200,57,43,0.55)' }}
        >
          Open the authorization page
          <span aria-hidden="true" className="text-xl">→</span>
        </a>

        <div role="tablist" aria-label="How to share access" className="mb-10 inline-flex gap-1 rounded-xl p-1" style={{ background: COLORS.surface }}>
          <button type="button" role="tab" aria-selected={tab === 'steps'} onClick={() => setTab('steps')}
            className="rounded-[9px] px-5 py-2.5 text-sm font-bold" style={tabStyle(tab === 'steps')}>
            Follow the steps
          </button>
          <button type="button" role="tab" aria-selected={tab === 'video'} onClick={() => setTab('video')}
            className="rounded-[9px] px-5 py-2.5 text-sm font-bold" style={tabStyle(tab === 'video')}>
            Watch the video
          </button>
        </div>

        {tab === 'video' ? (
          <div className="overflow-hidden rounded-[18px] border" style={{ borderColor: COLORS.border, background: COLORS.surface }}>
            <a
              href={VIDEO_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Watch the video on YouTube"
              className="relative block w-full aspect-video bg-cover bg-center"
              style={{ backgroundImage: `url(${videoThumbnail})` }}
            >
              <span className="absolute left-1/2 top-1/2 flex h-[68px] w-[68px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full" style={{ background: 'rgba(0,0,0,0.55)' }}>
                <span className="ml-1 h-0 w-0" style={{ borderTop: '14px solid transparent', borderBottom: '14px solid transparent', borderLeft: '22px solid white' }} />
              </span>
            </a>
            <div className="px-5 py-4 text-sm" style={{ color: COLORS.textSecondary }}>
              This video plays on YouTube. Click the thumbnail to open it in a new tab.
            </div>
          </div>
        ) : (
          <ol className="m-0 flex list-none flex-col p-0">
            {STEPS.map((step, i) => (
              <li key={step.title} className="flex gap-4 sm:gap-6">
                <div className="flex w-10 flex-shrink-0 flex-col items-center">
                  <div className="flex h-[34px] w-[34px] items-center justify-center rounded-full text-[15px] font-bold text-white" style={{ background: ESF_RED }}>
                    {i + 1}
                  </div>
                  {i < STEPS.length - 1 && <div className="mt-1.5 w-0.5 flex-1" style={{ background: COLORS.border }} />}
                </div>
                <div className="min-w-0 flex-1 pb-9">
                  <h3 className="m-0 mb-2 text-[19px] font-bold">{step.title}</h3>
                  <p className="m-0 mb-4 text-[15px] leading-relaxed" style={{ color: COLORS.textSecondary }}>{step.body}</p>
                  {/* The screenshots are of Seller Central's white pages: shown on white, as on the original guide. */}
                  <div className="flex items-center justify-center rounded-[14px] border bg-white p-3 sm:p-[18px]" style={{ borderColor: COLORS.border }}>
                    <img src={step.image} alt={step.alt} loading="lazy" className="block h-auto w-full max-w-full rounded-md" />
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t" style={{ background: 'rgba(11,14,20,0.96)', borderColor: COLORS.border }}>
        <div className="mx-auto flex max-w-[860px] flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4">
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
          <div className="flex items-center gap-3">
            {sharedAt ? (
              <button type="button" onClick={goToDashboard} className="rounded-lg px-5 py-2.5 text-sm font-semibold" style={{ background: COLORS.accent, color: '#061021' }}>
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
                  className="inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
                  style={{ background: COLORS.good, color: '#061021' }}
                >
                  {saving ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                  Completed
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

