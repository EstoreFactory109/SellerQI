/**
 * The sign-up / address-verification code email goes out from eStore Factory, like the codes eStore Factory's own
 * sign-in sends: display name "eStore Factory", replies to eStore Factory support, and nothing in it says SellerQI.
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

beforeEach(() => {
  mockSendMail.mockReset();
  mockSendMail.mockResolvedValue({ messageId: 'otp-1' });
  process.env.SELF_MAIL_ID = 'no-reply@estorefactory.com';
});

it('is sent from eStore Factory and mentions only eStore Factory', async () => {
  expect(await sendEmail('ann@acme.com', 'Ann', '123456')).toBe('otp-1');
  const mail = mockSendMail.mock.calls[0][0];
  expect(mail.from).toBe('eStore Factory <no-reply@estorefactory.com>');
  expect(mail.replyTo).toBe('support@estorefactory.com');
  expect(mail.html).toContain('123456');
  expect(mail.html).toContain('eStore Factory');
  expect(mail.html).not.toMatch(/sellerqi/i);
  expect(mail.text).toContain('123456');
  expect(mail.text).not.toMatch(/sellerqi/i);
});
