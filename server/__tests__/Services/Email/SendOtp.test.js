/**
 * The code email goes out from eStore Factory: display name "eStore Factory", sent from and
 * replying to eStore Factory support, and nothing in it says SellerQI.
 *
 * Every sign-up / sign-in code is sent from here (ESF_HANDLES_SIGN_IN_MAILS is off), so anyone who
 * signs in on the dashboard directly gets it: sellers, agency owners, clients, staff, and the code
 * that verifies an address added in account settings (pinned with fanOut: false).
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
  delete process.env.ESF_REPLY_TO;
});

it('verifying an added address: sent from eStore Factory and mentions only eStore Factory', async () => {
  expect(await sendEmail('ann@acme.com', 'Ann', '123456', 'u1', PIN_TO_ADDRESS)).toBe('otp-1');
  const mail = mockSendMail.mock.calls[0][0];
  expect(mail.from).toBe('eStore Factory <no-reply@estorefactory.com>');
  expect(mail.replyTo).toBe('support@estorefactory.com');
  expect(mail.html).toContain('123456');
  expect(mail.html).toContain('eStore Factory');
  expect(mail.html).not.toMatch(/sellerqi/i);
  expect(mail.text).toContain('123456');
  expect(mail.text).not.toMatch(/sellerqi/i);
});

describe('sign-up / sign-in code', () => {
  const seller = { accessType: 'user', packageType: 'PRO', isAgencyClient: false, isEsfClient: false, agencyId: null };
  const savedPages = process.env.ESF_PAGES_ORIGIN;
  beforeEach(() => { process.env.ESF_PAGES_ORIGIN = 'https://access.estorefactory.com'; });
  afterAll(() => {
    if (savedPages === undefined) delete process.env.ESF_PAGES_ORIGIN;
    else process.env.ESF_PAGES_ORIGIN = savedPages;
  });

  it('a seller also gets the code (the dashboard sends every sign-in mail, so a direct sign-in works)', async () => {
    const r = await sendEmail('ann@acme.com', 'Ann', '123456', null, { user: seller });
    expect(r).toBe('otp-1');
    expect(r).not.toBe(SIGN_IN_MAIL_SKIPPED);
    expect(mockSendMail.mock.calls[0][0].from).toBe('eStore Factory <no-reply@estorefactory.com>');
  });

  it('an agency owner signs up on the dashboard: the code is still sent, from eStore Factory', async () => {
    const owner = { ...seller, accessType: 'enterpriseAdmin', packageType: 'AGENCY' };
    expect(await sendEmail('ann@acme.com', 'Ann', '123456', null, { user: owner })).toBe('otp-1');
    expect(mockSendMail.mock.calls[0][0].from).toBe('eStore Factory <no-reply@estorefactory.com>');
    expect(mockSendMail.mock.calls[0][0].html).not.toMatch(/sellerqi/i);
  });

  it('agency and eStore Factory clients and staff still get their code', async () => {
    for (const user of [{ ...seller, isAgencyClient: true }, { ...seller, agencyId: 'a1' }, { ...seller, isEsfClient: true }, { ...seller, accessType: 'esfUser' }]) {
      expect(await sendEmail('ann@acme.com', 'Ann', '123456', null, { user })).toBe('otp-1');
    }
    expect(mockSendMail).toHaveBeenCalledTimes(4);
  });

  it('while the eStore Factory pages are off (local, staging), every code is sent', async () => {
    delete process.env.ESF_PAGES_ORIGIN;
    expect(await sendEmail('ann@acme.com', 'Ann', '123456', null, { user: seller })).toBe('otp-1');
  });

  it('a caller that does not name the account still sends the code', async () => {
    expect(await sendEmail('ann@acme.com', 'Ann', '123456')).toBe('otp-1');
  });
});
