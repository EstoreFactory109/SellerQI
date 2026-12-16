/**
 * A person's one Stripe customer and saved card (models/billing/BillingAccountModel.js), used by
 * every product: BidBison plans, Refunzo commission and the Fix it Checkout of eStore Factory people.
 */
const BillingAccount = require('../../models/billing/BillingAccountModel.js');
const User = require('../../models/user-auth/userModel.js');
const { ApiError } = require('../../utils/ApiError.js');

const forUser = (userId) => BillingAccount.findOne({ userId }).lean();
const forCustomer = (stripeCustomerId) => BillingAccount.findOne({ stripeCustomerId }).lean();

/**
 * The person's Stripe customer id, creating the customer the first time. Two requests racing get
 * the same customer: Stripe's idempotency key returns the same one, and the unique index keeps one row.
 */
const ensureCustomer = async (gateway, userId) => {
    const existing = await forUser(userId);
    if (existing && await gateway.customerExists(existing.stripeCustomerId)) return existing.stripeCustomerId;
    const user = await User.findById(userId).select('email firstName lastName').lean();
    if (!user) throw new ApiError(404, 'User not found.');
    const created = await gateway.createCustomer({ userId, email: user.email, name: `${user.firstName || ''} ${user.lastName || ''}`.trim() });
    if (existing) {
        // The customer was deleted in Stripe: start again with the new one (the old card went with it).
        await BillingAccount.updateOne({ _id: existing._id }, { $set: { stripeCustomerId: created.id, card: null } });
        return created.id;
    }
    try {
        await BillingAccount.create({ userId, stripeCustomerId: created.id });
    } catch (error) {
        // Another request for the same person created the row first: use it. Any other clash is a real error.
        if (error?.code !== 11000) throw error;
        const raced = await forUser(userId);
        if (!raced) throw error;
        return raced.stripeCustomerId;
    }
    return created.id;
};

/** The saved card, as the pages show it. */
const publicCard = (card) => (card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : null);

const savedCard = async (userId) => (await forUser(userId))?.card ?? null;

/** Keeps the card's payment method id when the new copy does not know it (a card read off a subscription). */
const saveCard = async (userId, card, stripePaymentMethodId = null) => {
    const current = await savedCard(userId);
    const keepId = !stripePaymentMethodId && current && current.last4 === card.last4 && current.brand === card.brand;
    await BillingAccount.updateOne({ userId }, {
        $set: {
            card: {
                brand: String(card.brand).slice(0, 16), last4: card.last4, expMonth: card.expMonth ?? null, expYear: card.expYear ?? null,
                stripePaymentMethodId: stripePaymentMethodId || (keepId ? current.stripePaymentMethodId : null),
            },
        },
    });
    // Refunzo commission that was waiting for a card is due now.
    if (stripePaymentMethodId || keepId) {
        try {
            await require('./RefunzoCommissionService.js').releaseAwaitingCard(userId);
        } catch (error) {
            require('../../utils/Logger.js').warn(`[Billing] could not release Refunzo invoices waiting for a card of ${userId}: ${error.message}`);
        }
    }
};

module.exports = { forUser, forCustomer, ensureCustomer, publicCard, savedCard, saveCard };
