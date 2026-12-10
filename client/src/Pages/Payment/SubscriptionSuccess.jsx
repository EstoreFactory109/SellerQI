import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import stripeService from '../../services/stripeService';

export default function SubscriptionSuccess() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const [loading, setLoading] = useState(true);
    const [status, setStatus] = useState('processing');
    const [planType, setPlanType] = useState('');

    useEffect(() => {
        const processPayment = async () => {
            try {
                const sessionId = searchParams.get('session_id');
                const gateway = searchParams.get('gateway');
                
                if (gateway === 'razorpay') {
                    // Razorpay payment was already verified in the payment flow
                    // Just show success and redirect
                    setPlanType('PRO');
                    setStatus('success');
                    
                    // Clear any intended plan/package from localStorage
                    localStorage.removeItem('intendedPlan');
                    localStorage.removeItem('intendedPackage');
                    localStorage.removeItem('intendedCountry');
                    localStorage.removeItem('previousPlan');
                    
                    // Check if this is an upgrade or new signup from URL params
                    const isTrialUpgrade = searchParams.get('isTrialUpgrade') === 'true';
                    const isUpgrade = searchParams.get('isUpgrade') === 'true';
                    const isNewSignup = searchParams.get('isNewSignup') === 'true';
                    
                    // Redirect based on payment context
                    setTimeout(() => {
                        if (isTrialUpgrade || isUpgrade) {
                            // User upgraded (from trial or LITE) → redirect to dashboard
                            navigate('/seller-central-checker/dashboard');
                        } else if (isNewSignup) {
                            // New signup payment → redirect to analyse-account page
                            navigate('/analyse-account');
                        } else {
                            // Default: if unsure, check if user already exists (upgrade) or new signup
                            // For now, default to analyse-account for safety
                            navigate('/analyse-account');
                        }
                    }, 3000);
                } else if (sessionId) {
                    // Handle Stripe payment success
                    setStatus('confirming');
                    const result = await stripeService.handlePaymentSuccess(sessionId);
                    
                    if (result.data && result.data.success) {
                        setPlanType(result.data.planType);
                        setStatus('success');
                        
                        // Clear any intended plan/package from localStorage
                        localStorage.removeItem('intendedPlan');
                        localStorage.removeItem('intendedPackage');
                        localStorage.removeItem('previousPlan');
                        
                        // Redirect based on plan type and payment context
                        setTimeout(() => {
                            if (result.data.planType === 'AGENCY') {
                                navigate('/manage-agency-users');
                            } else if (result.data.shouldGoToAnalyseAccount) {
                                // User hasn't completed first analysis yet → must set up account first
                                navigate('/analyse-account');
                            } else if (result.data.isTrialUpgrade || result.data.isUpgrade) {
                                navigate('/seller-central-checker/dashboard');
                            } else if (result.data.isNewSignup) {
                                navigate('/analyse-account');
                            } else {
                                navigate('/seller-central-checker/dashboard');
                            }
                        }, 3000);
                    } else {
                        setStatus('error');
                        // Redirect to payment failed page after a delay
                        setTimeout(() => {
                            navigate('/payment-failed?error=payment_processing_failed');
                        }, 2000);
                    }
                } else {
                    // No session ID, redirect to dashboard
                    setStatus('success');
                    // Clear any intended plan from localStorage
                    localStorage.removeItem('intendedPlan');
                    localStorage.removeItem('intendedPackage');
                    
                    // Redirect to analyse-account page
                    setTimeout(() => {
                            navigate('/analyse-account');
                    }, 3000);
                }
                
            } catch (error) {
                console.error('Error processing payment:', error);
                setStatus('error');
                
                // Redirect to payment failed page with error details
                setTimeout(() => {
                    const errorMessage = error.response?.data?.message || 'payment_processing_error';
                    navigate(`/payment-failed?error=${encodeURIComponent(errorMessage)}`);
                }, 2000);
            } finally {
                setLoading(false);
            }
        };

        processPayment();
    }, [navigate, searchParams]);

    const getStatusMessage = () => {
        switch (status) {
            case 'processing':
                return 'Processing your request...';
            case 'confirming':
                return 'Confirming your payment...';
            case 'success':
                return planType ? `Payment successful! Welcome to ${planType} plan!` : 'Welcome to SellerQI!';
            case 'error':
                return 'There was an issue processing your payment. Please contact support.';
            default:
                return 'Setting up your account...';
        }
    };

    const getRedirectMessage = () => {
        if (status === 'error') {
            return 'Redirecting to error page...';
        }
        return 'Redirecting to dashboard...';
    };

    const getIconColor = () => {
        return status === 'error' ? 'bg-[#E5484D]/15' : 'bg-[#12B76A]/15';
    };

    const getIcon = () => {
        if (status === 'error') {
            return (
                <svg className="h-9 w-9 text-[#F2686C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path>
                </svg>
            );
        }
        return (
            <svg className="h-9 w-9 text-[#12B76A]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path>
            </svg>
        );
    };

    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-[#0E1116]">
            <div className="max-w-[520px] w-full bg-[#151922] border border-[#2E3542] shadow-[0_25px_50px_rgba(0,0,0,0.4)] rounded-[18px] px-8 py-10 text-center">
                <div className="mb-6">
                    <div className={`mx-auto flex items-center justify-center h-20 w-20 rounded-full ${getIconColor()}`}>
                        {getIcon()}
                    </div>
                </div>
                
                <h1 className="text-[1.625rem] font-bold text-[#F8FAFC] mb-3">
                    {status === 'error' ? 'Payment Issue' : 'Welcome to SellerQI!'}
                </h1>
                
                <p className="text-[1rem] text-[#D5DAE1] mb-6">
                    {getStatusMessage()}
                </p>
                
                {status !== 'error' && (
                    <p className="text-[0.875rem] text-[#9AA4B2] mb-4">
                        {getRedirectMessage()}
                    </p>
                )}
                
                {getRedirectMessage()}
                
                {(loading || status !== 'error') && (
                    <div className="flex justify-center mt-4">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#E5484D]"></div>
                    </div>
                )}
            </div>
        </div>
    );
}