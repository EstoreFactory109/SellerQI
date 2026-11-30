/**
 * The email a seller gets after buying a Fix it package.
 * Pinned: it goes to the buyer, names the package and the marketplace it was bought for, says
 * how it bills (one-time, or monthly with the renewal date), links to the Tasks page, escapes
 * what the seller typed, is logged against the user, and returns false instead of throwing.
 */
const mockSendMail = jest.fn();
const mockLogs = [];
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: (...a) => mockSendMail(...a) }) }));
jest.mock('../../../models/system/EmailLogsModel.js', () => function EmailLogs(doc) {
  Object.assign(this, doc);
  mockLogs.push(this);
  this.save = async () => {};
  this.markAsSent = async () => {};
  this.markAsFailed = async () => {};
});
jest.mock('../../../models/user-auth/userModel.js', () => ({ findById: jest.fn() }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/system/FixItSubscriptionModel.js', () => ({ findOne: jest.fn() }));

const User = require('../../../models/user-auth/userModel.js');
const FixItSubscription = require('../../../models/system/FixItSubscriptionModel.js');
const { sendFixItAcknowledgementEmail } = require('../../../Services/Email/SendFixItAcknowledgementEmail.js');

const leanCatch = (value) => ({ select: () => ({ lean: () => ({ catch: () => Promise.resolve(value) }) }) });
const ann = { _id: 'u1', firstName: '<i>Ann</i>', lastName: 'Lee', email: 'ann@acme.com' };
const trial = {
  _id: 'p1', userId: 'u1', packageId: 'trial', packageName: 'Trial', tasks: 2, amount: 25, currency: 'USD',
  billing: 'one_time', paidAt: '2026-11-30T10:00:00Z', country: 'US', region: 'NA',
};

beforeEach(() => {
  mockLogs.length = 0;
  process.env.FRONTEND_URL = 'members.sellerqi.com';
  mockSendMail.mockResolvedValue({ messageId: 'ack-1' });
  User.findById.mockReturnValue(leanCatch(ann));
});

it('thanks the buyer for a one-time Trial, for their marketplace', async () => {
  expect(await sendFixItAcknowledgementEmail(trial)).toBe('ack-1');
  const mail = mockSendMail.mock.calls[0][0];
  expect(mail.to).toEqual(['ann@acme.com']);
  expect(mail.subject).toBe('Your Fix it Trial purchase for US (NA) is confirmed');
  for (const bit of ['Fix it Trial', 'US (NA)', '2 tasks', '$25', 'One-time payment', 'November 30, 2026', 'https://members.sellerqi.com/seller-central-checker/tasks']) {
    expect(mail.html).toContain(bit);
  }
  expect(mail.html).not.toMatch(/\{\{\w+\}\}/);
  expect(mail.text).toContain('Thank you for purchasing Fix it Trial for your US (NA) marketplace.');
  expect(mockLogs[0]).toMatchObject({ receiverEmail: 'ann@acme.com', receiverId: 'u1', emailType: 'OTHER' });
});

it('a monthly package says when it renews', async () => {
  FixItSubscription.findOne.mockReturnValue({ select: () => ({ lean: () => ({ catch: () => Promise.resolve({ currentPeriodEnd: '2026-12-30T00:00:00Z' }) }) }) });
  await sendFixItAcknowledgementEmail({ ...trial, packageId: 'standard', packageName: 'Standard', tasks: 30, amount: 299, billing: 'monthly', period: 1, stripeSubscriptionId: 'sub_1', country: 'AU', region: 'FE' });
  const mail = mockSendMail.mock.calls[0][0];
  expect(mail.text).toContain('Tasks: 30 tasks a month');
  expect(mail.text).toContain('Amount paid: $299/month');
  expect(mail.text).toContain('Monthly subscription, renews on December 30, 2026. Cancel anytime from the Tasks page.');
  expect(mail.subject).toContain('for AU (FE)');
});

it('escapes what the seller typed', async () => {
  await sendFixItAcknowledgementEmail(trial);
  const { html } = mockSendMail.mock.calls[0][0];
  expect(html).toContain('&lt;i&gt;Ann&lt;/i&gt;');
  expect(html).not.toContain('<i>Ann</i>');
});

it('returns false instead of throwing (no user, or SES down)', async () => {
  User.findById.mockReturnValueOnce(leanCatch(null));
  expect(await sendFixItAcknowledgementEmail(trial)).toBe(false);
  mockSendMail.mockRejectedValueOnce(new Error('SES down'));
  expect(await sendFixItAcknowledgementEmail(trial)).toBe(false);
});
