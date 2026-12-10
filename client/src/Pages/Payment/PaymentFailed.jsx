import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CreditCard, RefreshCcw } from 'lucide-react';

export default function PaymentFailed() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const [errorMessage, setErrorMessage] = useState('');

    useEffect(() => {
        // Clear any intended plan from localStorage
        localStorage.removeItem('intendedPlan');

        // Get error details from URL params if available
        const error = searchParams.get('error');
        const errorDescription = searchParams.get('error_description');
        
        if (errorDescription) {
            setErrorMessage(errorDescription);
        } else if (error) {
            setErrorMessage(error);
        } else {
            setErrorMessage('Your payment could not be processed at this time.');
        }
    }, [searchParams]);

    const commonErrors = {
        'card_declined': 'Your card was declined. Please try a different payment method.',
        'insufficient_funds': 'Insufficient funds. Please check your account balance.',
        'expired_card': 'Your card has expired. Please use a different card.',
        'incorrect_cvc': 'The CVC code is incorrect. Please check and try again.',
        'processing_error': 'A processing error occurred. Please try again.',
        'authentication_required': 'Additional authentication is required. Please try again.'
    };

    const getErrorMessage = () => {
        const error = searchParams.get('error');
        return commonErrors[error] || errorMessage || 'Your payment could not be processed at this time.';
    };

    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-[#0E1116]">
            <div className="max-w-[468px] w-full bg-[#151922] border border-[#2E3542] shadow-[0_25px_50px_rgba(0,0,0,0.4)] rounded-[18px] px-8 py-10 text-center">
                <div className="mb-6">
                    <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-[#E5484D]/15">
                        <AlertCircle className="h-9 w-9 text-[#F2686C]" />
                    </div>
                </div>
                
                <h1 className="text-[1.625rem] font-bold text-[#F8FAFC] mb-3">
                    Payment Failed
                </h1>
                
                <p className="text-[1rem] text-[#D5DAE1] mb-6">
                    {getErrorMessage()}
                </p>

                <div className="bg-[#E5484D]/10 border border-[#E5484D]/30 rounded-[10px] p-4 mb-6">
                    <h3 className="text-[0.875rem] font-semibold text-[#F2686C] mb-2">Common solutions:</h3>
                    <ul className="text-[0.8125rem] text-[#F2686C] space-y-1 text-left">
                        <li>• Check your card details and billing address</li>
                        <li>• Ensure you have sufficient funds</li>
                        <li>• Try a different payment method</li>
                        <li>• Contact your bank if the issue persists</li>
                    </ul>
                </div>
                
                <div className="space-y-3">
                    <button
                        onClick={() => navigate('/pricing')}
                        className="w-full bg-[#E5484D] hover:bg-[#DC3E42] hover:-translate-y-px text-white text-[0.875rem] font-bold py-3 px-4 rounded-full transition duration-200 flex items-center justify-center gap-2"
                    >
                        <RefreshCcw className="w-4 h-4" />
                        Try Again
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
                        Still having trouble? Contact our support team at{' '}
                        <a href="mailto:support@sellerqi.com" className="font-semibold text-[#F2686C] hover:underline">
                            support@sellerqi.com
                        </a>
                    </p>
                </div>
            </div>
        </div>
    );
} 