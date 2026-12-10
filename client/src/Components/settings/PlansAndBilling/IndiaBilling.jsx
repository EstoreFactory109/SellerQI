import React, { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { updatePackageType } from '../../../redux/slices/authSlice';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Check, 
  Crown, 
  Users, 
  Star,
  Zap,
  CreditCard,
  Calendar,
  ArrowRight,
  Loader2,
  Sparkles,
  TrendingUp,
  Award,
  MessageCircle,
  X,
  Receipt,
  Download,
  ChevronDown,
  History,
  Shield,
  Mail,
  AlertTriangle
} from 'lucide-react';
import stripeService from '../../../services/stripeService';
import axiosInstance from '../../../config/axios.config';
import CancelSubscriptionModal from './CancelSubscription/CancelSubscriptionModal';
import { SetHead } from '../SettingsUi.jsx';

export default function IndiaBilling() {
  const [currentPlan, setCurrentPlan] = useState('LITE');
  const [subscriptionStatus, setSubscriptionStatus] = useState('active');
  const [loading, setLoading] = useState({});
  const [userSubscription, setUserSubscription] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelMessage, setCancelMessage] = useState('');
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [highlightCancelButton, setHighlightCancelButton] = useState(false);
  const cancelButtonRef = useRef(null);
  const [paymentHistory, setPaymentHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [visiblePayments, setVisiblePayments] = useState(5);
  const [isTrialPeriod, setIsTrialPeriod] = useState(false);
  const [loadingInvoice, setLoadingInvoice] = useState({}); // Track loading state per payment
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
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('highlight') !== 'cancel-subscription' || !cancelButtonRef.current) return;
    cancelButtonRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightCancelButton(true);
    params.delete('highlight');
    const newSearch = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${newSearch ? `?${newSearch}` : ''}`);
    const timer = setTimeout(() => setHighlightCancelButton(false), 2200);
    return () => clearTimeout(timer);
    // The Billing Information section (and the button/ref) only renders once currentPlan/
    // isTrialPeriod resolve from their initial defaults after the subscription fetch completes,
    // so this must re-run then, not just once on mount.
  }, [currentPlan, isTrialPeriod]);

  // India-specific plan configurations
  const plans = {
    LITE: {
      name: 'LITE',
      displayName: 'Free Plan',
      price: 0,
      displayPrice: '$0',
      currency: 'USD',
      icon: Star,
      color: 'emerald',
      gradient: 'from-emerald-400 via-emerald-500 to-emerald-600',
      bgGradient: 'from-emerald-50 to-emerald-100',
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
      displayPrice: '$10',
      currency: 'USD',
      icon: Crown,
      color: 'indigo',
      gradient: 'from-indigo-500 via-purple-500 to-purple-600',
      bgGradient: 'from-indigo-50 to-purple-100',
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
      price: null,
      displayPrice: 'Custom',
      currency: 'USD',
      icon: Users,
      color: 'purple',
      gradient: 'from-purple-500 via-violet-500 to-indigo-600',
      bgGradient: 'from-purple-50 to-violet-100',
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

  useEffect(() => {
    fetchUserSubscription();
    fetchPaymentHistory();
  }, []);

  // Watch for changes in Redux user state and update local state
  useEffect(() => {
    if (user) {
      const userIsInTrial = user.isInTrialPeriod || false;
      setIsTrialPeriod(userIsInTrial);
      
      // Only set currentPlan to PRO if not in trial period
      if (user.packageType === 'PRO' && !userIsInTrial) {
        setCurrentPlan('PRO');
      } else if (user.packageType === 'AGENCY') {
        setCurrentPlan('AGENCY');
      } else {
        setCurrentPlan('LITE');
      }
      setSubscriptionStatus(user.subscriptionStatus || 'active');
    }
  }, [user]);

  const fetchUserSubscription = async () => {
    try {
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

      // Try to get detailed subscription info from Stripe
      try {
        const subscription = await stripeService.getSubscription();
        setUserSubscription(subscription);
      } catch (error) {
      }
    } catch (error) {
      console.error('Error fetching subscription:', error);
    }
  };

  const handleUpgrade = async (planType) => {
    if (planType === currentPlan && !isTrialPeriod) return;

    setLoading(prev => ({ ...prev, [planType]: true }));

    try {
      if (planType === 'LITE') {
        alert('To downgrade to LITE, please cancel your subscription.');
      } else if (planType === 'PRO') {
        // ===== PAYMENT DISABLED - free PRO for all users =====
        alert('All plans are free right now - your account already has full PRO access.');
        setLoading(prev => ({ ...prev, [planType]: false }));
        // // Use Stripe with INR pricing for India
        // await stripeService.createCheckoutSession('PRO', null, null, 'inr');
      } else if (planType === 'AGENCY') {
        // Navigate to support page
        navigate('/seller-central-checker/settings?tab=support');
        setLoading(prev => ({ ...prev, [planType]: false }));
      }
    } catch (error) {
      console.error('Error during upgrade:', error);
      alert('Failed to process upgrade. Please try again.');
      setLoading(prev => ({ ...prev, [planType]: false }));
    }
  };

  const handleStartFreeTrial = async () => {
    setFreeTrialLoading(true);
    try {
      // ===== PAYMENT DISABLED - free PRO for all users =====
      alert('No trial needed - your account already has full PRO access.');
      setFreeTrialLoading(false);
      // await stripeService.createCheckoutSession('PRO', null, 7, 'inr');
    } catch (error) {
      console.error('Error starting free trial:', error);
      const errorMsg = error.response?.data?.message || error.message || 'Failed to start free trial. Please try again.';
      alert(errorMsg);
      setFreeTrialLoading(false);
    }
  };

  // Called by CancelSubscriptionModal's "Confirm Cancellation" step (every reason except
  // "Hard to Use / Couldn't Set Up", which never reaches this - see handleRequestOnboardingHelp).
  const handleConfirmCancelWithReason = async (reason, feedback, wantsProductUpdates) => {
    setCancelling(true);
    setCancelMessage('');

    try {
      // Preserves this page's existing cancelAtPeriodEnd=true default, just passes the
      // reason/feedback through for the best-effort admin notification email
      const result = await stripeService.cancelSubscription(true, { reason, feedback, wantsProductUpdates });

      if (result.statusCode === 200 || result.data?.success) {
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

        setCancelMessage('Subscription cancelled successfully! You have been downgraded to the LITE plan.');

        setTimeout(() => {
          fetchPaymentHistory();
        }, 1000);

        return { success: true };
      }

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
  // existing Support ticket endpoint (POST /app/support) instead of a new one.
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
      
      // Deduplicate by stripePaymentIntentId, stripeInvoiceId, or sessionId
      const uniqueHistory = history.filter((payment, index, self) => 
        index === self.findIndex(p => 
          (payment.stripePaymentIntentId && p.stripePaymentIntentId === payment.stripePaymentIntentId) ||
          (payment.stripeInvoiceId && p.stripeInvoiceId === payment.stripeInvoiceId) ||
          (payment.sessionId && p.sessionId === payment.sessionId)
        )
      );
      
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
    return new Date(dateString).toLocaleDateString('en-IN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const formatAmount = (amount, currency = 'INR') => {
    // Stripe amounts are stored in smallest unit (paise for INR, cents for USD)
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency.toUpperCase()
    }).format(amount / 100);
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

  const isCurrentPlan = (plan) => plan === currentPlan && !isTrialPeriod;
  const canUpgrade = (plan) => {
    if (isTrialPeriod && plan === 'PRO') return true;
    const planOrder = { LITE: 0, PRO: 1, AGENCY: 2 };
    return planOrder[plan] > planOrder[currentPlan];
  };
  const isTrialingSubscription = isTrialPeriod || subscriptionStatus === 'trialing' || userSubscription?.status === 'trialing';
  const hasCancellableSubscription = currentPlan === 'PRO' || isTrialingSubscription;
  const billingPlanKey = isTrialingSubscription ? 'PRO' : currentPlan;

  return (
    <div>
      {/* Cancel Success/Error Message */}
      <AnimatePresence>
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
      </AnimatePresence>

      {/* Payment Failed Warning Banner */}
      <AnimatePresence>
        {subscriptionStatus === 'past_due' && currentPlan !== 'LITE' && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="max-w-6xl mx-auto px-3 pt-4"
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
      </AnimatePresence>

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

      {/* Hero Section - Matching IndiaPricing Style */}
      <section className="px-3 pt-4">
        <div className="bbs-hero max-w-6xl mx-auto">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
          >
            {/* SellerQI Logo */}
            <motion.div
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.5, delay: 0.1 }}
              className="mb-4"
            >
              <div className="bg-white/95 rounded-[10px] px-4 py-2 inline-block">
                <img 
                  src="https://res.cloudinary.com/ddoa960le/image/upload/v1752478546/Seller_QI_Logo___V1_1_t9s3kh.png" 
                  alt="SellerQI Logo" 
                  className="h-8 w-auto mx-auto"
                />
              </div>
            </motion.div>
            
            <div className="bbs-hero-pill">
              🇮🇳 Plans & Billing - India
            </div>
            <h1 data-keep-title className="bbs-hero-title">
              Manage Your Plan & Billing
            </h1>
            <p className="bbs-hero-sub" style={{ marginBottom: 14.4 }}>
              {isTrialPeriod 
                ? 'Your free trial is active. Upgrade to continue enjoying all features after the trial ends.'
                : `Current Plan: ${plans[currentPlan]?.displayName || currentPlan} - Manage your subscription and view payment history`
              }
            </p>
            
            {/* Current Plan Badge */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.2 }}
              className="bbs-hero-pill"
              style={{ marginBottom: 0, padding: '5.4px 14.4px', fontSize: '0.875rem' }}
            >
              <Crown className="w-4 h-4" />
              <span className="font-semibold">
                {plans[currentPlan]?.displayName || currentPlan}
                {isTrialPeriod && ' (Free Trial)'}
              </span>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* Plans Section */}
      <section className="px-3 pt-8">
        <div className="max-w-6xl mx-auto">
          <motion.div 
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.2 }}
            className="mb-8"
          >
            <div className="text-center mb-8">
              <motion.h2
                initial={{ opacity: 0, y: 20 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5 }}
                className="bbs-section-title"
                style={{ fontSize: '1.375rem' }}
              >
                {isTrialPeriod ? 'Upgrade Before Trial Ends' : 'Choose Your Plan'}
              </motion.h2>
              <motion.p
                initial={{ opacity: 0 }}
                whileInView={{ opacity: 1 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: 0.1 }}
                className="bbs-section-sub"
                style={{ marginBottom: 0 }}
              >
                {isTrialPeriod 
                  ? 'Upgrade now to continue enjoying all features after your trial ends'
                  : 'Select the perfect plan for your business needs'
                }
              </motion.p>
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
            {/* PRO Plan Card */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.3 }}
              className="h-full"
            >
              <div className="bbs-plan is-featured h-full flex flex-col">
                  <div className="text-center mb-4">
                    <div className="bbs-plan-icon">
                      <Crown className="w-6 h-6" />
                    </div>

                    <h3 className="bbs-plan-name">{plans.PRO.displayName}</h3>
                    <p className="bbs-plan-desc">{plans.PRO.description}</p>
                    
                    <div className="mb-3">
                      <div className="text-[1rem] line-through text-[#6F7887] mb-1">$99/month</div>
                      <div className="bbs-plan-price" style={{ fontSize: '2.5rem' }}>
                        $10<span className="bbs-plan-interval">/month</span>
                      </div>
                      <div className="text-[0.8125rem] text-[#9AA4B2] mb-2">For Indian registered sellers</div>
                      <div className="flex items-center justify-center gap-2 mb-2">
                        <span className="bbs-pill is-success">
                          Save 90%
                        </span>
                        <span className="bbs-pill is-error">
                          7-Day Free Trial
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Features List */}
                  <div className="mb-4 flex-1">
                    {plans.PRO.features.map((feature, index) => (
                      <div key={index} className="bbs-plan-feature">
                        <Check className="w-4 h-4 bbs-plan-check" />
                        <span>{feature}</span>
                      </div>
                    ))}
                  </div>

                  {/* Action Button */}
                  <button
                    onClick={() => handleUpgrade('PRO')}
                    disabled={isCurrentPlan('PRO') || loading.PRO}
                    className={`bbs-btn w-full ${
                      isCurrentPlan('PRO')
                        ? 'bg-[#12B76A]/10 text-[#12B76A] border-[#12B76A]/40 !opacity-100'
                        : canUpgrade('PRO')
                        ? 'bbs-btn-primary'
                        : 'bbs-btn-gray'
                    }`}
                    style={{ padding: '9.9px 14.4px', fontSize: '0.875rem' }}
                  >
                    {loading.PRO ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : isCurrentPlan('PRO') ? (
                      <>
                        <Award className="w-5 h-5" />
                        <span>Current Plan</span>
                      </>
                    ) : isTrialPeriod ? (
                      <>
                        <span>Upgrade to Pro</span>
                        <TrendingUp className="w-5 h-5" />
                      </>
                    ) : canUpgrade('PRO') ? (
                      <>
                        <span>Upgrade to {plans.PRO.displayName}</span>
                        <TrendingUp className="w-5 h-5" />
                      </>
                    ) : (
                      <span>Current Plan</span>
                    )}
                  </button>
              </div>
            </motion.div>

            {/* AGENCY Plan Card */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.4 }}
              className="h-full"
            >
              <div className="bbs-plan h-full flex flex-col">
                  <div className="text-center mb-4">
                    <div className="bbs-plan-icon">
                      <Users className="w-6 h-6" />
                    </div>

                    <h3 className="bbs-plan-name">{plans.AGENCY.displayName}</h3>
                    <p className="bbs-plan-desc">{plans.AGENCY.description}</p>
                    
                    <div className="mb-3">
                      <span className="bbs-plan-price">Custom</span>
                      <span className="bbs-plan-interval"> pricing</span>
                    </div>
                  </div>

                  {/* Features List */}
                  <div className="mb-4 flex-1">
                    {plans.AGENCY.features.map((feature, index) => (
                      <div key={index} className="bbs-plan-feature">
                        <Check className="w-4 h-4 bbs-plan-check" />
                        <span>{feature}</span>
                      </div>
                    ))}
                  </div>

                  {/* Contact Us Button */}
                  <button
                    onClick={() => handleUpgrade('AGENCY')}
                    disabled={loading.AGENCY}
                    className="bbs-btn bbs-btn-primary w-full"
                    style={{ padding: '9.9px 14.4px', fontSize: '0.875rem' }}
                  >
                    {loading.AGENCY ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <Mail className="w-4 h-4" />
                        <span>Let's Talk</span>
                      </>
                    )}
                  </button>
              </div>
            </motion.div>
          </div>
        </motion.div>
        </div>
      </section>

      {/* Billing Information Section - Show for paid PRO and cancellable PRO trials */}
      {hasCancellableSubscription && (
        <section className="px-3 pt-8">
          <div className="max-w-6xl mx-auto">
            <motion.div 
              initial={{ opacity: 0, y: 30 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, delay: 0.4 }}
            >
              <div className="bbs-card">
              <SetHead
                title="Billing Information"
                subtitle="Your plan, next payment and payment status."
                right={(
              <div>
                {/* Cancel Subscription Button */}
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
                    <span className="whitespace-nowrap">{cancelling ? 'Cancelling...' : 'Cancel Subscription'}</span>
                  </button>
                  
                  <div className="absolute bottom-full right-0 mb-3 px-3 py-2 bg-[#242A35] border border-[#3A4352] text-[#F8FAFC] text-[0.75rem] rounded-lg opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none whitespace-nowrap">
                    This will immediately downgrade you to LITE plan
                  </div>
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
                          ? new Date(userSubscription.nextBillingDate).toLocaleDateString('en-IN', {
                              year: 'numeric',
                              month: 'long',
                              day: 'numeric'
                            })
                          : (() => {
                              const nextMonth = new Date();
                              nextMonth.setMonth(nextMonth.getMonth() + 1);
                              return nextMonth.toLocaleDateString('en-IN', {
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
                        {plans[billingPlanKey]?.displayName}
                      </span>
                      <span className="text-[0.75rem] text-[#9AA4B2]">
                        {plans[billingPlanKey]?.displayPrice}/month
                      </span>
                    </div>
                  </div>
                </div>
              </div>
              </div>
            </div>
          </motion.div>
        </div>
        </section>
      )}

      {/* Payment History Section */}
      <section className="px-3 pt-8">
        <div className="max-w-6xl mx-auto">
          <motion.div 
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.5 }}
          >
            <div className="bbs-card">
            <SetHead title="Payment History" subtitle="Invoices for every payment on this account." />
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
                    key={payment.stripePaymentIntentId || payment.stripeInvoiceId || payment.sessionId || `payment-${index}`}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: index * 0.1 }}
                    className="bbs-hist-row"
                  >
                    <div className="flex items-center justify-between w-full gap-4 flex-wrap">
                      <div className="flex items-center gap-3">
                        <div className="bbs-icon-chip">
                          <Receipt className="w-5 h-5" />
                        </div>
                        <div>
                          <div className="bbs-hist-title">
                            Subscription Payment
                          </div>
                          <div className="bbs-hist-date">
                            {formatDate(payment.paymentDate)}
                          </div>
                        </div>
                      </div>
                      
                      <div className="text-right flex items-center gap-4">
                        <div>
                          <div className="text-[1rem] font-bold text-[#F8FAFC] mb-1">
                            {formatAmount(payment.amount, payment.currency || 'INR')}
                          </div>
                          <span className={getStatusColor(payment.status)}>
                            {payment.status?.charAt(0).toUpperCase() + payment.status?.slice(1) || 'Unknown'}
                          </span>
                        </div>
                        {/* Download Invoice Button - Always show for all payments */}
                        <button
                          onClick={async () => {
                            const invoiceKey = payment.stripePaymentIntentId || payment.stripeInvoiceId || payment.sessionId;
                            setLoadingInvoice(prev => ({ ...prev, [invoiceKey]: true }));
                            
                            try {
                              if (payment.invoicePdf || payment.invoiceUrl) {
                                const invoiceUrl = payment.invoicePdf || payment.invoiceUrl;
                                window.open(invoiceUrl, '_blank');
                                setTimeout(() => {
                                  setLoadingInvoice(prev => ({ ...prev, [invoiceKey]: false }));
                                }, 500);
                              } else if (payment.stripePaymentIntentId || payment.stripeInvoiceId) {
                                await stripeService.downloadInvoice(payment.stripePaymentIntentId || payment.stripeInvoiceId);
                                setLoadingInvoice(prev => ({ ...prev, [invoiceKey]: false }));
                              } else {
                                alert('Invoice information not available for this payment. Please contact support.');
                                setLoadingInvoice(prev => ({ ...prev, [invoiceKey]: false }));
                              }
                            } catch (error) {
                              console.error('Error downloading invoice:', error);
                              alert('Failed to download invoice. Please try again or contact support.');
                              setLoadingInvoice(prev => ({ ...prev, [invoiceKey]: false }));
                            }
                          }}
                          disabled={loadingInvoice[payment.stripePaymentIntentId || payment.stripeInvoiceId || payment.sessionId]}
                          className="bbs-btn bbs-btn-outline bbs-btn-sm"
                          title="Download Invoice"
                        >
                          {loadingInvoice[payment.stripePaymentIntentId || payment.stripeInvoiceId || payment.sessionId] ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <span>Invoice</span>
                          )}
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ))}
                </div>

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
      </div>
      </section>

      {/* Support Section */}
      <section className="px-3 pt-8 pb-8">
        <div className="max-w-4xl mx-auto text-center pt-8" style={{ borderTop: '1px dashed #3A4352' }}>
          <motion.div 
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.7 }}
          >
            <motion.h2
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5 }}
              className="bbs-section-title"
              style={{ fontSize: '1.375rem' }}
            >
              Need Help with Your Plan?
            </motion.h2>
            <motion.p
              initial={{ opacity: 0 }}
              whileInView={{ opacity: 1 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, delay: 0.1 }}
              className="bbs-section-sub"
              style={{ maxWidth: 468, margin: '0 auto 14.4px' }}
            >
              Our dedicated support team is here to help you choose the right plan and answer any billing questions.
            </motion.p>
            <motion.button
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, delay: 0.2 }}
              onClick={() => navigate('/seller-central-checker/settings?tab=support')}
              className="bbs-btn bbs-btn-primary"
              style={{ padding: '9.9px 21.6px', fontSize: '0.875rem' }}
            >
              <div className="flex items-center justify-center gap-2">
                <MessageCircle className="w-4 h-4" />
                <span>Contact Support</span>
                <ArrowRight className="w-4 h-4" />
              </div>
            </motion.button>
          </motion.div>
        </div>
      </section>
    </div>
  );
}
