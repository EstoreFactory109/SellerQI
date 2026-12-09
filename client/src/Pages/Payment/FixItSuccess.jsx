import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, AlertCircle } from 'lucide-react';
import stripeService from '../../services/stripeService.js';
import { COLORS } from '../../Components/Shared/index.js';
import { approvePayment, takeAction } from '../../utils/esfPayment.js';

/**
 * Where Stripe sends a seller after paying for a "Fix it" package
 * (/fix-it/success?session_id=…), or where the Tasks page sends one whose package eStore Factory
 * billed (?esf=…; the bank's approval, when it wants one, is asked for here: utils/esfPayment.js). Confirms the payment with our server — which also records
 * it and tells the support team if the webhook has not already — then says what happens next.
 * A card payment is normally confirmed at once; "processing" retries a few times.
 *
 * A buyer who has not yet shared their Seller Central access with eStore Factory goes straight
 * on to the access guide (/fix-it/share-access) — the team cannot start without it.
 */
const RETRY_DELAYS_MS = [1500, 3000, 5000];

export default function FixItSuccess() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [state, setState] = useState({ status: 'confirming', purchase: null, error: '' });

  useEffect(() => {
    let cancelled = false;
    const sessionId = searchParams.get('session_id');
    // A package eStore Factory billed (no Stripe Checkout): ?esf=p:<id> or s:<id>.
    const esfRef = searchParams.get('esf');
    if (!sessionId && !esfRef) {
      setState({ status: 'error', purchase: null, error: 'This link is missing its payment reference.' });
      return undefined;
    }
    // The bank's approval (3-D Secure) is asked for once; after that the page only waits.
    let approvalAsked = false;
    const confirm = async (attempt = 0) => {
      try {
        const result = esfRef
          ? await stripeService.confirmEsfFixItPurchase(esfRef)
          : await stripeService.confirmFixItPurchase(sessionId);
        if (cancelled) return;
        if (esfRef && result?.status === 'failed') {
          setState({ status: 'error', purchase: null, error: result.message || 'The payment did not go through.' });
          return;
        }
        if (esfRef && !approvalAsked && (result?.status === 'requires_action' || result?.status === 'processing')) {
          const action = result.action || takeAction(esfRef);
          if (action) {
            approvalAsked = true;
            const approval = await approvePayment(action);
            if (cancelled) return;
            if (!approval.ok) {
              setState({ status: 'error', purchase: null, error: approval.message });
              return;
            }
            confirm(0);
            return;
          }
        }
        if (result?.status === 'paid') {
          if (result.esfAccessShared === false) {
            navigate('/fix-it/share-access?from=purchase', { replace: true });
            return;
          }
          setState({ status: 'paid', purchase: result.purchase, error: '' });
        } else if (attempt < RETRY_DELAYS_MS.length) {
          setTimeout(() => confirm(attempt + 1), RETRY_DELAYS_MS[attempt]);
        } else {
          setState({ status: 'processing', purchase: null, error: '' });
        }
      } catch (err) {
        if (cancelled) return;
        setState({ status: 'error', purchase: null, error: err.response?.data?.message || 'We could not confirm your payment.' });
      }
    };
    confirm();
    return () => { cancelled = true; };
  }, [searchParams, navigate]);

  const { status, purchase, error } = state;
  const backToTasks = () => navigate('/seller-central-checker/tasks');
  const toDashboard = () => navigate('/seller-central-checker/dashboard');

  return (
    <div className="min-h-screen flex items-center justify-center p-4" style={{ background: COLORS.bgBase }}>
      <div className="w-full max-w-[468px] rounded-[18px] border px-8 py-10 text-center shadow-[0_25px_50px_rgba(0,0,0,0.4)]" style={{ background: COLORS.surface, borderColor: COLORS.border }}>
        {status === 'confirming' && (
          <>
            <Loader2 className="mx-auto h-10 w-10 animate-spin" style={{ color: COLORS.accent }} />
            <h1 className="mt-4 text-[1.375rem] font-bold" style={{ color: COLORS.textPrimary }}>Confirming your payment…</h1>
          </>
        )}

        {status === 'paid' && (
          <>
            <CheckCircle2 className="mx-auto h-12 w-12" style={{ color: COLORS.good }} />
            <h1 className="mt-4 text-[1.375rem] font-bold" style={{ color: COLORS.textPrimary }}>Payment received — thank you!</h1>
            {purchase?.billing === 'monthly' ? (
              <p className="mt-3 text-[0.875rem] leading-relaxed" style={{ color: COLORS.textSecondary }}>
                You're subscribed to <strong style={{ color: COLORS.textPrimary }}>Fix it {purchase.packageName}</strong>: {purchase.tasks} tasks
                a month. Our team will contact you within 1 business day to start.
                {purchase.renewsAt ? ` It renews on ${new Date(purchase.renewsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : ' It renews monthly'}
                {' '}— you can cancel any time from the Tasks page. A receipt is on its way to your email.
              </p>
            ) : (
              <p className="mt-3 text-[0.875rem] leading-relaxed" style={{ color: COLORS.textSecondary }}>
                You bought the <strong style={{ color: COLORS.textPrimary }}>{purchase?.packageName}</strong> package
                {purchase?.tasks ? ` (${purchase.tasks} tasks)` : ''}. Our team will contact you within 1 business day
                to start fixing your tasks. A receipt is on its way to your email.
              </p>
            )}
          </>
        )}

        {status === 'processing' && (
          <>
            <Loader2 className="mx-auto h-10 w-10" style={{ color: COLORS.watch }} />
            <h1 className="mt-4 text-[1.375rem] font-bold" style={{ color: COLORS.textPrimary }}>Your payment is still processing</h1>
            <p className="mt-3 text-[0.875rem] leading-relaxed" style={{ color: COLORS.textSecondary }}>
              Stripe has not confirmed it yet. You don&rsquo;t need to pay again — our team is told as soon as it goes
              through, and will contact you within 1 business day.
            </p>
          </>
        )}

        {status === 'error' && (
          <>
            <AlertCircle className="mx-auto h-12 w-12" style={{ color: COLORS.fix }} />
            <h1 className="mt-4 text-[1.375rem] font-bold" style={{ color: COLORS.textPrimary }}>We couldn&rsquo;t confirm your payment</h1>
            <p className="mt-3 text-[0.875rem] leading-relaxed" style={{ color: COLORS.textSecondary }}>
              {error} If you were charged, don&rsquo;t pay again — contact support and we&rsquo;ll sort it out.
            </p>
          </>
        )}

        {status !== 'confirming' && (
          <div className="mt-6 flex items-center justify-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={backToTasks}
              className="px-6 py-2.5 rounded-full text-[0.875rem] font-bold text-white bg-[#E5484D] hover:bg-[#DC3E42] hover:-translate-y-px transition"
            >
              Back to Tasks
            </button>
            {status === 'paid' && (
              <button
                type="button"
                onClick={toDashboard}
                className="bb-btn-gray px-6 py-2.5 text-[0.875rem] font-bold"
                style={{ borderRadius: 50 }}
              >
                Go to Dashboard
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
