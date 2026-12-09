/**
 * Records that a seller added a card, from a paid Fix it package: the admin accounts list then
 * shows them as "Card Added" with the brand and last 4 (server/utils/accountStatus.js).
 *
 * Read from the payment itself (its payment method, else its charge) — Stripe is not asked to
 * keep the card. cardAddedAt is set once (the first card); brand and last 4 follow the latest
 * payment, so a renewal on a new card shows the new one. Never throws.
 */
const StripeService = require('./StripeService.js');
const UserModel = require('../../models/user-auth/userModel.js');
const logger = require('../../utils/Logger.js');

const idOf = (v) => (typeof v === 'string' ? v : v?.id || null);

/** { brand, last4 } of the card a payment intent was paid with, or null (not a card). */
const cardOfPaymentIntent = async (paymentIntentId) => {
    const pi = await StripeService.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['payment_method', 'latest_charge'] });
    const card = (pi?.payment_method && typeof pi.payment_method === 'object' ? pi.payment_method.card : null)
        || (pi?.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge.payment_method_details?.card : null);
    return card?.last4 ? { brand: card.brand || null, last4: String(card.last4) } : null;
};

/**
 * @param {{ _id, userId, stripePaymentIntentId, paidAt?, source?, cardBrand?, cardLast4? }} purchase  a paid FixItPurchase
 * @returns {Promise<boolean>} whether a card was recorded
 */
const recordCardFromPurchase = async (purchase) => {
    const paymentIntentId = idOf(purchase?.stripePaymentIntentId);
    // eStore Factory charged it and sent the card along: nothing to ask Stripe.
    const esf = purchase?.source === 'esf';
    if (!purchase?.userId || (!esf && !paymentIntentId)) return false;
    try {
        const card = esf
            ? (purchase.cardLast4 ? { brand: purchase.cardBrand || null, last4: String(purchase.cardLast4) } : null)
            : await cardOfPaymentIntent(paymentIntentId);
        if (!card) return false;
        await UserModel.updateOne({ _id: purchase.userId, cardAddedAt: null }, { $set: { cardAddedAt: purchase.paidAt ? new Date(purchase.paidAt) : new Date() } });
        await UserModel.updateOne({ _id: purchase.userId }, { $set: { cardBrand: card.brand, cardLast4: card.last4 } });
        logger.info(`[FixItCard] ${purchase.userId}: card ${card.brand || ''} •••• ${card.last4} recorded from purchase ${purchase._id}`);
        return true;
    } catch (error) {
        logger.warn(`[FixItCard] could not read the card of purchase ${purchase._id}: ${error.message}`);
        return false;
    }
};

module.exports = { recordCardFromPurchase, cardOfPaymentIntent };
