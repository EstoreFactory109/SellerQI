/**
 * The code email goes out from eStore Factory: display name "eStore Factory", sent from and
 * replying to eStore Factory support, and nothing in it says SellerQI.
 *
 * eStore Factory sends the sign-up / sign-in codes itself now, so those are skipped here (the
 * caller still sees success). Only the code that verifies an address added in account settings
 * (pinned to that address with fanOut: false) is still sent.
 */
const mockSendMail = jest.fn();
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: (...a) => mockSendMail(...a), verify: () => {} }) }));
jest.mock('../../../models/system/EmailLogsModel.js', () => function EmailLogs(doc) {
  Object.assign(this, doc);
  this.save = async () => {};
  this.markAsSent = async () => {};
  this.markAsFailed = async () => {};
});
jest.mock('../../../Services/Email/resolveRecipientEmail.js', () => ({ resolveRecipientEmail: async (email) => email }));

const { sendEmail } = require('../../../Services/Email/SendOtp.js');
const { SIGN_IN_MAIL_SKIPPED } = require('../../../Services/Email/esfBrand.js');

const PIN_TO_ADDRESS = { fanOut: false, agencyRedirect: false };

beforeEach(() => {
  mockSendMail.mockReset();
  mockSendMail.mockResolvedValue({ messageId: 'otp-1' });
  process.env.SELF_MAIL_ID = 'no-reply@sellerqi.com';
  delete process.env.ESF_FROM_EMAIL;
});

it('verifying an added address: sent from eStore Factory and mentions only eStore Factory', async () => {
  expect(await sendEmail('ann@acme.com', 'Ann', '123456', 'u1', PIN_TO_ADDRESS)).toBe('otp-1');
  const mail = mockSendMail.mock.calls[0][0];
  expect(mail.from).toBe('eStore Factory <support@estorefactory.com>');
  expect(mail.replyTo).toBe('support@estorefactory.com');
  expect(mail.html).toContain('123456');
  expect(mail.html).toContain('eStore Factory');
  expect(mail.html).not.toMatch(/sellerqi/i);
  expect(mail.text).toContain('123456');
  expect(mail.text).not.toMatch(/sellerqi/i);
});

it('sign-up / sign-in code: not sent, handled by eStore Factory', async () => {
  expect(await sendEmail('ann@acme.com', 'Ann', '123456')).toBe(SIGN_IN_MAIL_SKIPPED);
  expect(mockSendMail).not.toHaveBeenCalled();
});
