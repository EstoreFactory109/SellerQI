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
      currency: 'USD',
      icon: Crown,
      color: 'blue',
      gradient: 'from-blue-500 via-indigo-500 to-purple-600',
      bgGradient: 'from-blue-50 to-indigo-100',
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
        return 'text-green-400 bg-green-500/10 border border-green-500/40';
      case 'pending':
        return 'text-yellow-400 bg-yellow-500/10 border border-yellow-500/40';
      case 'failed':
        return 'text-red-400 bg-red-500/10 border border-red-500/40';
      default:
        return 'text-gray-400 bg-[#21262d] border border-[#30363d]';
    }
  };

  const getPlanIcon = (plan) => {
    const IconComponent = plans[plan].icon;
    return <IconComponent className="w-6 h-6" />;
  };

  const getPlanColor = (plan) => {
    const colors = { 
      emerald: 'from-emerald-500 to-emerald-600', 
      blue: 'from-blue-500 to-blue-600', 
      purple: 'from-purple-500 to-purple-600'
    };
    return colors[plans[plan].color] || colors.emerald;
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

  // Show loading spinner while detecting country
  if (isDetectingCountry) {
    return (
      <div className="min-h-screen bg-[#1a1a1a] flex items-center justify-center">
        <div className="flex flex-col items-center space-y-4">
          <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
          <p className="text-gray-400">Loading billing information...</p>
        </div>
      </div>
    );
  }

  // Render India billing component for Indian users
  if (country === 'IN') {
    return <IndiaBilling />;
  }

  // Default billing page for other countries (Stripe)
  return (
    <div className="min-h-screen bg-[#1a1a1a]">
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
              ? 'bg-green-500 text-white' 
              : 'bg-red-500 text-white'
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
          className="bg-gradient-to-r from-amber-600 via-orange-600 to-red-600 text-white"
        >
          <div className="max-w-6xl mx-auto px-4 py-3">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center space-x-3">
                <div className="p-2 bg-white/20 rounded-full">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <p className="font-bold text-base">Payment Failed</p>
                  <p className="text-xs opacity-90">
                    Your last payment was unsuccessful. Please update your payment method to avoid losing access to Pro features.
                  </p>
                </div>
              </div>
              <button
                onClick={() => handleUpgrade('PRO')}
                className="flex-shrink-0 px-4 py-2 bg-white text-orange-600 font-bold rounded-xl hover:bg-gray-100 transition-all duration-300 flex items-center space-x-2 shadow-lg text-sm"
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
      <div className="relative overflow-hidden">
        {/* Background Elements */}
        <div className="absolute inset-0 bg-gradient-to-r from-blue-600/10 via-purple-600/10 to-pink-600/10"></div>
        <div className="absolute top-0 left-1/4 w-96 h-96 bg-gradient-to-r from-blue-400 to-purple-500 rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-pulse"></div>
        <div className="absolute top-0 right-1/4 w-96 h-96 bg-gradient-to-r from-pink-400 to-red-500 rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-pulse delay-1000"></div>
        
        <div className="relative px-4 py-8">
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="text-center max-w-4xl mx-auto"
          >
            <div className="inline-flex items-center space-x-2 bg-[#161b22]/80 backdrop-blur-sm rounded-full px-4 py-1.5 mb-4 shadow-lg border border-[#30363d]">
              <Sparkles className="w-4 h-4 text-blue-400" />
              <span className="text-xs font-semibold text-gray-300">Plans & Billing Management</span>
            </div>
            
            <h1 className="text-3xl md:text-4xl font-bold text-gray-100 mb-3">
              Choose Your Perfect Plan
            </h1>
            <p className="text-base text-gray-400 mb-6 max-w-2xl mx-auto">
              Unlock powerful insights and scale your Amazon business with our comprehensive analytics platform
            </p>
          </motion.div>
        </div>
              </div>
              
      <div className="max-w-7xl mx-auto px-4 pb-8">
        {/* Plans Grid */}
        <motion.div 
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.2 }}
          className="mb-8"
        >
          <div className="text-center mb-6 mt-4">
            <h2 className="text-2xl font-bold text-gray-100 mb-2">Upgrade Your Experience</h2>
            <p className="text-base text-gray-400">Choose the plan that fits your business needs</p>
        </div>

          {/* Try 7 days for Free card - visible only for LITE users who have not been served a trial */}
          {showFreeTrialCard && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.2 }}
              className="mb-8 max-w-5xl mx-auto"
            >
              <div className="relative overflow-hidden bg-[#161b22] rounded-xl shadow-lg border-2 border-amber-500/40 transition-all duration-300 hover:shadow-xl hover:border-amber-500/60">
                <div className="p-4 flex flex-col sm:flex-row items-center justify-between gap-4">
                  <div className="flex items-center gap-3 flex-1">
                    <div className="w-12 h-12 bg-amber-600 rounded-xl flex items-center justify-center shadow-md flex-shrink-0">
                      <Zap className="w-6 h-6 text-white" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-gray-100 mb-1">Try 7 days for Free</h3>
                      <p className="text-gray-400 text-sm">Start your PRO trial. No charge until trial ends. Cancel anytime.</p>
                    </div>
                  </div>
                  <button
                    onClick={handleStartFreeTrial}
                    disabled={freeTrialLoading}
                    className="w-full sm:w-auto py-2.5 px-6 rounded-xl font-bold text-base transition-all duration-300 flex items-center justify-center space-x-2 bg-amber-600 text-white hover:bg-amber-700 hover:shadow-xl transform hover:scale-105 hover:-translate-y-1 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex-shrink-0"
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

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 max-w-5xl mx-auto">
            {Object.entries(plans)
              .filter(([planKey]) => planKey !== 'LITE')
              .map(([planKey, plan], index) => (
              <motion.div
                key={planKey}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.3 + index * 0.1 }}
                className={`relative group ${plan.popular ? 'lg:scale-105 z-10' : ''}`}
              >
                {/* Plan Card */}
                <div className={`relative overflow-hidden bg-[#161b22] rounded-xl shadow-lg border-2 transition-all duration-300 group-hover:shadow-xl group-hover:border-[#21262d] ${
                  plan.popular 
                    ? 'border-blue-500/40' 
                    : 'border-[#30363d]'
                }`}>
                  
                  {/* Card Content */}
                  <div className="p-4">
                    {/* Plan Header */}
                    <div className="text-center mb-4">
                      <div className={`w-12 h-12 bg-blue-600 rounded-xl flex items-center justify-center mx-auto mb-3 shadow-md`}>
                        <plan.icon className="w-6 h-6 text-white" />
                </div>

                      <h3 className="text-xl font-bold text-gray-100 mb-1">{plan.displayName}</h3>
                      <p className="text-gray-400 mb-3 text-sm">{plan.description}</p>
                      
                      <div className="mb-3">
                        <span className="text-4xl font-bold text-gray-100">${plan.price}</span>
                        {plan.price > 0 && <span className="text-lg text-gray-400">/month</span>}
              </div>

                      {plan.price === 0 && (
                        <div className="inline-flex items-center space-x-1 text-emerald-400 bg-emerald-500/10 px-2 py-1 rounded-full text-xs font-medium border border-emerald-500/40">
                          <Sparkles className="w-3 h-3" />
                          <span>Forever Free</span>
                    </div>
                      )}
                    </div>

                    {/* Features List */}
                    <div className="space-y-2 mb-4">
                      {plan.features.map((feature, index) => (
                        <div key={index} className="flex items-center space-x-2">
                          <div className="w-4 h-4 bg-green-500/20 rounded-full flex items-center justify-center flex-shrink-0 border border-green-500/40">
                            <Check className="w-2.5 h-2.5 text-green-400" />
                  </div>
                          <span className="text-gray-300 text-sm">{feature}</span>
                </div>
                      ))}
                      
                      {/* Show limitations for LITE plan */}
                      {plan.limitations && plan.limitations.length > 0 && (
                        <>
                          {plan.limitations.map((limitation, index) => (
                            <div key={`limitation-${index}`} className="flex items-center space-x-2 opacity-60">
                              <div className="w-4 h-4 bg-red-500/20 rounded-full flex items-center justify-center flex-shrink-0 border border-red-500/40">
                                <X className="w-2.5 h-2.5 text-red-400" />
                              </div>
                              <span className="text-gray-500 line-through text-sm">{limitation}</span>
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
                        className="w-full py-2.5 px-4 rounded-xl font-bold text-base transition-all duration-300 flex items-center justify-center space-x-2 bg-blue-600 text-white hover:bg-blue-700 hover:shadow-xl transform hover:scale-105 hover:-translate-y-1"
                      >
                        <Mail className="w-4 h-4" />
                        <span>Let's Talk</span>
                      </button>
                    ) : (
                      /* Regular Upgrade Button for PRO */
                      <button
                        onClick={() => handleUpgrade(planKey)}
                        disabled={isCurrentPlan(planKey) || loading[planKey]}
                        className={`w-full py-2.5 px-4 rounded-xl font-bold text-base transition-all duration-300 flex items-center justify-center space-x-2 ${
                          isCurrentPlan(planKey)
                            ? 'bg-green-500/10 text-green-400 cursor-not-allowed border border-green-500/40'
                            : canUpgrade(planKey)
                            ? `bg-blue-600 text-white hover:bg-blue-700 hover:shadow-xl transform hover:scale-105 hover:-translate-y-1`
                            : 'bg-[#21262d] text-gray-500 cursor-not-allowed border border-[#30363d]'
                        }`}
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
            className="mb-8"
          >
            <div className="bg-[#161b22] rounded-xl p-4 shadow-lg border border-[#30363d]">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-xl font-bold text-gray-100 flex items-center space-x-2">
                  <CreditCard className="w-5 h-5 text-blue-400" />
                  <span>Billing Information</span>
                </h3>
                
                {/* Cancel Subscription Button */}
                <div
                  ref={cancelButtonRef}
                  className={`relative group rounded-2xl transition-shadow duration-300 ${
                    highlightCancelButton ? 'ring-4 ring-red-400/70 ring-offset-4 ring-offset-[#161b22] animate-pulse' : ''
                  }`}
                >
                  <button
                    onClick={() => setShowCancelConfirm(true)}
                    disabled={cancelling}
                    className={`
                      relative overflow-hidden flex items-center space-x-3 px-8 py-4
                      bg-gradient-to-r from-red-500 to-red-600 hover:from-red-600 hover:to-red-700
                      text-white rounded-2xl font-semibold text-sm
                      transition-all duration-300 ease-out transform
                      hover:scale-105 hover:shadow-2xl hover:shadow-red-500/25
                      active:scale-95 active:shadow-lg
                      disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none
                      before:absolute before:inset-0 before:bg-gradient-to-r before:from-white/20 before:to-transparent
                      before:opacity-0 hover:before:opacity-100 before:transition-opacity before:duration-300
                      focus:outline-none focus:ring-4 focus:ring-red-500/20
                    `}
                  >
                    {/* Background shimmer effect */}
                    <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/10 to-transparent translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-1000 ease-out"></div>
                    
                    {/* Icon with animation */}
                    <div className="relative z-10 flex items-center justify-center">
                      {cancelling ? (
                        <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                      ) : (
                        <X className="w-5 h-5 transform group-hover:rotate-90 transition-transform duration-300" />
                      )}
                    </div>
                    
                    {/* Text */}
                    <span className="relative z-10 whitespace-nowrap">
                      {cancelling ? 'Cancelling...' : 'Cancel Subscription'}
                    </span>
                    
                    {/* Ripple effect on click */}
                    <div className="absolute inset-0 rounded-2xl opacity-0 group-active:opacity-100 bg-white/20 transition-opacity duration-150"></div>
                  </button>
                  
                  {/* Tooltip */}
                  <div className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-3 px-3 py-2 bg-gray-900 text-white text-xs rounded-lg opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none whitespace-nowrap">
                    This will immediately downgrade you to LITE plan
                    <div className="absolute top-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-t-gray-900"></div>
                  </div>
                </div>
              </div>
              
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-[#1a1a1a] rounded-xl p-4 border border-[#30363d]">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-blue-600/20 rounded-xl flex items-center justify-center border border-blue-500/40">
                      <Calendar className="w-5 h-5 text-blue-400" />
                    </div>
                    <div>
                      <h4 className="font-semibold text-gray-100 mb-1 text-sm">
                        {isTrialingSubscription ? 'Trial Ends' : 'Next Billing Date'}
                      </h4>
                      <p className="text-gray-400 text-sm">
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
                      </p>
                    </div>
                  </div>
                </div>
                
                <div className="bg-[#1a1a1a] rounded-xl p-4 border border-[#30363d]">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-green-600/20 rounded-xl flex items-center justify-center border border-green-500/40">
                      <Shield className="w-5 h-5 text-green-400" />
                    </div>
                    <div>
                      <h4 className="font-semibold text-gray-100 mb-1 text-sm">Payment Status</h4>
                      <div className="flex items-center space-x-2">
                        <div className={`w-2.5 h-2.5 rounded-full ${
                          userSubscription?.paymentStatus === 'paid' ? 'bg-green-500' : 'bg-blue-500'
                        }`}></div>
                        <p className={`font-medium text-sm ${
                          userSubscription?.paymentStatus === 'paid' ? 'text-green-400' : 'text-blue-400'
                        }`}>
                          {isTrialingSubscription ? 'TRIALING' : (userSubscription?.paymentStatus?.toUpperCase() || 'ACTIVE')}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-[#1a1a1a] rounded-xl p-4 border border-[#30363d]">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-purple-600/20 rounded-xl flex items-center justify-center border border-purple-500/40">
                      <CreditCard className="w-5 h-5 text-purple-400" />
                    </div>
                    <div>
                      <h4 className="font-semibold text-gray-100 mb-1 text-sm">Current Plan</h4>
                      <p className="text-gray-300 font-medium text-sm">
                        {plans[billingPlanKey].displayName}
                      </p>
                      <p className="text-xs text-gray-400">
                        ${plans[billingPlanKey].price}/month
                      </p>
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
          className="mb-8"
        >
          <div className="bg-[#161b22] rounded-xl p-4 shadow-lg border border-[#30363d]">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xl font-bold text-gray-100 flex items-center space-x-2">
                <Receipt className="w-5 h-5 text-blue-400" />
                <span>Payment History</span>
              </h3>
              
              {/* Download all history button */}
              <button
                className="flex items-center space-x-2 px-4 py-2 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 rounded-xl font-medium transition-all duration-300 hover:shadow-lg border border-blue-500/40"
                onClick={async () => {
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
                }}
              >
                <Download className="w-4 h-4" />
                <span>Download All</span>
              </button>
            </div>

            {loadingHistory ? (
              <div className="flex items-center justify-center py-8">
                <div className="flex items-center space-x-3">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
                  <span className="text-gray-400">Loading payment history...</span>
                </div>
              </div>
            ) : paymentHistory.length === 0 ? (
              <div className="text-center py-8">
                <div className="w-14 h-14 bg-[#1a1a1a] rounded-full flex items-center justify-center mx-auto mb-3 border border-[#30363d]">
                  <History className="w-7 h-7 text-gray-500" />
                </div>
                <h4 className="text-lg font-semibold text-gray-100 mb-2">No Payment History</h4>
                <p className="text-gray-400 text-sm">You haven't made any payments yet. Payment history will appear here once you upgrade to a paid plan.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {paymentHistory.slice(0, visiblePayments).map((payment, index) => (
                  <motion.div
                    key={payment.stripePaymentIntentId || payment.sessionId || payment.paymentId || `payment-${index}`}
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay: index * 0.1 }}
                    className="bg-[#1a1a1a] rounded-xl p-4 border border-[#30363d] hover:shadow-lg transition-all duration-300"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center space-x-3">
                        <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center">
                          <Receipt className="w-5 h-5 text-white" />
                        </div>
                        <div>
                          <h4 className="font-semibold text-gray-100 mb-1 text-sm">
                            Subscription Payment
                          </h4>
                          <p className="text-xs text-gray-400">
                            {formatDate(payment.paymentDate)}
                          </p>
                          {payment.stripePaymentIntentId && (
                            <p className="text-xs text-gray-500 mt-1">
                              ID: {payment.stripePaymentIntentId.slice(-8)}
                            </p>
                          )}
                        </div>
                      </div>
                      
                      <div className="text-right flex items-center space-x-3">
                        <div>
                          <div className="text-lg font-bold text-gray-100 mb-1">
                            {formatAmount(payment.amount, payment.currency)}
                          </div>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${getStatusColor(payment.status).replace('text-gray-600 bg-gray-100', 'text-gray-300 bg-[#21262d] border border-[#30363d]')}`}>
                            {payment.status?.charAt(0).toUpperCase() + payment.status?.slice(1) || 'Unknown'}
                          </span>
                        </div>
                        {/* Download Invoice Button - Always show for all payments */}
                        <button
                          onClick={async () => {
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
                          }}
                          className="flex items-center space-x-2 px-3 py-1.5 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 rounded-xl font-medium transition-all duration-300 hover:shadow-lg border border-blue-500/40"
                          title="Download Invoice"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span className="text-xs">Invoice</span>
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ))}

                {/* Show More Button */}
                {visiblePayments < paymentHistory.length && (
                  <div className="text-center pt-4">
                    <button
                      onClick={handleShowMore}
                      className="
                        inline-flex items-center space-x-2 px-6 py-3 
                        bg-blue-600 hover:bg-blue-700
                        text-white rounded-xl font-semibold transition-all duration-300 
                        transform hover:scale-105 hover:shadow-xl hover:shadow-blue-500/25
                        active:scale-95 focus:outline-none focus:ring-4 focus:ring-blue-500/20
                      "
                    >
                      <span className="text-sm">Show More Payments</span>
                      <ChevronDown className="w-4 h-4" />
                    </button>
                    <p className="text-xs text-gray-400 mt-2">
                      Showing {visiblePayments} of {paymentHistory.length} payments
                    </p>
                  </div>
                )}

                {/* Show less option when showing more than 5 */}
                {visiblePayments > 5 && visiblePayments >= paymentHistory.length && (
                  <div className="text-center pt-3">
                    <button
                      onClick={() => setVisiblePayments(5)}
                      className="text-blue-400 hover:text-blue-300 font-medium transition-colors duration-300 text-sm"
                    >
                      Show Less
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </motion.div>

        {/* Support Section */}
        <motion.div 
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.7 }}
          className="text-center"
        >
          <div className="bg-[#161b22] rounded-xl p-6 text-white border border-[#30363d]">
            <div className="max-w-2xl mx-auto">
              <div className="w-12 h-12 bg-blue-600/20 backdrop-blur-sm rounded-xl flex items-center justify-center mx-auto mb-4 border border-blue-500/40">
                <MessageCircle className="w-6 h-6 text-blue-400" />
              </div>
              
              <h3 className="text-2xl font-bold mb-2 text-gray-100">Need Help with Your Plan?</h3>
              <p className="text-base text-gray-400 mb-6">
                Our dedicated support team is here to help you choose the right plan and answer any billing questions.
              </p>
              
              <button 
                onClick={() => navigate('/seller-central-checker/settings?tab=support')}
                className="inline-flex items-center space-x-2 bg-blue-600 text-white px-6 py-3 rounded-xl font-bold text-base hover:bg-blue-700 transition-all duration-300 transform hover:scale-105 hover:shadow-xl"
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
