/**
 * Thanks the seller for a "Fix it" purchase: which package, for which marketplace, what it
 * costs and what happens next. Sent once per purchase, for the first payment only (renewals
 * get Stripe's receipt) — FixItCheckoutService.acknowledgeBuyerOnce holds the claim.
 *
 * Never throws: returns the message id, or false (the caller releases its claim).
 */
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/Logger.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const User = require('../../models/user-auth/userModel.js');
const { escapeHtml, money, marketplaceOf, deliver } = require('./SendFixItPurchaseEmail.js');

const templateHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'Emails', 'FixItPurchaseAcknowledgementTemplate.html'), 'utf8');

const supportEmail = () => process.env.FIXIT_SUPPORT_REPLY_TO || 'support@estorefactory.com';

const tasksUrl = () => {
    const base = process.env.FRONTEND_URL || 'http://localhost:3000';
    return `${(/^https?:\/\//.test(base) ? base : `https://${base}`).replace(/\/+$/, '')}/seller-central-checker/tasks`;
};

const formatDay = (value) => new Date(value).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * @param {object} purchase  a paid FixItPurchase (plain object is fine)
 * @returns {Promise<string|false>}
 */
const sendFixItAcknowledgementEmail = async (purchase) => {
    const user = await User.findById(purchase.userId).select('firstName lastName email').lean().catch(() => null);
    if (!user?.email) {
        logger.error(`[FixIt] purchase ${purchase._id}: no email for user ${purchase.userId}, acknowledgement not sent`);
        return false;
    }

    const monthly = purchase.billing === 'monthly';
    const marketplace = marketplaceOf(purchase.country, purchase.region) || 'your';
    const amountPaid = money(purchase.amount, purchase.currency);
    let renewsOn = null;
    if (monthly && purchase.stripeSubscriptionId) {
        const sub = await require('../../models/system/FixItSubscriptionModel.js')
            .findOne({ stripeSubscriptionId: purchase.stripeSubscriptionId }).select('currentPeriodEnd').lean().catch(() => null);
        if (sub?.currentPeriodEnd) renewsOn = formatDay(sub.currentPeriodEnd);
    }
    const fields = {
        firstName: user.firstName || 'there',
        packageName: purchase.packageName,
        marketplace,
        tasksLine: monthly ? `${purchase.tasks} tasks a month` : `${purchase.tasks} tasks`,
        amountPaid: monthly ? `${amountPaid}/month` : amountPaid,
        billingLine: monthly
            ? `Monthly subscription${renewsOn ? `, renews on ${renewsOn}` : ''}. Cancel anytime from the Tasks page.`
            : 'One-time payment',
        paidAt: formatDay(purchase.paidAt || new Date()),
        tasksUrl: tasksUrl(),
        supportEmail: supportEmail(),
    };

    const html = Object.entries(fields).reduce(
        (out, [key, value]) => out.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), escapeHtml(value)),
        templateHtml
    );
    const subject = `Your Fix it ${purchase.packageName} purchase for ${marketplace} is confirmed`;
    const text = [
        `Hi ${fields.firstName},`,
        '',
        `Thank you for purchasing Fix it ${purchase.packageName} for your ${marketplace} marketplace. Your payment has been received.`,
        '',
        `Package: Fix it ${purchase.packageName}`,
        `Marketplace: ${marketplace}`,
        `Tasks: ${fields.tasksLine}`,
        `Amount paid: ${fields.amountPaid}`,
        `Billing: ${fields.billingLine}`,
        `Date: ${fields.paidAt}`,
        '',
        `What happens next: our eStore Factory team will start on your highest-impact open tasks for the ${marketplace} marketplace. You can follow progress on your Tasks page: ${fields.tasksUrl}`,
        '',
        `Questions? Reply to this email or write to ${fields.supportEmail}.`,
    ].join('\n');

    const emailLog = new EmailLogs({
        emailType: 'OTHER',
        receiverEmail: user.email,
        receiverId: user._id,
        status: 'PENDING',
        subject,
        emailContent: text,
        emailProvider: 'AWS_SES',
        metadata: { kind: 'fixit_purchase_acknowledgement', purchaseId: String(purchase._id) },
    });
    return deliver({ emailLog, to: [user.email], replyTo: fields.supportEmail, subject, text, html, label: `purchase ${purchase._id}`, kind: 'acknowledgement' });
};

module.exports = { sendFixItAcknowledgementEmail };
