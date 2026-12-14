import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { AlertCircle, ArrowLeft, RefreshCcw, Link2 } from 'lucide-react';

export default function AuthError() {
  const navigate = useNavigate();
  const location = useLocation();
  // The backend's /auth/callback sends ?error=&code=&retry=false; older in-app redirects use the navigation state.
  const params = new URLSearchParams(location.search);
  const state = location.state || {};
  const error = params.get('error') || state.error;
  const errorCode = params.get('code') || state.errorCode;
  const canRetry = params.get('retry') === 'false' ? false : state.canRetry;

  const errorMessage = error || 'Something went wrong while connecting to Amazon. Please try again.';

  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#0E1116] px-4 py-12">
      <div className="relative w-full max-w-lg">
        <div className="bg-[#151922] shadow-[0_25px_50px_rgba(0,0,0,0.4)] rounded-[18px] border border-[#2E3542] p-8 md:p-10 text-center">
          {/* Icon */}
          <div className="mb-6">
            <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-[#E5484D]/15">
              <AlertCircle className="h-10 w-10 text-[#F2686C]" />
            </div>
          </div>

          <h1 className="text-[1.625rem] font-bold text-[#F8FAFC] mb-2">
            Connection Error
          </h1>
          <p className="text-[#9AA4B2] text-[0.875rem] mb-6">
            We couldn’t complete the Amazon account connection
          </p>

          <div className="bg-[#E5484D]/10 border border-[#E5484D]/40 rounded-[10px] p-4 mb-6 text-left">
            <p className="text-[#D5DAE1] text-[0.875rem] leading-relaxed">
              {errorMessage}
            </p>
            {errorCode && (
              <p className="text-[0.75rem] text-[#9AA4B2] mt-2">
                Error code: {errorCode}
              </p>
            )}
          </div>

          <div className="bg-[#1B202A] border border-dashed border-[#3A4352] rounded-lg p-4 mb-8 text-left">
            <h3 className="text-[0.875rem] font-semibold text-[#F8FAFC] mb-2 flex items-center gap-2">
              <Link2 className="h-4 w-4 text-[#F2686C]" />
              What you can do
            </h3>
            <ul className="text-[0.875rem] text-[#9AA4B2] space-y-1.5">
              <li>• Make sure you completed the authorization on Amazon</li>
              <li>• Try connecting again from the Connect to Amazon page</li>
              <li>• Use a supported marketplace and seller account</li>
              <li>• Contact support if the issue continues</li>
            </ul>
          </div>

          <div className="space-y-3">
            <button
              onClick={() => navigate('/connect-to-amazon')}
              className="w-full bg-[#E5484D] hover:bg-[#DC3E42] hover:-translate-y-px text-white text-[0.875rem] font-bold py-3.5 px-4 rounded-full transition-all duration-200 flex items-center justify-center gap-2 shadow-lg shadow-[#E5484D]/25 hover:shadow-[#E5484D]/35"
            >
              <ArrowLeft className="w-5 h-5" />
              Back to Connect to Amazon
            </button>

            {canRetry !== false && (
              <button
                onClick={() => navigate('/connect-accounts')}
                className="bb-btn-gray w-full text-[0.875rem] font-bold py-3 px-4 transition-all duration-200 flex items-center justify-center gap-2"
                style={{ borderRadius: 50 }}
              >
                <RefreshCcw className="w-4 h-4" />
                Try connecting again
              </button>
            )}
          </div>

          <p className="mt-8 pt-6 border-t border-[#2E3542] text-[0.8125rem] text-[#9AA4B2]">
            Need help?{' '}
            <a href="mailto:support@sellerqi.com" className="text-[#F2686C] hover:underline font-semibold">
              support@sellerqi.com
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}
