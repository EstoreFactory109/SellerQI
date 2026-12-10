import React, { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, ArrowLeft, CreditCard } from 'lucide-react';

export default function PaymentCancel() {
    const navigate = useNavigate();

    useEffect(() => {
        // Clear any intended plan from localStorage
        localStorage.removeItem('intendedPlan');
    }, []);

    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-[#0E1116]">
            <div className="max-w-[520px] w-full bg-[#151922] border border-[#2E3542] shadow-[0_25px_50px_rgba(0,0,0,0.4)] rounded-[18px] px-8 py-10 text-center">
                <div className="mb-6">
                    <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-[#F5A524]/15">
                        <X className="h-9 w-9 text-[#F5A524]" />
                    </div>
                </div>
                
                <h1 className="text-[1.625rem] font-bold text-[#F8FAFC] mb-3">
                    Payment Cancelled
                </h1>
                
                <p className="text-[1rem] text-[#D5DAE1] mb-3">
                    No worries! Your payment was cancelled and no charges were made to your account.
                </p>

                <p className="text-[0.875rem] text-[#9AA4B2] mb-8">
                    You can try again anytime or continue with our free plan.
                </p>
                
                <div className="space-y-3">
                    <button
                        onClick={() => navigate('/pricing')}
                        className="w-full bg-[#E5484D] hover:bg-[#DC3E42] hover:-translate-y-px text-white text-[0.875rem] font-bold py-3 px-4 rounded-full transition duration-200 flex items-center justify-center gap-2"
                    >
                        <CreditCard className="w-4 h-4" />
                        Try Payment Again
                    </button>
                    
                    <button
                        onClick={() => navigate('/seller-central-checker/dashboard')}
                        className="bb-btn-gray w-full text-[0.875rem] font-bold py-3 px-4 flex items-center justify-center gap-2"
                        style={{ borderRadius: 50 }}
                    >
                        <ArrowLeft className="w-4 h-4" />
                        Continue with Free Plan
                    </button>
                </div>

                <div className="mt-6 pt-6 border-t border-[#2E3542]">
                    <p className="text-[0.8125rem] text-[#9AA4B2]">
                        Need help? Contact our support team at{' '}
                        <a href="mailto:support@sellerqi.com" className="font-semibold text-[#F2686C] hover:underline">
                            support@sellerqi.com
                        </a>
                    </p>
                </div>
            </div>
        </div>
    );
} 