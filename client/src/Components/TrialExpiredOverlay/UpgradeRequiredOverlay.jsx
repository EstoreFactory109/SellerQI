import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Crown, Lock, ArrowRight, Sparkles } from 'lucide-react';
import { motion } from 'framer-motion';

const UpgradeRequiredOverlay = ({ children }) => {
  const navigate = useNavigate();

  const handleUpgrade = () => {
    navigate('/seller-central-checker/settings?tab=plans-billing');
  };

  return (
    <div className="relative w-full h-full min-h-screen">
      {/* Blurred Background Content - light enough to understand the page behind */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="filter blur-md brightness-90 pointer-events-none select-none">
          {children}
        </div>
      </div>

      {/* Fixed overlay layers so they always sit on top of page content (e.g. sticky headers with z-40) */}
      {/* Semi-transparent overlay - fixed to viewport, high z-index */}
      <div className="fixed inset-0 z-[100] bg-[#151922]/40 backdrop-blur-[2px] pointer-events-none" aria-hidden />

      {/* Upgrade CTA Card - fixed to viewport, above the overlay */}
      <div className="fixed inset-0 z-[101] flex items-center justify-center p-4 pointer-events-none">
        <div className="pointer-events-auto">
        <motion.div
          initial={{ opacity: 0, scale: 0.9, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.4, ease: 'easeOut' }}
          className="bg-[#151922] rounded-2xl border border-[#2E3542] shadow-2xl p-8 max-w-lg w-full text-center relative overflow-hidden"
        >
          {/* Top accent bar */}
          <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-[#F2686C] via-[#8992d4] to-[#2E90FA]" />

          {/* Lock Icon */}
          <div className="relative mb-6">
            <div className="w-20 h-20 bg-[#1B202A] border border-[#2E3542] rounded-full flex items-center justify-center mx-auto">
              <Lock className="w-10 h-10 text-[#F2686C]" />
            </div>
            <motion.div
              animate={{ scale: [1, 1.2, 1] }}
              transition={{ duration: 2, repeat: Infinity }}
              className="absolute -top-1 -right-1 w-6 h-6 bg-[#FDB022]/90 rounded-full flex items-center justify-center border border-[#2E3542]"
              style={{ left: '55%' }}
            >
              <Sparkles className="w-3 h-3 text-[#151922]" />
            </motion.div>
          </div>

          {/* Content */}
          <h2 className="text-2xl font-bold text-[#F8FAFC] mb-3 relative">
            Upgrade to Unlock This Page
          </h2>
          <p className="text-[#9AA4B2] leading-relaxed mb-6 relative">
            This feature is available for Pro users. Upgrade your plan to access all premium features and supercharge your Amazon business.
          </p>

          {/* Features Preview - dark card */}
          <div className="bg-[#1B202A] rounded-xl p-5 mb-6 relative border border-[#2E3542]">
            <div className="flex items-center justify-center gap-2 mb-3">
              <Crown className="w-5 h-5 text-[#F2686C]" />
              <span className="font-semibold text-[#F8FAFC]">Pro Features Include:</span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm text-[#9AA4B2]">
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[#F2686C] rounded-full" />
                <span>Full Dashboard Access</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[#8992d4] rounded-full" />
                <span>Issues & Analytics</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[#2E90FA] rounded-full" />
                <span>PPC Campaign Audit</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[#8992d4] rounded-full" />
                <span>Profitability Reports</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[#32D583] rounded-full" />
                <span>Reimbursement Tracking</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 bg-[#FDB022] rounded-full" />
                <span>Priority Support</span>
              </div>
            </div>
          </div>

          {/* CTA Button - dark theme accent */}
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={handleUpgrade}
            className="w-full bg-[#DC3E42] hover:bg-[#B92B31] text-white py-4 px-6 rounded-xl font-semibold text-lg border border-[#E5484D]/50 transition-all duration-300 flex items-center justify-center gap-3 relative overflow-hidden group"
          >
            <span className="relative z-10">Upgrade to Pro</span>
            <ArrowRight className="w-5 h-5 relative z-10 group-hover:translate-x-1 transition-transform" />
          </motion.button>

          {/* Free trial link */}
          <p className="text-xs text-[#6F7887] mt-4 relative">
            Unlock all features with a simple upgrade
          </p>
          <button
            type="button"
            onClick={handleUpgrade}
            className="relative mt-2 text-sm text-[#F2686C] hover:text-[#FDA29B] focus:outline-none focus:ring-0 transition-colors"
          >
            First time here? Start your 7-day free trial
          </button>
        </motion.div>
        </div>
      </div>
    </div>
  );
};

export default UpgradeRequiredOverlay;

