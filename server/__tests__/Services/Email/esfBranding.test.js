/**
 * Every mail reads as coming from eStore Factory.
 *
 * Pinned for every sender: From is "eStore Factory <support@estorefactory.com>" (ESF_FROM_EMAIL
 * overrides the address), the html shows the eStore Factory logo as an inline (cid) attachment,
 * the colours are eStore Factory's red, and the product name appears nowhere a reader sees it:
 * not in the subject, the html (link and image addresses aside) or the text (web addresses aside).
 * Sign-up / sign-in codes and password reset links of the sellers eStore Factory signs in are
 * sent by eStore Factory itself: those senders skip. Agency owners (who sign up on the dashboard)
 * and the code that verifies an address added in settings still get theirs, branded the same way.
 */
const mockSendMail = jest.fn();
jest.mock('nodemailer', () => ({
  createTransport: () => ({ sendMail: (...a) => mockSendMail(...a), verify: () => {} }),
}));
jest.mock('../../../models/system/EmailLogsModel.js', () => function EmailLogs(doc) {
  Object.assign(this, doc);
  this.save = async () => {};
  this.markAsSent = async () => {};
  this.markAsFailed = async () => {};
});
jest.mock('../../../Services/Email/resolveRecipientEmail.js', () => ({ resolveRecipientEmail: async (email) => email }));

// Any query chain (select/lean/sort/catch...) that resolves to `value`.
const mockChain = (value) => {
  const c = {
    then: (res, rej) => Promise.resolve(value).then(res, rej),
    catch: () => c,
  };
  ['select', 'lean', 'sort', 'limit', 'populate', 'exec'].forEach((k) => { c[k] = () => c; });
  return c;
};
const mockUser = {
  _id: 'u1', firstName: 'Ann', lastName: 'Lee', email: 'ann@acme.com', phone: '+15550101234', whatsapp: '+15550101234',
  packageType: 'PRO', isEsfClient: true,
};
jest.mock('../../../models/user-auth/userModel.js', () => ({ findById: () => mockChain(mockUser), findOne: () => mockChain(mockUser) }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: () => mockChain({ brand: 'Acme', sellerAccount: [{ country: 'US', region: 'NA' }] }) }));
jest.mock('../../../models/system/FixItPurchaseModel.js', () => ({ find: () => mockChain([]) }));
jest.mock('../../../models/system/FixItSubscriptionModel.js', () => ({ findOne: () => mockChain({ currentPeriodEnd: new Date('2027-01-18') }) }));

const E = (f) => require(`../../../Services/Email/${f}`);
const { SIGN_IN_MAIL_SKIPPED, ESF_LOGO_CID } = E('esfBrand.js');

const alertsPayload = {
  productContentChange: { count: 1, products: [{ asin: 'B0TEST0001', sku: 'SKU-1' }] },
  negativeReviews: { count: 1, products: [{ asin: 'B0TEST0002', rating: 3.4 }] },
  buyBoxMissing: { count: 1, products: [{ asin: 'B0TEST0003' }] },
  salesDrop: { count: 1, drops: [{ date: '2026-12-10', previousDate: '2026-12-09', revenueDropPct: 30 }] },
  lowInventory: { count: 1, products: [{ asin: 'B0TEST0004' }] },
  strandedInventory: { count: 1, products: [{ asin: 'B0TEST0005' }] },
  inboundShipment: { count: 1, products: [{ asin: 'B0TEST0006' }] },
};
const purchase = {
  _id: 'p1', userId: 'u1', packageName: 'Standard', tasks: 10, amount: 299, currency: 'usd', billing: 'monthly', period: 1,
  country: 'US', region: 'NA', stripeSubscriptionId: 'sub_1', paidAt: new Date('2026-12-18'),
};
const link = 'https://app.sellerqi.com/x?token=T';

const SENDERS = [
  ['otp (address added in settings)', () => E('SendOtp.js').sendEmail('ann@acme.com', 'Ann', '123456', 'u1', { fanOut: false, agencyRedirect: false })],
  ['otp (agency owner sign-up)', () => E('SendOtp.js').sendEmail('ann@acme.com', 'Ann', '123456', null, { user: { accessType: 'enterpriseAdmin', packageType: 'AGENCY' } })],
  ['reset link (agency owner)', () => E('SendResetLink.js').sendEmailResetLink('ann@acme.com', 'Ann', link, null, { user: { accessType: 'enterpriseAdmin', packageType: 'AGENCY' } })],
  ['auth link', () => E('SendAuthLinkEmail.js').sendAuthLinkEmail({ email: 'ann@acme.com', subject: 'Sign in', title: 'Sign in', subtitle: 'Link', intro: 'Use the button.', buttonLabel: 'Sign in', link, note: 'Expires soon.' })],
  ['portal invite', () => E('SendEsfInviteEmail.js').sendEsfInviteEmail({ email: 'ann@acme.com', role: 'member', inviterName: 'Bob', inviteLink: link, expiresAt: new Date('2026-12-25') })],
  ['analysis ready', () => E('SendAnalysisReadyEmail.js').sendAnalysisReadyEmail('ann@acme.com', 'Ann', link)],
  ['connect reminder', () => E('sendEmailAfter48hrs.js').sendAnalysisReadyEmail('ann@acme.com', 'Ann', link)],
  ['upgrade reminder', () => E('ReminderEmailToUpgrade.js').RemiderEmail('ann@acme.com', '3 days', 'Ann', link)],
  ['weekly report', () => E('SendWeeklyEmail.js').sendWeeklyEmailToUser('Ann', 'ann@acme.com', 'US', 'Acme', 82, 4, 3, 2, 5, 6, 1, 21, 118)],
  ['alerts', () => E('SendAlertsEmail.js').sendAlertsEmail('ann@acme.com', 'Ann', alertsPayload, link, null, {})],
  ['alerts summary', () => E('SendAlertsEmail.js').sendAlertsEmail('ann@acme.com', 'Ann', alertsPayload, link, null, { summaryOnly: true })],
  ['six-month warning', () => E('SendSixMonthAccountWarning.js').sendSixMonthAccountWarning({ email: 'ann@acme.com', firstName: 'Ann', lastName: 'Lee' })],
  ['account suspended', () => E('SendAccountSuspendedEmail.js').sendAccountSuspendedEmail({ email: 'ann@acme.com', firstName: 'Ann', lastName: 'Lee' })],
  ['fix it acknowledgement', () => E('SendFixItAcknowledgementEmail.js').sendFixItAcknowledgementEmail(purchase)],
  ['reports', () => E('SendEsfReportsEmail.js').sendEsfReportsEmail({
    email: 'ann@acme.com', firstName: 'Ann', userId: 'u1', cadenceLabel: 'Weekly',
    reports: [{ name: 'Sales', date: 'Dec 2026', insight: 'Up 8%', tone: 'good' }],
    attachments: [{ filename: 'r.pdf', content: Buffer.from('%PDF') }], transport: E('SendEsfReportsEmail.js').createReportsTransport(),
  })],
  ['team: new user', () => E('SendEmailOnRegistered.js').sendRegisteredEmail('u1', 'Ann', 'Lee', '+15550101234', 'ann@acme.com')],
  ['team: support message', () => E('SendClientMessageEmail.js').sendEmail('ann@acme.com', 'Ann', 'Help please', 'Help', 'Technical')],
  ['team: cancellation', () => E('SendCancellationFeedbackEmail.js').sendCancellationFeedbackEmail({ ...mockUser }, { reason: 'too-expensive', feedback: 'Too much' })],
  ['team: trial to pro', () => E('SendTrialToProSupportEmail.js').sendTrialToProSupportEmail({ userId: null, firstName: 'Ann', lastName: 'Lee', userEmail: 'ann@acme.com', planType: 'PRO', amountPaid: '$99' })],
  ['team: fix it purchase', () => E('SendFixItPurchaseEmail.js').sendFixItPurchaseEmail(purchase)],
  ['team: fix it cancelled', () => E('SendFixItPurchaseEmail.js').sendFixItCancellationEmail({ userId: 'u1', packageName: 'Standard', tasks: 10, status: 'canceled', stripeSubscriptionId: 'sub_1' })],
  ['team: access shared', () => E('SendFixItPurchaseEmail.js').sendEsfAccessSharedEmail('u1')],
];

// What a reader sees: the html without its href/src values, the text without web addresses.
const visibleHtml = (html) => html.replace(/\s(?:href|src)\s*=\s*("[^"]*"|'[^']*')/gi, '');
const visibleText = (text) => String(text || '').replace(/https?:\/\/\S+/g, '');
const OLD_LOGO = /MainLogo_1_uhcg6o/;
const OLD_BLUES = /#(?:3182ce|2563eb|3b82f6|1d4ed8|2b6cb0|1e40af|667eea|764ba2|1f3864|ebf8ff|eff6ff|dbeafe)\b/i;

beforeEach(() => {
  mockSendMail.mockResolvedValue({ messageId: 'm1' });
  process.env.ADMIN_USERNAME = 'user';
  process.env.APP_PASSWORD = 'pass';
  process.env.ADMIN_EMAIL_ID = 'team@example.com';
  process.env.SELF_MAIL_ID = 'no-reply@sellerqi.com';
  delete process.env.ESF_FROM_EMAIL;
});

describe.each(SENDERS)('%s', (_name, send) => {
  it('is sent as eStore Factory, with its logo inline and no product name', async () => {
    const result = await send();
    expect(result).not.toBe(false);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const mail = mockSendMail.mock.calls[0][0];

    expect(mail.from).toBe('eStore Factory <support@estorefactory.com>');
    expect(mail.replyTo).toBeTruthy();

    expect(mail.html).toContain(`cid:${ESF_LOGO_CID}`);
    const logo = (mail.attachments || []).filter((a) => a.cid === ESF_LOGO_CID);
    expect(logo).toHaveLength(1);
    expect(logo[0].path).toMatch(/esf-logo\.png$/);
    expect(require('fs').existsSync(logo[0].path)).toBe(true);

    expect(mail.subject).not.toMatch(/sellerqi/i);
    expect(visibleHtml(mail.html)).not.toMatch(/sellerqi/i);
    expect(visibleText(mail.text)).not.toMatch(/sellerqi/i);
    expect(mail.html).not.toMatch(/SellerQI Team/i);
    expect(mail.html).not.toMatch(OLD_LOGO);
    expect(mail.html).not.toMatch(OLD_BLUES);
    expect(mail.html).not.toContain('{{esfYear}}');
  });
});

it('a mail to the user replies to eStore Factory support; a team mail about a user replies to that user', async () => {
  await E('SendWeeklyEmail.js').sendWeeklyEmailToUser('Ann', 'ann@acme.com', 'US', 'Acme', 82, 4, 3, 2, 5, 6, 1, 21, 118);
  await E('SendClientMessageEmail.js').sendEmail('ann@acme.com', 'Ann', 'Help please', 'Help', 'Technical');
  expect(mockSendMail.mock.calls[0][0].replyTo).toBe('support@estorefactory.com');
  expect(mockSendMail.mock.calls[1][0].replyTo).toBe('ann@acme.com');
});

it('ESF_FROM_EMAIL changes the sender address, not the name', async () => {
  process.env.ESF_FROM_EMAIL = 'hello@estorefactory.com';
  await E('SendWeeklyEmail.js').sendWeeklyEmailToUser('Ann', 'ann@acme.com', 'US', 'Acme', 82, 4, 3, 2, 5, 6, 1, 21, 118);
  expect(mockSendMail.mock.calls[0][0].from).toBe('eStore Factory <hello@estorefactory.com>');
});

describe('sign-in mails of the sellers eStore Factory signs in are sent by eStore Factory, not here', () => {
  const seller = { accessType: 'user', packageType: 'PRO', isAgencyClient: false, isEsfClient: false, agencyId: null };
  const savedPages = process.env.ESF_PAGES_ORIGIN;
  beforeEach(() => { process.env.ESF_PAGES_ORIGIN = 'https://access.estorefactory.com'; });
  afterAll(() => {
    if (savedPages === undefined) delete process.env.ESF_PAGES_ORIGIN;
    else process.env.ESF_PAGES_ORIGIN = savedPages;
  });

  it('the sign-up / sign-in code is skipped, and the caller still sees success', async () => {
    expect(await E('SendOtp.js').sendEmail('ann@acme.com', 'Ann', '123456', null, { user: seller })).toBe(SIGN_IN_MAIL_SKIPPED);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('the password reset link is skipped, and the caller still sees success', async () => {
    expect(await E('SendResetLink.js').sendEmailResetLink('ann@acme.com', 'Ann', link, null, { user: seller })).toBe(SIGN_IN_MAIL_SKIPPED);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('an agency owner, who signs in on the dashboard, still gets the code and the reset link', async () => {
    const owner = { ...seller, accessType: 'enterpriseAdmin', packageType: 'AGENCY' };
    expect(await E('SendOtp.js').sendEmail('ann@acme.com', 'Ann', '123456', null, { user: owner })).not.toBe(SIGN_IN_MAIL_SKIPPED);
    expect(await E('SendResetLink.js').sendEmailResetLink('ann@acme.com', 'Ann', link, null, { user: owner })).not.toBe(SIGN_IN_MAIL_SKIPPED);
    expect(mockSendMail).toHaveBeenCalledTimes(2);
  });
});

describe('emails carry no emojis', () => {
    const fs = require('fs');
    const path = require('path');
    const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2705}\u{2728}\u{274C}\u{2B50}\u{FE0F}]|&#(?:x1F[0-9A-Fa-f]{3}|x2[67][0-9A-Fa-f]{2}|1[23][0-9]{4}|9[0-9]{3}|65039);/u;
    const files = [
        ...fs.readdirSync(path.join(__dirname, '..', '..', '..', 'Emails')).filter((f) => f.endsWith('.html')).map((f) => path.join(__dirname, '..', '..', '..', 'Emails', f)),
        ...fs.readdirSync(path.join(__dirname, '..', '..', '..', 'Services', 'Email')).filter((f) => /^Send.*\.js$|^send.*\.js$|^Reminder.*\.js$/.test(f)).map((f) => path.join(__dirname, '..', '..', '..', 'Services', 'Email', f)),
    ];
    it.each(files.map((f) => [path.basename(f), f]))('%s has no emoji', (_name, file) => {
        expect(emoji.test(fs.readFileSync(file, 'utf8'))).toBe(false);
    });
});
