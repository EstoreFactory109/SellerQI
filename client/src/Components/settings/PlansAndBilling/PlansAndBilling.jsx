import React, { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { updatePackageType } from '../../../redux/slices/authSlice';
import { motion } from 'framer-motion';
import { 
  Check, 
  Crown, 
  Zap, 
  Users, 
  BarChart3, 
  Shield, 
  Star,
  CreditCard,
  Calendar,
  ArrowRight,
  Loader2,
  Sparkles,
  TrendingUp,
  Award,
  MessageCircle,
  Mail,
  X,
  Receipt,
  Download,
  ChevronDown,
  History,
  AlertTriangle
} from 'lucide-react';
import stripeService from '../../../services/stripeService';
import axiosInstance from '../../../config/axios.config';
import { detectCountry } from '../../../utils/countryDetection';
import IndiaBilling from './IndiaBilling';
import CancelSubscriptionModal from './CancelSubscription/CancelSubscriptionModal';
import FixItSubscriptionCard, { useFixItSubscriptions } from '../../Tasks/FixItSubscriptionCard.jsx';
import { SetHead } from '../SettingsUi.jsx';

export default function PlansAndBilling() {
  // Monthly Fix it subscriptions (Tasks page, one per package per marketplace) are billed apart
  // from the plan; every live one is shown here too.
  const { subscriptions: fixItSubscriptions, replace: replaceFixItSubscription } = useFixItSubscriptions();
  const liveFixItSubscriptions = fixItSubscriptions.filter((s) => s.live);
  // Country detection state
  const [country, setCountry] = useState(null);
  const [isDetectingCountry, setIsDetectingCountry] = useState(true);
  const [currentPlan, setCurrentPlan] = useState('LITE');
  const [subscriptionStatus, setSubscriptionStatus] = useState('active');
  const [loading, setLoading] = useState({});
  const [userSubscription, setUserSubscription] = useState(null);
  const [isTrialPeriod, setIsTrialPeriod] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelMessage, setCancelMessage] = useState('');
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [highlightCancelButton, setHighlightCancelButton] = useState(false);
  const cancelButtonRef = useRef(null);
  const [paymentHistory, setPaymentHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [visiblePayments, setVisiblePayments] = useState(5);
  const [freeTrialLoading, setFreeTrialLoading] = useState(false);
  const user = useSelector((state) => state.Auth.user);

  // Show "Try 7 days for Free" card for:
  // - LITE users who have never been served a trial
  // - Cancelled users (so they can start a new trial and resubscribe)
  // ===== PAYMENT DISABLED - free PRO for all users (no trial card) =====
  const showFreeTrialCard = false;
  // const showFreeTrialCard =
    // currentPlan === 'LITE' &&
    // (user?.servedTrial !== true || subscriptionStatus === 'cancelled');
  const dispatch = useDispatch();
  const navigate = useNavigate();

  // Auto-scroll to and briefly highlight the Cancel Subscription button when arriving via the
  // side-panel search's "Cancel Subscription" suggestion (?highlight=cancel-subscription).
  // Waits for country detection to settle first - IN users get swapped to <IndiaBilling />
  // (which owns the same highlight logic for its own button), so this must not consume the
  // query param on their behalf before that swap happens.
  useEffect(() => {
    if (isDetectingCountry || country === 'IN') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('highlight') !== 'cancel-subscription' || !cancelButtonRef.current) return;
    cancelButtonRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightCancelButton(true);
    params.delete('highlight');
    const newSearch = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${newSearch ? `?${newSearch}` : ''}`);
    const timer = setTimeout(() => setHighlightCancelButton(false), 2200);
    return () => clearTimeout(timer);
    // currentPlan gates whether the Billing Information section (and the button/ref) is even
    // rendered - it starts as 'LITE' until the subscription fetch resolves, so this must re-run
    // once that finishes, not just once on mount.
  }, [isDetectingCountry, country, currentPlan]);

  // Plan configurations with enhanced styling
  const plans = {
    LITE: {
      name: 'LITE',
      displayName: 'Free Plan',
      price: 0,
      currency: 'USD',
      icon: Star,
      description: 'Perfect for getting started',
      tagline: 'Start your journey',
      features: [
        'Basic product analysis'
      ],
      limitations: [
        'No download reports',
        'No fix recommendations',
        'Cannot track multiple products',
        'No priority support'
      ]
    },
    PRO: {
      name: 'PRO',
      displayName: 'Pro',
      price: 10,
      currency: 'USD',
      icon: Crown,
      description: 'Everything you need to scale',
      tagline: 'Most Popular Choice',
      popular: true,
      features: [
        'Unlimited product analyses',
        'Download detailed reports',
        'AI-powered fix recommendations',
        'Track unlimited products',
        'Priority support',
        'Advanced analytics'
      ],
      limitations: []
    },
    AGENCY: {
      name: 'AGENCY',
      displayName: 'Agency',
      price: 49,
      currency: 'USD',
      icon: Users,
      description: 'For agencies and enterprises',
      tagline: 'Scale without limits',
      features: [
        'Everything in Pro',
        'Client management',
        'White-label reports',
        'Bulk operations',
        'Dedicated support'
      ],
      limitations: []
    }
  };

  // Detect country on mount
  useEffect(() => {
    const getCountry = async () => {
      try {
        const detectedCountry = await detectCountry();
        setCountry(detectedCountry);
      } catch (error) {
        console.error('Error detecting country:', error);
        setCountry('US'); // Default to US if detection fails
      } finally {
        setIsDetectingCountry(false);
      }
    };
    getCountry();
  }, []);

  useEffect(() => {
    fetchUserSubscription();
    fetchPaymentHistory();
  }, []);

  const fetchUserSubscription = async () => {
    try {
      // Get user details to check packageType
      if (user) {
        const userIsInTrial = user.isInTrialPeriod || false;
        setIsTrialPeriod(userIsInTrial);
        
        // Only set currentPlan to PRO if not in trial period
        // If in trial, treat as LITE for display purposes
        if (user.packageType === 'PRO' && !userIsInTrial) {
          setCurrentPlan('PRO');
        } else if (user.packageType === 'AGENCY') {
          setCurrentPlan('AGENCY');
        } else {
          // If in trial or packageType is LITE, set to LITE
          setCurrentPlan('LITE');
        }
        setSubscriptionStatus(user.subscriptionStatus || 'active');
      }

      // Try to get detailed subscription info
      try {
        const subscription = await stripeService.getSubscription();
        setUserSubscription(subscription);
      } catch (error) {
        // If no subscription exists, user is on LITE plan
      }
    } catch (error) {
      console.error('Error fetching subscription:', error);
    }
  };

  const handleUpgrade = async (planType) => {
    if (planType === currentPlan) return;

    setLoading(prev => ({ ...prev, [planType]: true }));

    try {
      // ===== PAYMENT DISABLED - free PRO for all users =====
      alert('All plans are free right now - your account already has full PRO access.');
      // if (planType === 'LITE') {
        // // Downgrade to LITE (would need cancellation logic)
        // alert('To downgrade to LITE, please contact support.');
      // } else {
        // // Store current plan for post-payment redirect logic
        // localStorage.setItem('previousPlan', currentPlan);
      //
        // // Upgrade to PRO or AGENCY
        // await stripeService.createCheckoutSession(planType);
      // }
    } catch (error) {
      console.error('Error during upgrade:', error);
      alert('Failed to process upgrade. Please try again.');
    } finally {
      setTimeout(() => {
        setLoading(prev => ({ ...prev, [planType]: false }));
      }, 1000);
    }
  };

  const handleStartFreeTrial = async () => {
    setFreeTrialLoading(true);
    try {
      // ===== PAYMENT DISABLED - free PRO for all users =====
      alert('No trial needed - your account already has full PRO access.');
      // localStorage.setItem('previousPlan', currentPlan);
      // await stripeService.createCheckoutSession('PRO', null, 7);
    } catch (error) {
      console.error('Error starting free trial:', error);
      alert(error.response?.data?.message || 'Failed to start free trial. Please try again.');
    } finally {
      setFreeTrialLoading(false);
    }
  };

  // Called by CancelSubscriptionModal's "Confirm Cancellation" step (every reason except
  // "Hard to Use / Couldn't Set Up", which never reaches this - see handleRequestOnboardingHelp).
  const handleConfirmCancelWithReason = async (reason, feedback, wantsProductUpdates) => {
    setCancelling(true);
    setCancelMessage('');

    try {
      // Cancel subscription immediately, passing the reason/feedback through for the
      // best-effort admin notification email (server/controllers/payments/StripeController.js)
      const result = await stripeService.cancelSubscription(false, { reason, feedback, wantsProductUpdates });

      // Check the correct response structure - result.data.success instead of result.success
      if (result.data && result.data.success) {
        // Update Redux state immediately
        dispatch(updatePackageType({
          packageType: 'LITE',
          subscriptionStatus: 'cancelled',
          isInTrialPeriod: false,
          trialEndsDate: null
        }));

        // Update local state immediately
        setCurrentPlan('LITE');
        setSubscriptionStatus('cancelled');
        setUserSubscription(null);

        // Show success message
        setCancelMessage('Subscription cancelled successfully! You have been downgraded to the LITE plan.');

        // Refresh payment history in case cancellation creates a record
        setTimeout(() => {
          fetchPaymentHistory();
        }, 1000);

        return { success: true };
      }

      // Handle case where API call succeeded but cancellation failed
      return { success: false, message: 'Failed to cancel subscription. Please try again or contact support.' };
    } catch (error) {
      console.error('Error cancelling subscription:', error);
      const errorMessage = error.response?.data?.message || error.message || 'Failed to cancel subscription. Please try again or contact support.';
      return { success: false, message: errorMessage };
    } finally {
      setCancelling(false);
    }
  };

  // Retention path for "Hard to Use / Couldn't Set Up" - never cancels anything. Reuses the
  // existing Support ticket endpoint (POST /app/support) instead of a new one, so the request
  // is a normal, already-monitored support ticket for the team to follow up on.
  const handleRequestOnboardingHelp = async () => {
    const marketplace = user?.sellerCentral?.sellerAccount?.[0]?.country;
    await axiosInstance.post('/app/support', {
      email: user?.email,
      name: `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || 'Unknown',
      subject: 'Onboarding help requested (cancellation flow)',
      message: `User selected "Hard to Use / Couldn't Set Up" during subscription cancellation and booked an onboarding call.\nPlan: ${currentPlan}\nMarketplace: ${marketplace || 'Not connected'}\nPhone: ${user?.phone || 'Not provided'}\nOrganization: ${user?.agencyName || 'N/A'}`,
      topic: 'Onboarding',
    });
  };

  const fetchPaymentHistory = async () => {
    setLoadingHistory(true);
    try {
      const history = await stripeService.getPaymentHistory();
      
      // Deduplicate by sessionId or stripePaymentIntentId (safety measure)
      const uniqueHistory = history.filter((payment, index, self) => 
        index === self.findIndex(p => 
          (payment.sessionId && p.sessionId === payment.sessionId) ||
          (payment.stripePaymentIntentId && p.stripePaymentIntentId === payment.stripePaymentIntentId)
        )
      );
      
      // Sort by most recent first
      const sortedHistory = uniqueHistory.sort((a, b) => new Date(b.paymentDate) - new Date(a.paymentDate));
      setPaymentHistory(sortedHistory);
    } catch (error) {
      console.error('Error fetching payment history:', error);
      setPaymentHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleShowMore = () => {
    setVisiblePayments(prev => prev + 5);
  };

  const formatDate = (dateString) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const formatAmount = (amount, currency = 'USD') => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase()
    }).format(amount / 100); // Stripe amounts are in cents
  };

  const getStatusColor = (status) => {
    switch (status?.toLowerCase()) {
      case 'succeeded':
      case 'paid':
        return 'bbs-pill is-success';
      case 'pending':
        return 'bbs-pill is-amber';
      case 'failed':
        return 'bbs-pill is-error';
      default:
        return 'bbs-pill';
    }
  };

  // Only show PRO as current plan if not in trial period
  // If in trial, don't show PRO as current plan
  const isCurrentPlan = (plan) => {
    // Double check: if user is in trial, never show PRO as current plan
    if (plan === 'PRO' && (isTrialPeriod || user?.isInTrialPeriod)) {
      return false;
    }
    // Check if plan matches currentPlan
    if (plan !== currentPlan) return false;
    return true;
  };
  const canUpgrade = (plan) => {
    const planOrder = { LITE: 0, PRO: 1, AGENCY: 2 };
    return planOrder[plan] > planOrder[currentPlan];
  };
  const isTrialingSubscription = isTrialPeriod || subscriptionStatus === 'trialing' || userSubscription?.status === 'trialing';
  const hasCancellableSubscription = currentPlan !== 'LITE' || isTrialingSubscription;
  const billingPlanKey = isTrialingSubscription ? 'PRO' : currentPlan;

  // Download one payment's invoice (direct link if we have one, otherwise ask Stripe / Razorpay for it)
  const downloadInvoice = async (payment) => {
    try {
      if (payment.invoicePdf || payment.invoiceUrl) {
        // Direct download if URL is already available
        window.open(payment.invoicePdf || payment.invoiceUrl, '_blank');
      } else if (payment.stripePaymentIntentId) {
        // Fetch invoice URL from Stripe
        await stripeService.downloadInvoice(payment.stripePaymentIntentId);
      } else if (payment.razorpayPaymentId) {
        // Fetch invoice URL from Razorpay
        const razorpayService = (await import('../../../services/razorpayService')).default;
        await razorpayService.downloadInvoice(payment.razorpayPaymentId);
      } else if (payment.sessionId) {
        // Try to get invoice using session ID (for Stripe)
        await stripeService.downloadInvoice(payment.sessionId);
      } else {
        alert('Invoice information not available for this payment. Please contact support.');
      }
    } catch (error) {
      console.error('Error downloading invoice:', error);
      alert('Failed to download invoice. Please try again or contact support.');
    }
  };

  const downloadAllInvoices = async () => {
    try {
      // Download all available invoices
      const downloadPromises = paymentHistory
        .filter(p => p.invoiceUrl || p.invoicePdf || p.stripePaymentIntentId || p.razorpayPaymentId)
        .map(async (payment) => {
          try {
            if (payment.invoicePdf || payment.invoiceUrl) {
              window.open(payment.invoicePdf || payment.invoiceUrl, '_blank');
            } else if (payment.stripePaymentIntentId) {
              await stripeService.downloadInvoice(payment.stripePaymentIntentId);
            } else if (payment.razorpayPaymentId) {
              const razorpayService = (await import('../../../services/razorpayService')).default;
              await razorpayService.downloadInvoice(payment.razorpayPaymentId);
            }
          } catch (error) {
            console.error(`Error downloading invoice for payment ${payment.sessionId}:`, error);
          }
        });

      // Open invoices with slight delay to avoid popup blockers
      for (let i = 0; i < downloadPromises.length; i++) {
        await downloadPromises[i];
        if (i < downloadPromises.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 500)); // 500ms delay between downloads
        }
      }
    } catch (error) {
      console.error('Error downloading payment history:', error);
      alert('Some invoices could not be downloaded. Please try downloading them individually.');
    }
  };

  // Show loading spinner while detecting country
  if (isDetectingCountry) {
    return (
      <div className="bbs-loading" style={{ minHeight: '50vh' }}>
        <Loader2 className="w-8 h-8 animate-spin text-[#F2686C]" />
        <p className="m-0">Loading billing information...</p>
      </div>
    );
  }

  // Render India billing component for Indian users
  if (country === 'IN') {
    return <IndiaBilling />;
  }

  // Default billing page for other countries (Stripe)
  return (
    <div>
      {liveFixItSubscriptions.length > 0 && (
        <div className="max-w-5xl mx-auto px-4 pt-4">
          {liveFixItSubscriptions.map((sub) => (
            <FixItSubscriptionCard key={sub.id} subscription={sub} onChange={replaceFixItSubscription} />
          ))}
        </div>
      )}
      {/* Cancel Success/Error Message */}
      {cancelMessage && (
        <motion.div 
          initial={{ opacity: 0, y: -50 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -50 }}
          className={`fixed top-4 left-1/2 transform -translate-x-1/2 z-50 max-w-md w-full mx-4 p-4 rounded-xl shadow-xl ${
            cancelMessage.includes('successfully') 
              ? 'bg-[#12B76A] text-white' 
              : 'bg-[#E5484D] text-white'
          }`}
        >
          <div className="flex items-center space-x-3">
            {cancelMessage.includes('successfully') ? (
              <Check className="w-5 h-5 flex-shrink-0" />
            ) : (
              <X className="w-5 h-5 flex-shrink-0" />
            )}
            <p className="text-sm font-medium">{cancelMessage}</p>
            <button 
              onClick={() => setCancelMessage('')}
              className="ml-auto hover:opacity-80"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </motion.div>
      )}

      {/* Payment Failed Warning Banner */}
      {subscriptionStatus === 'past_due' && currentPlan !== 'LITE' && (
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="max-w-[73.5rem] mx-auto px-3 pt-4"
        >
          <div className="bbs-banner is-red">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center space-x-3">
                <div className="bbs-icon-chip">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <p className="m-0 font-bold text-[1rem] text-[#F8FAFC]">Payment Failed</p>
                  <p className="m-0 text-[0.8125rem] text-[#D5DAE1]">
                    Your last payment was unsuccessful. Please update your payment method to avoid losing access to Pro features.
                  </p>
                </div>
              </div>
              <button
                onClick={() => handleUpgrade('PRO')}
                className="bbs-btn bbs-btn-primary flex-shrink-0"
              >
                <CreditCard className="w-4 h-4" />
                <span>Update Payment</span>
              </button>
            </div>
          </div>
        </motion.div>
      )}

      {/* Cancellation flow: reason capture -> per-reason sub-flow / retention offer -> success or paused */}
      <CancelSubscriptionModal
        isOpen={showCancelConfirm}
        onClose={() => setShowCancelConfirm(false)}
        user={user}
        onConfirmCancel={handleConfirmCancelWithReason}
        onRequestOnboardingHelp={handleRequestOnboardingHelp}
        onReturnToDashboard={() => {
          setShowCancelConfirm(false);
          navigate('/seller-central-checker/dashboard');
        }}
      />

      {/* Header Section */}
      <div className="px-3 pt-4">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
          className="bbs-hero max-w-6xl mx-auto"
        >
          <div className="bbs-hero-pill">
            <Sparkles className="w-4 h-4" />
            <span>Plans & Billing Management</span>
          </div>
          <h1 data-keep-title className="bbs-hero-title">
            Choose Your Perfect Plan
          </h1>
          <p className="bbs-hero-sub">
            Unlock powerful insights and scale your Amazon business with our comprehensive analytics platform
          </p>
        </motion.div>
      </div>
              
      <div className="max-w-[73.5rem] mx-auto px-3 pt-8 pb-8">
        {/* Plans Grid */}
        <motion.div 
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.2 }}
          className="bbs-section"
        >
          <div className="text-center mb-5">
            <h2 className="bbs-section-title" style={{ fontSize: '1.375rem' }}>Upgrade Your Experience</h2>
            <p className="bbs-section-sub" style={{ marginBottom: 0 }}>Choose the plan that fits your business needs</p>
          </div>

          {/* Try 7 days for Free card - visible only for LITE users who have not been served a trial */}
          {showFreeTrialCard && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.2 }}
              className="mb-8 max-w-5xl mx-auto"
            >
              <div className="bbs-banner is-amber">
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
                  <div className="flex items-center gap-3 flex-1">
                    <div className="bbs-icon-chip is-amber" style={{ width: 44, height: 44 }}>
                      <Zap className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-[1.125rem] font-bold text-[#F8FAFC] mb-1 mt-0">Try 7 days for Free</h3>
                      <p className="m-0 text-[0.875rem] text-[#9AA4B2]">Start your PRO trial. No charge until trial ends. Cancel anytime.</p>
                    </div>
                  </div>
                  <button
                    onClick={handleStartFreeTrial}
                    disabled={freeTrialLoading}
                    className="bbs-btn bbs-btn-amber w-full sm:w-auto flex-shrink-0"
                  >
                    {freeTrialLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        <span>Start Free Trial</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 max-w-4xl mx-auto">
            {Object.entries(plans)
              .filter(([planKey]) => planKey !== 'LITE')
              .map(([planKey, plan], index) => (
              <motion.div
                key={planKey}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.3 + index * 0.1 }}
                className="h-full"
              >
                {/* Plan Card */}
                <div className={`bbs-plan h-full flex flex-col ${plan.popular ? 'is-featured' : ''}`}>
                    {/* Plan Header */}
                    <div className="text-center mb-4">
                      <div className="bbs-plan-icon">
                        <plan.icon className="w-6 h-6" />
                      </div>

                      <h3 className="bbs-plan-name">{plan.displayName}</h3>
                      <p className="bbs-plan-desc">{plan.description}</p>
                      
                      <div className="mb-1">
                        <span className="bbs-plan-price">${plan.price}</span>
                        {plan.price > 0 && <span className="bbs-plan-interval">/month</span>}
                      </div>

                      {plan.price === 0 && (
                        <div className="bbs-pill is-success">
                          <Sparkles className="w-3 h-3" />
                          <span>Forever Free</span>
                        </div>
                      )}
                    </div>

                    {/* Features List */}
                    <div className="mb-4 flex-1">
                      {plan.features.map((feature, index) => (
                        <div key={index} className="bbs-plan-feature">
                          <Check className="w-4 h-4 bbs-plan-check" />
                          <span>{feature}</span>
                        </div>
                      ))}
                      
                      {/* Show limitations for LITE plan */}
                      {plan.limitations && plan.limitations.length > 0 && (
                        <>
                          {plan.limitations.map((limitation, index) => (
                            <div key={`limitation-${index}`} className="bbs-plan-feature opacity-60">
                              <X className="w-4 h-4 flex-shrink-0 mt-0.5 text-[#F2686C]" />
                              <span className="text-[#6F7887] line-through">{limitation}</span>
                            </div>
                          ))}
                        </>
                      )}
                    </div>

                    {/* Action Button */}
                    {planKey === 'AGENCY' ? (
                      /* Contact Us Button for Agency */
                      <button
                        onClick={() => navigate('/seller-central-checker/settings?tab=support')}
                        className="bbs-btn bbs-btn-primary w-full"
                        style={{ padding: '9.9px 14.4px', fontSize: '0.875rem' }}
                      >
                        <Mail className="w-4 h-4" />
                        <span>Let's Talk</span>
                      </button>
                    ) : (
                      /* Regular Upgrade Button for PRO */
                      <button
                        onClick={() => handleUpgrade(planKey)}
                        disabled={isCurrentPlan(planKey) || loading[planKey]}
                        className={`bbs-btn w-full ${
                          isCurrentPlan(planKey)
                            ? 'bg-[#12B76A]/10 text-[#12B76A] border-[#12B76A]/40 !opacity-100'
                            : canUpgrade(planKey)
                            ? 'bbs-btn-primary'
                            : 'bbs-btn-gray'
                        }`}
                        style={{ padding: '9.9px 14.4px', fontSize: '0.875rem' }}
                      >
                        {loading[planKey] ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : isCurrentPlan(planKey) ? (
                          <>
                            <Award className="w-4 h-4" />
                            <span>Current Plan</span>
                          </>
                        ) : canUpgrade(planKey) ? (
                          <>
                            <span>Upgrade to {plan.displayName}</span>
                            <TrendingUp className="w-4 h-4" />
                          </>
                        ) : (
                          <span>Contact Sales</span>
                        )}
                      </button>
                    )}
                </div>
              </motion.div>
            ))}
          </div>
        </motion.div>

        {/* Billing Information */}
        {hasCancellableSubscription && (
          <motion.div 
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.4 }}
            className="bbs-section"
          >
            <div className="bbs-card">
              <SetHead
                title="Billing Information"
                subtitle="Your plan, next payment and payment status."
                right={(
                  /* Cancel Subscription Button */
                  <div
                    ref={cancelButtonRef}
                    className={`relative group rounded-lg transition-shadow duration-300 ${
                      highlightCancelButton ? 'ring-4 ring-[#E5484D]/70 ring-offset-4 ring-offset-[#151922] animate-pulse' : ''
                    }`}
                  >
                    <button
                      onClick={() => setShowCancelConfirm(true)}
                      disabled={cancelling}
                      className="bbs-btn bbs-btn-primary"
                    >
                      {cancelling ? (
                        <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                      ) : (
                        <X className="w-4 h-4" />
                      )}
                      <span className="whitespace-nowrap">
                        {cancelling ? 'Cancelling...' : 'Cancel Subscription'}
                      </span>
                    </button>

                    {/* Tooltip */}
                    <div className="absolute bottom-full right-0 mb-3 px-3 py-2 bg-[#242A35] border border-[#3A4352] text-[#F8FAFC] text-[0.75rem] rounded-lg opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none whitespace-nowrap">
                      This will immediately downgrade you to LITE plan
                    </div>
                  </div>
                )}
              />

              <div className="bbs-body">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bbs-box">
                    <div className="flex items-center gap-3">
                      <div className="bbs-icon-chip is-info">
                        <Calendar className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="bbs-meta-label">
                          {isTrialingSubscription ? 'Trial Ends' : 'Next Billing Date'}
                        </span>
                        <span className="bbs-meta-value" style={{ fontSize: '0.875rem' }}>
                          {userSubscription?.nextBillingDate 
                            ? new Date(userSubscription.nextBillingDate).toLocaleDateString('en-US', {
                                year: 'numeric',
                                month: 'long',
                                day: 'numeric'
                              })
                            : (() => {
                                // Calculate next billing date (30 days from now if no subscription data)
                                const nextMonth = new Date();
                                nextMonth.setMonth(nextMonth.getMonth() + 1);
                                return nextMonth.toLocaleDateString('en-US', {
                                  year: 'numeric',
                                  month: 'long',
                                  day: 'numeric'
                                });
                              })()
                          }
                        </span>
                      </div>
                    </div>
                  </div>
                  
                  <div className="bbs-box">
                    <div className="flex items-center gap-3">
                      <div className="bbs-icon-chip is-green">
                        <Shield className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="bbs-meta-label">Payment Status</span>
                        <div className="flex items-center gap-2">
                          <div className={`w-2.5 h-2.5 rounded-full ${
                            userSubscription?.paymentStatus === 'paid' ? 'bg-[#12B76A]' : 'bg-[#2E90FA]'
                          }`}></div>
                          <span className={`bbs-meta-value ${
                            userSubscription?.paymentStatus === 'paid' ? '!text-[#12B76A]' : '!text-[#2E90FA]'
                          }`} style={{ fontSize: '0.875rem' }}>
                            {isTrialingSubscription ? 'TRIALING' : (userSubscription?.paymentStatus?.toUpperCase() || 'ACTIVE')}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="bbs-box">
                    <div className="flex items-center gap-3">
                      <div className="bbs-icon-chip">
                        <CreditCard className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="bbs-meta-label">Current Plan</span>
                        <span className="bbs-meta-value" style={{ fontSize: '0.875rem' }}>
                          {plans[billingPlanKey].displayName}
                        </span>
                        <span className="text-[0.75rem] text-[#9AA4B2]">
                          ${plans[billingPlanKey].price}/month
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {/* Payment History Section */}
        <motion.div 
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.5 }}
          className="bbs-section"
        >
          <div className="bbs-card">
            <SetHead
              title="Payment History"
              subtitle="Invoices for every payment on this account."
              right={(
                /* Download all history button */
                <button
                  className="bbs-btn bbs-btn-gray"
                  onClick={downloadAllInvoices}
                >
                  <Download className="w-4 h-4" />
                  <span>Download All</span>
                </button>
              )}
            />

            <div className="bbs-body">
            {loadingHistory ? (
              <div className="bbs-loading">
                <Loader2 className="w-5 h-5 animate-spin text-[#F2686C]" />
                <span>Loading payment history...</span>
              </div>
            ) : paymentHistory.length === 0 ? (
              <div className="bbs-empty">
                <History className="w-7 h-7 text-[#6F7887] mx-auto" />
                <h4 className="bbs-empty-title" style={{ fontSize: '1rem' }}>No Payment History</h4>
                <p className="bbs-empty-text">You haven't made any payments yet. Payment history will appear here once you upgrade to a paid plan.</p>
              </div>
            ) : (
              <div>
                <div className="bbs-list-wrap">
                {paymentHistory.slice(0, visiblePayments).map((payment, index) => (
                  <motion.div
                    key={payment.stripePaymentIntentId || payment.sessionId || payment.paymentId || `payment-${index}`}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: index * 0.1 }}
                    className="bbs-hist-row"
                  >
                    <div className="bbs-icon-chip">
                      <Receipt className="w-5 h-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="bbs-hist-title">
                        Subscription Payment
                      </div>
                      <div className="bbs-hist-date">
                        {formatDate(payment.paymentDate)}
                      </div>
                      {payment.stripePaymentIntentId && (
                        <div className="text-[0.75rem] text-[#6F7887] mt-0.5">
                          ID: {payment.stripePaymentIntentId.slice(-8)}
                        </div>
                      )}
                    </div>

                    <div className="text-right flex items-center gap-4">
                      <div>
                        <div className="text-[1rem] font-bold text-[#F8FAFC] mb-1">
                          {formatAmount(payment.amount, payment.currency)}
                        </div>
                        <span className={getStatusColor(payment.status)}>
                          {payment.status?.charAt(0).toUpperCase() + payment.status?.slice(1) || 'Unknown'}
                        </span>
                      </div>
                      {/* Download Invoice Button - Always show for all payments */}
                      <button
                        onClick={() => downloadInvoice(payment)}
                        className="bbs-btn bbs-btn-outline bbs-btn-sm"
                        title="Download Invoice"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Invoice</span>
                      </button>
                    </div>
                  </motion.div>
                ))}
                </div>

                {/* Show More Button */}
                {visiblePayments < paymentHistory.length && (
                  <div className="text-center pt-4">
                    <button
                      onClick={handleShowMore}
                      className="bbs-btn bbs-btn-gray"
                    >
                      <span>Show More Payments</span>
                      <ChevronDown className="w-4 h-4" />
                    </button>
                    <p className="text-[0.8125rem] text-[#9AA4B2] mt-2 mb-0">
                      Showing {visiblePayments} of {paymentHistory.length} payments
                    </p>
                  </div>
                )}

                {/* Show less option when showing more than 5 */}
                {visiblePayments > 5 && visiblePayments >= paymentHistory.length && (
                  <div className="text-center pt-3">
                    <button
                      onClick={() => setVisiblePayments(5)}
                      className="bbs-btn-link"
                      style={{ fontSize: '0.8125rem' }}
                    >
                      Show Less
                    </button>
                  </div>
                )}
              </div>
            )}
            </div>
          </div>
        </motion.div>

        {/* Support Section */}
        <motion.div 
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.7 }}
          className="text-center"
        >
          <div className="pt-8 pb-4 px-4" style={{ borderTop: '1px dashed #3A4352' }}>
            <div className="max-w-2xl mx-auto">
              <div className="bbs-icon-chip mx-auto mb-3" style={{ width: 48, height: 48 }}>
                <MessageCircle className="w-6 h-6" />
              </div>
              
              <h3 className="bbs-section-title" style={{ fontSize: '1.375rem' }}>Need Help with Your Plan?</h3>
              <p className="bbs-section-sub" style={{ maxWidth: 468, margin: '0 auto 14.4px' }}>
                Our dedicated support team is here to help you choose the right plan and answer any billing questions.
              </p>
              
              <button 
                onClick={() => navigate('/seller-central-checker/settings?tab=support')}
                className="bbs-btn bbs-btn-primary"
                style={{ padding: '9.9px 21.6px', fontSize: '0.875rem' }}
              >
                <MessageCircle className="w-4 h-4" />
                <span>Contact Support</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
} 
