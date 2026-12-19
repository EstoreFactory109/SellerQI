// A person who gets no SellerQI emails (a BidBison / Refunzo customer whose data SellerQI fetches quietly) is never sent an
// alerts email, from any caller: the background worker, the alert services and the alerts routes all go through here.
jest.mock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail: jest.fn(async () => ({ messageId: 'm1' })) })) }));
jest.mock('../../../utils/Logger.js', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../../models/system/EmailLogsModel.js', () => ({ create: jest.fn(async () => ({})) }));
jest.mock('../../../models/user-auth/userModel.js', () => ({ findById: jest.fn() }));
jest.mock('../../../Services/Email/resolveRecipientEmail.js', () => ({ resolveRecipientEmail: jest.fn(async (e) => e) }));

const nodemailer = require('nodemailer');
const User = require('../../../models/user-auth/userModel.js');
const { sendAlertsEmail } = require('../../../Services/Email/SendAlertsEmail.js');

const userIs = (fields) => User.findById.mockReturnValue({ select: () => ({ lean: async () => fields }) });

test('no alerts email for a person who gets no SellerQI emails', async () => {
    userIs({ subscribedToAlerts: true, noSellerQiEmails: true });
    expect(await sendAlertsEmail('a@b.com', 'Ann', {}, undefined, 'u1')).toBe(false);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
});
