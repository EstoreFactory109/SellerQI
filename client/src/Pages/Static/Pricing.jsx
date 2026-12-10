import React, { useState, useEffect } from 'react';
import { Check, X, Loader2, Users, Crown, Sparkles, Tag, RefreshCw, ShieldCheck, BadgeCheck } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useSelector } from 'react-redux';
import stripeService from '../../services/stripeService.js';
import { detectCountry } from '../../utils/countryDetection.js';
import IndiaPricing from '../../Components/Pricing/IndiaPricing.jsx';
import sellerQILogo from '../../assets/Logo/sellerQILogo.png';

export default function PricingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState({});
  const [showCancelledMessage, setShowCancelledMessage] = useState(false);
  const [country, setCountry] = useState(null);
  const [isDetectingCountry, setIsDetectingCountry] = useState(true);
  
  // Get user auth status from Redux and localStorage fallback
  const isAuthenticatedRedux = useSelector(state => state.auth?.isAuthenticated || false);
  const isAuthenticatedLocal = localStorage.getItem('isAuth') === 'true';
  const isAuthenticated = isAuthenticatedRedux || isAuthenticatedLocal;
  
  // Get user data to access current plan
  const user = useSelector((state) => state.Auth?.user);
  const currentPlan = user?.packageType || null;
  
  // Redirect logged-in users away from pricing page
  useEffect(() => {
    if (isAuthenticated) {
      // Redirect to dashboard if user is logged in
      navigate('/seller-central-checker/dashboard', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  // Don't render pricing page if user is authenticated (redirecting)
  if (isAuthenticated) {
    return null;
  }

  // Detect country on component mount
  useEffect(() => {
    const detectUserCountry = async () => {
      try {
        const detectedCountry = await detectCountry();
        setCountry(detectedCountry);
      } catch (error) {
        console.error('Error detecting country:', error);
        setCountry(null);
      } finally {
        setIsDetectingCountry(false);
      }
    };
    
    detectUserCountry();
  }, []);
  
  useEffect(() => {
    // Check if user came here from cancelled payment
    if (searchParams.get('cancelled') === 'true') {
      setShowCancelledMessage(true);
      setTimeout(() => {
        setShowCancelledMessage(false);
      }, 5000);
    }

    // Check if user intended to activate free trial after signup
    const intendedAction = localStorage.getItem('intendedAction');
    if (intendedAction === 'free-trial' && isAuthenticated) {
      setTimeout(() => {
        handleFreeTrial();
      }, 1000);
    }
  }, [searchParams, isAuthenticated]);

  const handleSubscribe = async (planType) => {
    if (!isAuthenticated) {
      localStorage.setItem('intendedPlan', planType);
      navigate('/sign-up');
      return;
    }

    setLoading(prev => ({ ...prev, [planType]: true }));

    try {
      // ===== PAYMENT DISABLED - free PRO for all users =====
      // Every account already has PRO, so send them into the app instead of Stripe.
      navigate('/seller-central-checker/dashboard');
      // if (['PRO', 'AGENCY'].includes(planType)) {
        // if (isAuthenticated && currentPlan) {
          // localStorage.setItem('previousPlan', currentPlan);
        // }
        // // Use Stripe for all countries
        // await stripeService.createCheckoutSession(planType);
      // } else {
        // throw new Error('Invalid plan type');
      // }
    } catch (error) {
      console.error('Error handling subscription:', error);
      alert(error.response?.data?.message || 'Failed to process subscription. Please try again.');
    } finally {
      setTimeout(() => {
        setLoading(prev => ({ ...prev, [planType]: false }));
      }, 500);
    }
  };

  // Handle subscription for India (Stripe with INR pricing)
  const handleIndiaSubscribe = async (planType) => {
    if (!isAuthenticated) {
      localStorage.setItem('intendedPlan', planType);
      localStorage.setItem('intendedCountry', 'IN');
      navigate('/sign-up');
      return;
    }

    if (planType !== 'PRO') {
      alert('Please contact us for Agency plan in India.');
      return;
    }

    setLoading(prev => ({ ...prev, [planType]: true }));

    try {
      // ===== PAYMENT DISABLED - free PRO for all users =====
      navigate('/seller-central-checker/dashboard');
      // if (isAuthenticated && currentPlan) {
        // localStorage.setItem('previousPlan', currentPlan);
      // }
      // await stripeService.createCheckoutSession(planType, null, null, 'inr');
    } catch (error) {
      console.error('Error initiating Stripe payment:', error);
      alert(error.response?.data?.message || 'Failed to process payment. Please try again.');
    } finally {
      setTimeout(() => {
        setLoading(prev => ({ ...prev, [planType]: false }));
      }, 500);
    }
  };

  const handleFreeTrial = async () => {
    if (!isAuthenticated) {
      localStorage.setItem('intendedAction', 'free-trial');
      navigate('/sign-up');
      return;
    }

    setLoading(prev => ({ ...prev, freeTrial: true }));

    try {
      localStorage.removeItem('intendedAction');
      
      // ===== PAYMENT DISABLED - free PRO for all users =====
      navigate('/seller-central-checker/dashboard');
      // // Stripe checkout with 7-day trial (INR pricing for India)
      // await stripeService.createCheckoutSession('PRO', null, 7, country === 'IN' ? 'inr' : null);
    } catch (error) {
      console.error('Error starting free trial:', error);
      alert(error.response?.data?.message || 'Failed to start free trial. Please try again.');
      setLoading(prev => ({ ...prev, freeTrial: false }));
    }
  };

  const handleContactUs = (planType) => {
    // Open external contact page
    window.open('https://www.sellerqi.com/contact', '_blank');
  };

  // Render India pricing with full-page layout
  if (country === 'IN' && !isDetectingCountry) {
    return (
      <div className="min-h-screen w-full bg-[#151922]">
        {/* Cancelled Payment Notification */}
        <AnimatePresence>
          {showCancelledMessage && (
            <motion.div
              initial={{ opacity: 0, y: -50 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -50 }}
              className="fixed top-4 left-1/2 -translate-x-1/2 z-50 bg-amber-500/20 border border-amber-500/40 text-amber-200 px-6 py-3 rounded-xl shadow-lg flex items-center gap-3"
            >
              <X className="w-5 h-5" />
              <span className="text-sm font-medium">Payment was cancelled. You can try again anytime!</span>
              <button onClick={() => setShowCancelledMessage(false)} className="ml-2 hover:bg-amber-500/30 rounded-full p-1">
                <X className="w-4 h-4" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>
        
        <IndiaPricing 
          loading={loading}
          handleFreeTrial={handleFreeTrial}
          handleSubscribe={handleIndiaSubscribe}
          handleContactUs={handleContactUs}
        />
      </div>
    );
  }

  // Default pricing page for other countries
  return (
    <div className="min-h-screen w-full flex flex-col overflow-y-auto" style={{ background: '#0E1116', color: '#F8FAFC' }}>
      <style>{PRICING_CSS}</style>

      {/* Cancelled Payment Notification */}
      <AnimatePresence>
        {showCancelledMessage && (
          <motion.div
            initial={{ opacity: 0, y: -50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -50 }}
            className="fixed top-4 left-1/2 -translate-x-1/2 z-50 bg-amber-500/20 border border-amber-500/40 text-amber-200 px-6 py-3 rounded-xl shadow-lg flex items-center gap-3"
          >
            <X className="w-5 h-5" />
            <span className="text-[0.875rem] font-medium">Payment was cancelled. You can try again anytime!</span>
            <button onClick={() => setShowCancelledMessage(false)} className="ml-2 hover:bg-amber-500/30 rounded-full p-1">
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Top bar, like Bid Bison's pricing nav */}
      <div className="sq-pr-nav">
        <img src={sellerQILogo} alt="SellerQI Logo" style={{ height: 30, display: 'block' }} />
      </div>

      {/* Hero band */}
      <div className="sq-pr-hero">
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="sq-pr-hero-inner"
        >
          <h1 className="sq-pr-hero-title">Choose Your Plan</h1>
          <p className="sq-pr-hero-sub">Select the plan that best fits your business needs</p>
        </motion.div>
      </div>

      {/* Main Content */}
      <div className="relative flex-1 flex flex-col items-center px-4 pb-14" style={{ marginTop: -48 }}>
        {/* Pricing Cards */}
        {isDetectingCountry ? (
          <div className="w-full max-w-5xl mx-auto flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: '#E5484D' }} />
          </div>
        ) : (
        <div className="w-full max-w-[972px] mx-auto">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">

            {/* Free Trial Card - Now with PRO content */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.1 }}
              className="sq-pr-card"
            >
              <PopularBadge />
              <div className="sq-pr-icon"><Crown className="w-6 h-6" /></div>

              <h3 className="sq-pr-name">7-Day Free Trial</h3>
              <div className="mb-4">
                <div className="flex items-baseline gap-2">
                  <span className="sq-pr-price">$0</span>
                  <span className="sq-pr-per">for 7 days</span>
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-[1.25rem] font-bold" style={{ color: '#F8FAFC' }}>$10</span>
                  <span className="sq-pr-per">/month after trial</span>
                </div>
              </div>
              <p className="sq-pr-desc">Everything you need to scale your Amazon business. Card required, charged after trial ends.</p>

              <FeatureList items={[
                'Unlimited product analyses',
                'Download detailed reports',
                'AI-powered fix recommendations',
                'Track unlimited products',
                'Priority support',
                'Advanced analytics'
              ]} />

              <button
                onClick={handleFreeTrial}
                disabled={loading.freeTrial}
                className="sq-pr-cta"
              >
                {loading.freeTrial ? (
                  <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                ) : (
                  'Start Free Trial'
                )}
              </button>
            </motion.div>

            {/* Pro Plan - Hidden */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.2 }}
              className="sq-pr-card"
            >
              <PopularBadge />
              <div className="sq-pr-icon"><Crown className="w-6 h-6" /></div>

              <h3 className="sq-pr-name">Pro Plan</h3>
              <div className="mb-4">
                <span className="sq-pr-price">$10</span>
                <span className="sq-pr-per ml-1">/month</span>
              </div>
              <p className="sq-pr-desc">Everything you need to scale your Amazon business.</p>

              <FeatureList items={[
                'Unlimited product analyses',
                'Download detailed reports',
                'AI-powered fix recommendations',
                'Track unlimited products',
                'Priority support',
                'Advanced analytics'
              ]} />

              <button
                onClick={() => handleSubscribe('PRO')}
                disabled={loading.PRO}
                className="sq-pr-cta"
              >
                {loading.PRO ? (
                  <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                ) : (
                  'Subscribe to Pro'
                )}
              </button>
            </motion.div>

            {/* Agency Plan */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.3 }}
              className="sq-pr-card"
            >
              <div className="sq-pr-icon"><Users className="w-6 h-6" /></div>

              <h3 className="sq-pr-name">Agency</h3>
              <div className="mb-4">
                <span className="sq-pr-price">$49</span>
                <span className="sq-pr-per ml-1">/user/month</span>
              </div>
              <p className="sq-pr-desc">For agencies and consultants managing multiple clients.</p>

              <FeatureList items={[
                'Everything in Pro',
                'Client management dashboard',
                'White-label reports',
                'Bulk operations',
                'Dedicated support',
                'Custom integrations'
              ]} />

              <button
                onClick={() => handleContactUs('AGENCY')}
                className="sq-pr-cta"
              >
                Let's Talk
              </button>
            </motion.div>
          </div>
        </div>
        )}

        {/* Trust Indicators, as Bid Bison's four trust tiles */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.5 }}
          className="sq-pr-trust"
        >
          {[
            { icon: Tag, label: 'No setup fees' },
            { icon: RefreshCw, label: 'Cancel anytime' },
            { icon: ShieldCheck, label: 'Secure payment' },
            { icon: BadgeCheck, label: '30-day money back' },
          ].map(({ icon: Icon, label }) => (
            <div key={label} className="sq-pr-trust-item">
              <div className="sq-pr-trust-icon"><Icon className="w-[16.2px] h-[16.2px]" /></div>
              <div className="sq-pr-trust-text">{label}</div>
            </div>
          ))}
        </motion.div>

        {/* Help Link */}
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.6 }}
          className="mt-6 text-[0.875rem]"
          style={{ color: '#9AA4B2' }}
        >
          Questions? <a href="/contact-us" className="font-semibold hover:underline" style={{ color: '#F2686C' }}>Contact our sales team</a>
        </motion.p>
      </div>
    </div>
  );
}

// Bid Bison's amber tag (its "BETA" colour): amber fill, dark brown text.
function PopularBadge() {
  return (
    <div className="absolute -top-3 left-1/2 -translate-x-1/2">
      <div className="px-4 py-1 rounded-full text-[0.75rem] font-bold shadow-lg flex items-center gap-1.5" style={{ background: '#F5A524', color: '#3F2E00' }}>
        <Sparkles className="w-3 h-3" />
        MOST POPULAR
      </div>
    </div>
  );
}

function FeatureList({ items }) {
  return (
    <ul className="sq-pr-features">
      {items.map((feature) => (
        <li key={feature}>
          <Check className="w-4 h-4 flex-shrink-0 mt-[2.7px]" style={{ color: '#12B76A' }} />
          <span>{feature}</span>
        </li>
      ))}
    </ul>
  );
}

// Bid Bison's pricing page (modules/pages/pricing/style.tsx), dark: a red hero band, plan cards that
// lift on hover, a soft red icon box, a red call-to-action and a row of trust tiles.
const PRICING_CSS = `
.sq-pr-nav { display:flex; align-items:center; gap:18px; padding:14px 24px; background:#151922; border-bottom:1px solid #2E3542; }
.sq-pr-hero { position:relative; overflow:hidden; background:linear-gradient(135deg,#E5484D 0%,#B92B31 100%); padding:56px 24px 104px; text-align:center; color:#fff; }
.sq-pr-hero::before, .sq-pr-hero::after { content:""; position:absolute; border-radius:50%; background:rgba(255,255,255,.12); filter:blur(10px); pointer-events:none; }
.sq-pr-hero::before { width:340px; height:340px; top:-140px; right:-80px; }
.sq-pr-hero::after { width:220px; height:220px; bottom:-100px; left:-60px; background:rgba(255,255,255,.08); }
.sq-pr-hero-inner { position:relative; z-index:1; max-width:700px; margin:0 auto; }
.sq-pr-hero-title { font-size: 2.5rem; font-weight:800; line-height:1.15; margin:0 0 12px; color:#fff; }
.sq-pr-hero-sub { font-size: 1rem; color:rgba(255,255,255,.88); margin:0 auto; max-width:560px; line-height:1.6; }
.sq-pr-card { position:relative; display:flex; flex-direction:column; background:#151922; border:1px solid #2E3542; border-radius:20px; padding:32px 28px; box-shadow:0 20px 40px rgba(0,0,0,.32); transition:transform .2s, box-shadow .2s, border-color .2s; }
.sq-pr-card:hover { transform:translateY(-4px); border-color:#3A4352; box-shadow:0 24px 48px rgba(0,0,0,.42); }
.sq-pr-icon { width:54px; height:54px; margin-bottom:14px; border-radius: 10px; background:rgba(229,72,77,.12); color:#E5484D; display:flex; align-items:center; justify-content:center; }
.sq-pr-name { font-size: 1.1875rem; font-weight:700; color:#F8FAFC; margin:0 0 8px; }
.sq-pr-price { font-size: 2.375rem; font-weight:800; line-height:1.1; color:#F8FAFC; }
.sq-pr-per { font-size: 0.875rem; font-weight:500; color:#9AA4B2; }
.sq-pr-desc { font-size: 0.875rem; color:#9AA4B2; line-height:1.55; margin:0 0 18px; }
.sq-pr-features { list-style:none; padding:0; margin:0 0 26px; flex:1; }
.sq-pr-features li { display:flex; align-items:flex-start; gap:10px; margin-bottom:12px; font-size: 0.875rem; color:#D5DAE1; }
.sq-pr-cta { display:block; width:100%; text-align:center; font-weight:700; font-size: 0.9063rem; padding:12px 0; border-radius: 10px; color:#fff; background:#E5484D; border:0; cursor:pointer; transition:background .2s, transform .15s; }
.sq-pr-cta:hover:not(:disabled) { background:#DC3E42; transform:translateY(-1px); }
.sq-pr-cta:disabled { background:#242A35; color:#6F7887; cursor:not-allowed; border:1px solid #2E3542; }
.sq-pr-trust { width:100%; max-width:1080px; margin:40px auto 0; display:grid; grid-template-columns:repeat(4,1fr); gap:16px; }
@media (max-width:900px) { .sq-pr-trust { grid-template-columns:repeat(2,1fr); } }
@media (max-width:520px) { .sq-pr-trust { grid-template-columns:1fr; } }
.sq-pr-trust-item { display:flex; align-items:center; gap:12px; background:#1B202A; border:1px solid #2E3542; border-radius: 10px; padding:16px 18px; }
.sq-pr-trust-icon { width:38px; height:38px; flex-shrink:0; border-radius:10px; background:rgba(229,72,77,.12); color:#E5484D; display:flex; align-items:center; justify-content:center; }
.sq-pr-trust-text { font-size: 0.875rem; font-weight:600; color:#D5DAE1; }
`;
