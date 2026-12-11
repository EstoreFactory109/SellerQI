/**
 * Fix it packages billed by eStore Factory (accounts it provisioned).
 * Pinned: the Tasks page's purchase goes to eStore Factory and answers with the success page;
 * 3-D Secure carries what Stripe.js needs; a declined card and "no card" read as the seller should;
 * a pushed paid period is recorded once (with its card) and runs the after-payment work; a refund
 * marks it; subscription states apply in order (a late older one is ignored) and a cancellation
 * tells support; objects eStore Factory billed are recognised so SellerQI's own webhook skips them.
 */
const mockDb = { users: [], purchases: [], subs: [] };
const mockCalls = { esf: [], background: [], cancelNotices: [], zoho: [], enrolled: [], logs: [] };
let mockEsfAnswer = null;

const mockLean = (value) => ({ lean: async () => value, select: () => ({ lean: async () => value }) });
const mockMatch = (row, filter) => Object.entries(filter).every(([key, value]) => {
  if (key === '$or') return value.some((f) => mockMatch(row, f));
  if (value && typeof value === 'object' && '$lt' in value) return row[key] < value.$lt;
  return String(row[key] ?? null) === String(value ?? null);
});

jest.mock('../../../models/user-auth/userModel.js', () => ({
  findOne: (filter) => mockLean(mockDb.users.find((u) => mockMatch(u, filter)) || null),
  findById: (id) => mockLean(mockDb.users.find((u) => u._id === id) || null),
}));
jest.mock('../../../models/system/FixItPurchaseModel.js', () => ({
  findOneAndUpdate: async (filter, update) => {
    let row = mockDb.purchases.find((p) => mockMatch(p, filter));
    const existed = Boolean(row);
    if (!row) {
      row = { _id: `fp${mockDb.purchases.length + 1}`, amountRefunded: 0, ...update.$setOnInsert };
      mockDb.purchases.push(row);
    }
    return { value: row, lastErrorObject: { updatedExisting: existed } };
  },
  updateOne: async (filter, update) => { Object.assign(mockDb.purchases.find((p) => mockMatch(p, filter)), update.$set); },
}));
jest.mock('../../../models/system/FixItSubscriptionModel.js', () => ({
  findOne: (filter) => mockLean(mockDb.subs.find((s) => mockMatch(s, filter)) || null),
  findOneAndUpdate: (filter, update, opts) => ({
    lean: async () => {
      let row = mockDb.subs.find((s) => mockMatch(s, filter));
      if (!row && !opts.upsert) return null;
      if (!row) { row = { _id: `fs${mockDb.subs.length + 1}`, cancelNotifiedAt: null, ...update.$setOnInsert }; mockDb.subs.push(row); }
      Object.assign(row, update.$set);
      return { ...row };
    },
  }),
}));
jest.mock('../../../models/system/PaymentLogsModel.js', () => ({ logEvent: async (row) => { mockCalls.logs.push(row); } }));
jest.mock('../../../Services/Stripe/FixItCheckoutService.js', () => ({
  runInBackground: (id) => { mockCalls.background.push(id); },
  frontendBase: () => 'https://sqi.example.com',
}));
jest.mock('../../../Services/Stripe/FixItSubscriptionService.js', () => ({ notifyCancellationOnce: async (doc) => { mockCalls.cancelNotices.push(doc.stripeSubscriptionId); } }));
jest.mock('../../../Services/Stripe/FixItZohoService.js', () => ({ onSubscriptionChanged: async (doc) => { mockCalls.zoho.push(doc.status); } }));
jest.mock('../../../Services/Stripe/FixItEsfClient.js', () => ({ enroll: async (id) => { mockCalls.enrolled.push(id); } }));
jest.mock('../../../Services/Stripe/FixItEsfAccess.js', () => ({ isShared: async () => false }));
jest.mock('../../../Services/Esf/EsfBillingInProcess.js', () => ({
  canCallEsf: () => true,
  baseUrl: () => 'https://app.example.com',
  callEsf: async (method, path, opts) => {
    mockCalls.esf.push({ method, path, ...opts });
    if (mockEsfAnswer instanceof Error) throw mockEsfAnswer;
    return mockEsfAnswer;
  },
}));

const { ApiError } = require('../../../utils/ApiError.js');
const billing = require('../../../Services/Stripe/FixItEsfBilling.js');

const SF = '11111111-1111-4111-8111-111111111111';
const PID = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';
const outcome = (over) => ({ status: 'paid', packageId: 'trial', billing: 'one_time', purchaseId: PID, subscriptionId: null, clientSecret: null, publishableKey: null, message: null, ...over });
const pushedPurchase = (over) => ({
  purchaseId: PID, packageId: 'trial', billing: 'one_time', country: 'US', region: 'NA', status: 'paid', amount: 25, currency: 'USD', amountRefunded: 0,
  period: null, paidAt: '2026-12-01T10:00:00.000Z', stripePaymentIntentId: 'pi_1', card: { brand: 'visa', last4: '4242' }, context: { openTasks: 12 }, ...over,
});
const pushedSub = (over) => ({
  seq: 5, esfSubscriptionId: SID, stripeSubscriptionId: 'sub_1', packageId: 'standard', priceUsd: 299, country: 'US', region: 'NA',
  status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: '2027-01-01T00:00:00.000Z', startedAt: '2026-12-01T00:00:00.000Z', canceledAt: null, endedAt: null, ...over,
});

beforeEach(() => {
  mockDb.users = [{ _id: 'u1', sfUserId: SF }, { _id: 'u2', sfUserId: null }];
  mockDb.purchases = [];
  mockDb.subs = [];
  for (const key of Object.keys(mockCalls)) mockCalls[key] = [];
  mockEsfAnswer = null;
});

describe('the Tasks page, for an account eStore Factory bills', () => {
  it('knows which accounts eStore Factory bills', async () => {
    expect(await billing.esfPersonOf('u1')).toBe(SF);
    expect(await billing.esfPersonOf('u2')).toBeNull();
  });

  it('buys on the card saved at eStore Factory and goes to the success page', async () => {
    mockEsfAnswer = outcome();
    const out = await billing.purchase('u1', SF, { packageId: 'trial', country: 'US', region: 'NA', openTasks: '12', monthlyRecoverable: 900, atStakeCurrency: '$' });
    expect(mockCalls.esf[0]).toEqual({ method: 'POST', path: '/billing/sellerqi/purchases', body: {
      sfUserId: SF, packageId: 'trial', country: 'US', region: 'NA', context: { openTasks: 12, monthlyRecoverable: 900, atStakeCurrency: '$' },
    } });
    expect(out).toEqual({ url: `https://sqi.example.com/fix-it/success?esf=p%3A${PID}`, billedBy: 'esf', status: 'paid' });
    expect(mockCalls.enrolled).toEqual(['u1']);
  });

  it('3-D Secure: hands the success page what Stripe.js needs', async () => {
    mockEsfAnswer = outcome({ status: 'requires_action', clientSecret: 'pi_1_secret', publishableKey: 'pk_test', packageId: 'standard', billing: 'monthly', purchaseId: null, subscriptionId: SID });
    const out = await billing.purchase('u1', SF, { packageId: 'standard', country: 'US', region: 'NA' });
    expect(out.url).toBe(`https://sqi.example.com/fix-it/success?esf=s%3A${SID}`);
    expect(out.action).toEqual({ clientSecret: 'pi_1_secret', publishableKey: 'pk_test' });
    expect(mockCalls.enrolled).toEqual([]);
  });

  it('a declined card, no card at eStore Factory, and a package already bought read as the seller should', async () => {
    mockEsfAnswer = outcome({ status: 'failed', message: 'Your card was declined.' });
    await expect(billing.purchase('u1', SF, { packageId: 'trial', country: 'US', region: 'NA' })).rejects.toMatchObject({ statusCode: 402, message: 'Your card was declined.' });

    // No card yet: off to eStore Factory's card page, which comes back to the Tasks page (nothing is charged there).
    mockEsfAnswer = Object.assign(new ApiError(400, 'A saved card is required.'), { code: 'PAYMENT_METHOD_REQUIRED' });
    const card = await billing.purchase('u1', SF, { packageId: 'trial', country: 'US', region: 'NA' });
    expect(card).toEqual({ billedBy: 'esf', status: 'card_required', url: `https://app.example.com/payment-method/?return=${encodeURIComponent('https://sqi.example.com/seller-central-checker/tasks?fixit=card-saved')}` });

    mockEsfAnswer = Object.assign(new ApiError(409, "You've already used the Fix it Trial for US (NA)."), { code: 'PACKAGE_UNAVAILABLE' });
    await expect(billing.purchase('u1', SF, { packageId: 'trial', country: 'US', region: 'NA' })).rejects.toMatchObject({ statusCode: 409 });

    await expect(billing.purchase('u1', SF, { packageId: 'gold', country: 'US', region: 'NA' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(billing.purchase('u1', SF, { packageId: 'trial' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('the success page: paid, still waiting for the bank, and a bad reference', async () => {
    mockDb.subs.push({ _id: 'fs1', esfSubscriptionId: SID, currentPeriodEnd: new Date('2027-01-01') });
    mockEsfAnswer = outcome({ packageId: 'standard', billing: 'monthly', purchaseId: null, subscriptionId: SID });
    const paid = await billing.confirm('u1', SF, `s:${SID}`);
    expect(mockCalls.esf[0].body).toEqual({ sfUserId: SF, subscriptionId: SID });
    expect(paid).toMatchObject({ status: 'paid', esfAccessShared: false, purchase: { billing: 'monthly', packageName: 'Standard', tasks: 30, amount: 299, renewsAt: new Date('2027-01-01') } });

    mockEsfAnswer = outcome({ status: 'requires_action', clientSecret: 'cs', publishableKey: 'pk' });
    expect(await billing.confirm('u1', SF, `p:${PID}`)).toEqual({ status: 'requires_action', action: { clientSecret: 'cs', publishableKey: 'pk' } });
    mockEsfAnswer = outcome({ status: 'processing' });
    expect(await billing.confirm('u1', SF, `p:${PID}`)).toEqual({ status: 'processing' });
    await expect(billing.confirm('u1', SF, 'cs_123')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('availability, the subscription list, cancel and resume are eStore Factory\'s', async () => {
    mockEsfAnswer = { country: 'US', region: 'NA', packages: { trial: { available: false, reason: 'purchased' } } };
    expect(await billing.availability(SF, 'US', 'NA')).toBe(mockEsfAnswer);
    expect(mockCalls.esf[0]).toEqual({ method: 'GET', path: '/billing/sellerqi/availability', query: { sfUserId: SF, country: 'US', region: 'NA' } });
    expect((await billing.availability(SF, null, null)).packages.trial.available).toBe(true);
    mockEsfAnswer = [];
    await billing.listSubscriptions(SF);
    await billing.setCancelAtPeriodEnd(SF, SID, true);
    await billing.setCancelAtPeriodEnd(SF, SID, false);
    expect(mockCalls.esf.slice(1).map((c) => c.path)).toEqual(['/billing/sellerqi/subscriptions', `/billing/sellerqi/subscriptions/${SID}/cancel`, `/billing/sellerqi/subscriptions/${SID}/resume`]);
    expect(() => billing.setCancelAtPeriodEnd(SF, 'not-an-id', true)).toThrow(ApiError);
  });
});

describe('what eStore Factory pushes', () => {
  it('a paid period is recorded once, with its card and context, and runs the after-payment work', async () => {
    const first = await billing.applyPurchase(SF, pushedPurchase());
    const again = await billing.applyPurchase(SF, pushedPurchase());
    expect(first).toEqual({ purchaseId: 'fp1', created: true });
    expect(again.created).toBe(false);
    expect(mockDb.purchases).toHaveLength(1);
    expect(mockDb.purchases[0]).toMatchObject({
      userId: 'u1', source: 'esf', stripeSessionId: `esf:${PID}`, packageName: 'Trial', tasks: 2, status: 'paid', amount: 25,
      cardBrand: 'visa', cardLast4: '4242', openTasks: 12, billing: 'one_time', period: null,
    });
    expect(mockCalls.logs).toHaveLength(1);
    expect(mockCalls.background).toEqual(['fp1', 'fp1']); // each step inside is claimed once
  });

  it('a month of a subscription keeps its number', async () => {
    await billing.applyPurchase(SF, pushedPurchase({ packageId: 'standard', billing: 'monthly', period: 3, amount: 299, stripeSubscriptionId: 'sub_1' }));
    expect(mockDb.purchases[0]).toMatchObject({ billing: 'monthly', period: 3, stripeSubscriptionId: 'sub_1', tasks: 30 });
  });

  it('a refund marks the purchase and starts no work', async () => {
    await billing.applyPurchase(SF, pushedPurchase());
    await billing.applyPurchase(SF, pushedPurchase({ status: 'refunded', amountRefunded: 25, refundedAt: '2026-12-03T00:00:00.000Z' }));
    expect(mockDb.purchases[0]).toMatchObject({ status: 'refunded', amountRefunded: 25 });
    expect(mockCalls.background).toEqual(['fp1']);
  });

  it('refuses what it cannot record: an unknown person, package or state', async () => {
    await expect(billing.applyPurchase('99999999-9999-4999-8999-999999999999', pushedPurchase())).rejects.toMatchObject({ statusCode: 404 });
    await expect(billing.applyPurchase(SF, pushedPurchase({ packageId: 'gold' }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(billing.applyPurchase(SF, pushedPurchase({ status: 'pending' }))).rejects.toMatchObject({ statusCode: 400 });
    expect(mockDb.purchases).toHaveLength(0);
  });

  it('subscription states apply in order; a late older one is ignored', async () => {
    expect(await billing.applySubscription(SF, pushedSub({ seq: 5 }))).toEqual({ applied: true, subscriptionId: 'fs1' });
    expect(mockDb.subs[0]).toMatchObject({ userId: 'u1', source: 'esf', esfSubscriptionId: SID, packageName: 'Standard', tasks: 30, status: 'active', esfSeq: 5 });
    await billing.applySubscription(SF, pushedSub({ seq: 7, status: 'past_due' }));
    expect(await billing.applySubscription(SF, pushedSub({ seq: 6, status: 'active' }))).toEqual({ applied: false, reason: 'stale' });
    expect(mockDb.subs[0].status).toBe('past_due');
    expect(mockCalls.zoho).toEqual(['active', 'past_due']);
  });

  it('a cancellation tells support (once per cancellation, by the shared notice)', async () => {
    await billing.applySubscription(SF, pushedSub({ seq: 1 }));
    await billing.applySubscription(SF, pushedSub({ seq: 2, cancelAtPeriodEnd: true }));
    expect(mockCalls.cancelNotices).toEqual(['sub_1']);
    await billing.applySubscription(SF, pushedSub({ seq: 3, cancelAtPeriodEnd: false }));
    expect(mockDb.subs[0].cancelNotifiedAt).toBeNull(); // a new cancellation later is reported again
  });

  it('a subscription can only be the trial-less monthly packages of the person who owns it', async () => {
    await expect(billing.applySubscription(SF, pushedSub({ packageId: 'trial' }))).rejects.toMatchObject({ statusCode: 400 });
    mockDb.subs.push({ _id: 'fs9', stripeSubscriptionId: 'sub_1', userId: 'someone-else', esfSeq: null });
    await expect(billing.applySubscription(SF, pushedSub())).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('SellerQI\'s own Stripe webhook', () => {
  it('recognises what eStore Factory billed: the object, an invoice of its subscription, a subscription', () => {
    expect(billing.isEsfBilled({ metadata: { esfUserId: SF, purchaseType: 'fixit' } })).toBe(true);
    expect(billing.isEsfBilled({ parent: { subscription_details: { metadata: { esfUserId: SF } } } })).toBe(true);
    expect(billing.isEsfBilled({ lines: { data: [{ metadata: { esfUserId: SF } }] } })).toBe(true);
    expect(billing.isEsfBilled({ metadata: { userId: 'u1', purchaseType: 'fixit' } })).toBe(false);
    expect(billing.isEsfBilled(null)).toBe(false);
  });
});
