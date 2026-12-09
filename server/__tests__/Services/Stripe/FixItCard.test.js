/**
 * A Fix it payment records the card the seller paid with, for the admin panel's "Card Added".
 * Pinned: brand and last 4 come from the payment method, else the charge; the first card sets
 * cardAddedAt once, a later payment updates brand/last 4 only; nothing to record and Stripe
 * errors never throw.
 */
const mockUsers = new Map();
jest.mock('../../../models/user-auth/userModel.js', () => ({
  updateOne: async (filter, update) => {
    const u = mockUsers.get(filter._id);
    if (!u || ('cardAddedAt' in filter && u.cardAddedAt != null)) return { modifiedCount: 0 };
    Object.assign(u, update.$set);
    return { modifiedCount: 1 };
  },
}));
jest.mock('../../../Services/Stripe/StripeService.js', () => ({ stripe: { paymentIntents: { retrieve: jest.fn() } } }));

const StripeService = require('../../../Services/Stripe/StripeService.js');
const { recordCardFromPurchase } = require('../../../Services/Stripe/FixItCard.js');
const retrieve = StripeService.stripe.paymentIntents.retrieve;

beforeEach(() => { mockUsers.clear(); mockUsers.set('u1', { cardAddedAt: null }); retrieve.mockReset(); });

it('records the brand and last 4 of the card, and when it was first added', async () => {
  retrieve.mockResolvedValue({ payment_method: { card: { brand: 'visa', last4: '4242' } } });
  expect(await recordCardFromPurchase({ _id: 'p1', userId: 'u1', stripePaymentIntentId: 'pi_1' })).toBe(true);
  expect(retrieve).toHaveBeenCalledWith('pi_1', { expand: ['payment_method', 'latest_charge'] });
  expect(mockUsers.get('u1')).toMatchObject({ cardBrand: 'visa', cardLast4: '4242', cardAddedAt: expect.any(Date) });
});

it('a later payment on another card updates the card but keeps when one was first added', async () => {
  retrieve.mockResolvedValueOnce({ payment_method: { card: { brand: 'visa', last4: '4242' } } });
  await recordCardFromPurchase({ _id: 'p1', userId: 'u1', stripePaymentIntentId: 'pi_1' });
  const first = mockUsers.get('u1').cardAddedAt;
  retrieve.mockResolvedValueOnce({ payment_method: 'pm_x', latest_charge: { payment_method_details: { card: { brand: 'mastercard', last4: '5555' } } } });
  await recordCardFromPurchase({ _id: 'p2', userId: 'u1', stripePaymentIntentId: 'pi_2' });
  expect(mockUsers.get('u1')).toMatchObject({ cardBrand: 'mastercard', cardLast4: '5555', cardAddedAt: first });
});

it('records nothing without a card payment, and never throws', async () => {
  expect(await recordCardFromPurchase({ _id: 'p1', userId: 'u1', stripePaymentIntentId: null })).toBe(false);
  retrieve.mockResolvedValueOnce({ payment_method: { type: 'link' } });
  expect(await recordCardFromPurchase({ _id: 'p1', userId: 'u1', stripePaymentIntentId: 'pi_1' })).toBe(false);
  retrieve.mockRejectedValueOnce(new Error('No such payment_intent'));
  expect(await recordCardFromPurchase({ _id: 'p1', userId: 'u1', stripePaymentIntentId: 'pi_1' })).toBe(false);
  expect(mockUsers.get('u1').cardAddedAt).toBeNull();
});

it('a package eStore Factory charged brings its card: Stripe is not asked', async () => {
  expect(await recordCardFromPurchase({ _id: 'p1', userId: 'u1', source: 'esf', stripePaymentIntentId: 'pi_1', cardBrand: 'amex', cardLast4: '0005' })).toBe(true);
  expect(retrieve).not.toHaveBeenCalled();
  expect(mockUsers.get('u1')).toMatchObject({ cardBrand: 'amex', cardLast4: '0005', cardAddedAt: expect.any(Date) });
  expect(await recordCardFromPurchase({ _id: 'p2', userId: 'u1', source: 'esf', cardLast4: null })).toBe(false);
});
