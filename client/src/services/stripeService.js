import axiosInstance from '../config/axios.config.js';
import { rememberAction, refOfUrl } from '../utils/esfPayment.js';

class StripeService {
    constructor() {
        this.publishableKey = null;
    }

    /**
     * Get Stripe configuration including publishable key
     */
    async getConfig() {
        try {
            const response = await axiosInstance.get('/app/stripe/config');
            this.publishableKey = response.data.data.publishableKey;
            return response.data.data;
        } catch (error) {
            console.error('Error getting Stripe config:', error);
            throw error;
        }
    }

    /**
     * Create checkout session and redirect to Stripe
     * @param {string} planType - Plan type (PRO or AGENCY)
     * @param {string} [couponCode] - Optional coupon/promo code to apply automatically
     * @param {number} [trialPeriodDays] - Optional trial period in days (only for PRO plan)
     * @param {string} [currency] - Optional currency hint ('inr' for Indian pricing)
     */
    async createCheckoutSession(planType, couponCode = null, trialPeriodDays = null, currency = null) {
        try {
            const requestBody = { planType };
            if (couponCode) {
                requestBody.couponCode = couponCode;
            }
            // Add trial period for PRO plan only
            if (trialPeriodDays && trialPeriodDays > 0 && planType === 'PRO') {
                requestBody.trialPeriodDays = trialPeriodDays;
            }
            if (currency) {
                requestBody.currency = currency;
            }
            
            const response = await axiosInstance.post('/app/stripe/create-checkout-session', requestBody);

            const { url } = response.data.data;
            
            // Redirect to Stripe checkout
            window.location.href = url;
            
            return response.data;
        } catch (error) {
            console.error('Error creating checkout session:', error);
            throw error;
        }
    }

    /**
     * Buy a "Fix it" package: the server prices it and returns a Stripe Checkout URL, which we
     * go to. The context (open tasks, what they are worth) is passed on to the support team.
     */
    async startFixItCheckout({ packageId, openTasks, monthlyRecoverable, atStakeCurrency }) {
        const response = await axiosInstance.post('/app/stripe/fix-it/checkout', {
            packageId, openTasks, monthlyRecoverable, atStakeCurrency,
        });
        const data = response.data.data;
        // Billed by eStore Factory: no Checkout page. If the bank wants the buyer's approval, the
        // success page asks for it (utils/esfPayment.js).
        if (data.action) rememberAction(refOfUrl(data.url), data.action);
        window.location.href = data.url;
        return data;
    }

    /**
     * Which Fix it packages the selected marketplace (X-Marketplace header) can still buy:
     * { country, region, packages: { trial|standard|accelerated: { available, reason } } }.
     */
    async getFixItAvailability() {
        const response = await axiosInstance.get('/app/stripe/fix-it/availability');
        return response.data.data;
    }

    /** The seller's Fix it subscriptions (Standard/Accelerated) in every marketplace. */
    async getFixItSubscriptions() {
        const response = await axiosInstance.get('/app/stripe/fix-it/subscriptions');
        return response.data.data || [];
    }

    /** Cancel one subscription at the end of its paid month. Returns it, updated. */
    async cancelFixItSubscription(id) {
        const response = await axiosInstance.post(`/app/stripe/fix-it/subscriptions/${encodeURIComponent(id)}/cancel`);
        return response.data.data;
    }

    /** Undo a cancellation before the month ends. */
    async resumeFixItSubscription(id) {
        const response = await axiosInstance.post(`/app/stripe/fix-it/subscriptions/${encodeURIComponent(id)}/resume`);
        return response.data.data;
    }

    /** Stripe's portal, to update the card a subscription is charged to. */
    async openFixItBillingPortal(id) {
        const response = await axiosInstance.post(`/app/stripe/fix-it/subscriptions/${encodeURIComponent(id)}/portal`);
        window.location.href = response.data.data.url;
    }

    /**
     * The access guide's "Completed" button: the buyer has shared Seller Central access with
     * eStore Factory. Returns { esfAccessSharedAt }.
     */
    async markEsfAccessShared() {
        const response = await axiosInstance.post('/app/stripe/fix-it/esf-access');
        return response.data.data;
    }

    /** After Stripe sends the seller back: { status: 'paid'|'processing', purchase? }. */
    async confirmFixItPurchase(sessionId) {
        const response = await axiosInstance.get('/app/stripe/fix-it/confirm', { params: { session_id: sessionId } });
        return response.data.data;
    }

    /**
     * The same for a package eStore Factory billed (?esf=<ref>):
     * { status: 'paid'|'processing'|'requires_action'|'failed', purchase?, action?, message? }.
     */
    async confirmEsfFixItPurchase(ref) {
        const response = await axiosInstance.get('/app/stripe/fix-it/confirm', { params: { esf: ref } });
        return response.data.data;
    }

    /**
     * Handle payment success
     */
    async handlePaymentSuccess(sessionId) {
        try {
            const response = await axiosInstance.get(`/app/stripe/payment-success?session_id=${sessionId}`);
            return response.data;
        } catch (error) {
            console.error('Error handling payment success:', error);
            throw error;
        }
    }

    /**
     * Get user subscription details
     */
    async getSubscription() {
        try {
            const response = await axiosInstance.get('/app/stripe/subscription');
            return response.data.data;
        } catch (error) {
            console.error('Error getting subscription:', error);
            throw error;
        }
    }

    /**
     * Cancel subscription
     * @param {boolean} cancelAtPeriodEnd
     * @param {Object} [extra] - Optional cancellation feedback: { reason, feedback, wantsProductUpdates }
     */
    async cancelSubscription(cancelAtPeriodEnd = true, extra = {}) {
        try {
            const response = await axiosInstance.post('/app/stripe/cancel-subscription', {
                cancelAtPeriodEnd,
                ...extra
            });
            return response.data;
        } catch (error) {
            console.error('Error cancelling subscription:', error);
            throw error;
        }
    }

    /**
     * Reactivate subscription
     */
    async reactivateSubscription() {
        try {
            const response = await axiosInstance.post('/app/stripe/reactivate-subscription');
            return response.data;
        } catch (error) {
            console.error('Error reactivating subscription:', error);
            throw error;
        }
    }

    /**
     * Get payment history
     */
    async getPaymentHistory() {
        try {
            const response = await axiosInstance.get('/app/stripe/payment-history');
            return response.data.data.paymentHistory;
        } catch (error) {
            console.error('Error getting payment history:', error);
            throw error;
        }
    }

    /**
     * Get invoice download URL
     * @param {string} paymentIntentId - Stripe payment intent ID or invoice ID
     * @returns {Promise<{invoiceUrl: string, invoicePdf: string}>}
     */
    async getInvoiceDownloadUrl(paymentIntentId) {
        try {
            const response = await axiosInstance.get(`/app/stripe/invoice-download?paymentIntentId=${paymentIntentId}`);
            return response.data.data;
        } catch (error) {
            console.error('Error getting invoice download URL:', error);
            throw error;
        }
    }

    /**
     * Download invoice
     * @param {string} paymentIntentId - Stripe payment intent ID or invoice ID
     */
    async downloadInvoice(paymentIntentId) {
        try {
            const invoiceData = await this.getInvoiceDownloadUrl(paymentIntentId);
            
            // Prefer PDF URL, fallback to hosted invoice URL
            const downloadUrl = invoiceData.invoicePdf || invoiceData.invoiceUrl;
            
            if (downloadUrl) {
                // Open in new tab for download
                window.open(downloadUrl, '_blank');
                return { success: true, url: downloadUrl };
            } else {
                throw new Error('Invoice URL not available');
            }
        } catch (error) {
            console.error('Error downloading invoice:', error);
            throw error;
        }
    }

    /**
     * Check if plan requires payment
     */
    isPaymentRequired(planType) {
        return ['PRO', 'AGENCY'].includes(planType);
    }
}

export default new StripeService(); 