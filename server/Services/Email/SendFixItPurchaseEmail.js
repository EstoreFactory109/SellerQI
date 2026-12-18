/**
 * Tells the ESF team that a seller paid for a "Fix it" package, with everything needed to call
 * them: name, email, phone, WhatsApp, brand, connected marketplaces, what they bought and for
 * which marketplace.
 *
 * Goes to FIXIT_PURCHASE_NOTIFY_EMAIL (comma-separated allowed, else support@estorefactory.com)
 * AND every ADMIN_EMAIL_ID address, without duplicates.
 * Never throws: returns the message id, or false (the caller releases its claim so the other
 * completion path — webhook or success page — tries again).
 */
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/Logger.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const User = require('../../models/user-auth/userModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const { esfFrom, withEsfBrand, esfLogoImg } = require('./esfBrand.js');

const DEFAULT_RECIPIENT = 'support@estorefactory.com';

const templateHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'Emails', 'FixItPurchaseTemplate.html'), 'utf8');

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const money = (amount, currency = 'USD') => (typeof amount === 'number'
    ? `${String(currency).toUpperCase() === 'USD' ? '$' : `${String(currency).toUpperCase()} `}${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
    : 'N/A');

/** Google signups get a placeholder number until they add theirs — never pass that off as real. */
const phoneOf = (user, field) => {
    const value = user[field];
    if (user.needsPhoneUpdate && user.phoneUpdateReason === 'missing') return 'Not provided (signed up with Google)';
    if (!value) return 'Not provided';
    if (user.needsPhoneUpdate && user.phoneUpdateReason === 'country_code') return `${value} (country code may be missing)`;
    return value;
};

const planOf = (user) => {
    const plan = user.packageType || 'LITE';
    if (user.isInTrialPeriod) return `${plan} (trial)`;
    return user.isEsfClient ? `${plan} · ESF client` : plan;
};

const SOURCE_NOTE = {
    created: 'new project created for this purchase',
    matched: 'found by brand and linked to this account',
    linked: 'already linked to this account',
};

/** What happened in Zoho Projects (FixItZohoService), as two lines for the email. */
const zohoLines = (purchase) => {
    const projectLine = purchase.zohoProjectName
        ? `${purchase.zohoProjectName}${SOURCE_NOTE[purchase.zohoProjectSource] ? ` (${SOURCE_NOTE[purchase.zohoProjectSource]})` : ''}`
        : null;
    switch (purchase.zohoStatus) {
        case 'done':
            return { project: projectLine || 'N/A', task: purchase.zohoTaskName || 'Created' };
        case 'failed':
            return {
                project: projectLine || 'None',
                task: `NOT created — ${purchase.zohoError || 'unknown error'}. Please add it by hand.`,
            };
        case 'skipped':
            return { project: 'Not an ESF client — no Zoho task', task: '—' };
        default:
            return { project: 'Not attempted', task: '—' };
    }
};

const billingLine = (purchase) => {
    if (purchase.billing !== 'monthly') return 'One-time';
    const until = purchase.periodEnd ? `, covers until ${new Date(purchase.periodEnd).toUTCString().slice(0, 16)}` : '';
    return `Monthly subscription — month ${purchase.period || 1}${until}; renews monthly until cancelled`;
};

const splitEmails = (value) => String(value || '').split(',').map((e) => e.trim()).filter(Boolean);

/** The support inbox(es) plus every admin, each address once (case-insensitive). */
const recipients = () => {
    const all = [...splitEmails(process.env.FIXIT_PURCHASE_NOTIFY_EMAIL || DEFAULT_RECIPIENT), ...splitEmails(process.env.ADMIN_EMAIL_ID)];
    const seen = new Set();
    return all.filter((email) => {
        const key = email.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

/** A short team notice: the eStore Factory logo, then one paragraph per line of the text. */
const plainNoticeHtml = (text) => `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1F2937;max-width:600px;border-top:4px solid #B3261E;padding-top:16px">`
    + `<div style="padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid #E5E7EB">${esfLogoImg(180)}</div>`
    + `${text.split('\n').map((l) => (l ? `<p style="margin:0 0 8px">${escapeHtml(l)}</p>` : '')).join('')}</div>`;

const marketplaceOf = (country, region) => (country ? (region ? `${country} (${region})` : country) : null);

/**
 * @param {object} purchase  a FixItPurchase document (plain object is fine)
 * @returns {Promise<string|false>}
 */
const sendFixItPurchaseEmail = async (purchase) => {
    const to = recipients();
    const user = await User.findById(purchase.userId)
        .select('firstName lastName email phone whatsapp needsPhoneUpdate phoneUpdateReason packageType isInTrialPeriod isEsfClient')
        .lean()
        .catch(() => null);
    if (!user) {
        logger.error(`[FixIt] purchase ${purchase._id}: user ${purchase.userId} not found, support email not sent`);
        return false;
    }

    let brand = 'Not connected';
    let marketplaces = 'Not connected';
    try {
        const seller = await Seller.findOne({ User: user._id }).select('brand sellerAccount.country sellerAccount.region').lean();
        if (seller?.brand) brand = seller.brand;
        const connected = [...new Set((seller?.sellerAccount || []).map((a) => marketplaceOf(a.country, a.region)).filter(Boolean))];
        if (connected.length) marketplaces = connected.join(', ');
    } catch (err) {
        logger.warn(`[FixIt] could not read Seller for ${user._id}: ${err.message}`);
    }

    const userName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;
    const amountPaid = money(purchase.amount, purchase.currency);
    const purchasedFor = marketplaceOf(purchase.country, purchase.region) || 'Not recorded';
    const duplicateNote = purchase.duplicate
        ? `POSSIBLE DUPLICATE: ${purchase.packageName} was already bought for ${purchasedFor}. Please check and consider refunding.`
        : '';
    const fields = {
        userName,
        userEmail: user.email || 'N/A',
        userPhone: phoneOf(user, 'phone'),
        userWhatsapp: phoneOf(user, 'whatsapp'),
        packageName: purchase.packageName,
        tasks: purchase.tasks,
        purchasedFor,
        duplicateNote,
        amountPaid,
        paidAt: (purchase.paidAt ? new Date(purchase.paidAt) : new Date()).toUTCString(),
        openTasks: purchase.openTasks ?? 'N/A',
        // In the seller's marketplace currency (what the Tasks page showed them), not USD.
        monthlyRecoverable: typeof purchase.monthlyRecoverable === 'number'
            ? `~${purchase.atStakeCurrency || '$'}${Math.round(purchase.monthlyRecoverable).toLocaleString('en-US')}/mo`
            : 'N/A',
        brand,
        marketplaces,
        plan: planOf(user),
        userId: String(user._id),
        paymentIntentId: purchase.stripePaymentIntentId || 'N/A',
        stripePaymentUrl: purchase.stripePaymentIntentId ? `https://dashboard.stripe.com/payments/${purchase.stripePaymentIntentId}` : 'https://dashboard.stripe.com/payments',
        customerId: purchase.stripeCustomerId || 'N/A',
        zohoProject: zohoLines(purchase).project,
        zohoTask: zohoLines(purchase).task,
        billingLine: billingLine(purchase),
    };

    const html = Object.entries(fields).reduce(
        (out, [key, value]) => out.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), escapeHtml(value)),
        // The duplicate warning box only shows when there is something to warn about.
        duplicateNote ? templateHtml : templateHtml.replace(/<!--DUPLICATE-->[\s\S]*?<!--\/DUPLICATE-->/, '')
    );
    const newProject = purchase.zohoProjectSource === 'created' && purchase.zohoProjectName
        ? ` — new Zoho project "${purchase.zohoProjectName}"`
        : '';
    const monthly = purchase.billing === 'monthly';
    const renewal = monthly && Number(purchase.period) > 1;
    const forWhere = purchase.country ? ` for ${purchasedFor}` : '';
    const subject = (duplicateNote ? 'POSSIBLE DUPLICATE — ' : '') + (renewal
        ? `Fix it renewal: ${purchase.packageName}${forWhere}, month ${purchase.period} (${amountPaid}) — ${userName}${newProject}`
        : monthly
            ? `Fix it subscription started: ${purchase.packageName}${forWhere} (${amountPaid}/month) — ${userName}${newProject}`
            : `Fix it purchase: ${purchase.packageName}${forWhere} (${amountPaid}) — ${userName}${newProject}`);
    const text = [
        ...(duplicateNote ? [duplicateNote, ''] : []),
        renewal
            ? `${userName}'s Fix it ${purchase.packageName} subscription renewed: month ${purchase.period}, ${purchase.tasks} more tasks, ${amountPaid} paid.`
            : monthly
                ? `${userName} subscribed to Fix it ${purchase.packageName}: ${purchase.tasks} tasks a month for ${amountPaid}/month.`
                : `${userName} bought the Fix it ${purchase.packageName} package (${purchase.tasks} tasks) for ${amountPaid}.`,
        `Purchased for marketplace: ${purchasedFor}`,
        `Billing: ${fields.billingLine}`,
        '',
        `Email: ${fields.userEmail}`,
        `Phone: ${fields.userPhone}`,
        `WhatsApp: ${fields.userWhatsapp}`,
        `Brand: ${brand}`,
        `Marketplaces connected: ${marketplaces}`,
        `Plan: ${fields.plan}`,
        `Open tasks when bought: ${fields.openTasks}`,
        `Zoho project: ${fields.zohoProject}`,
        `Zoho task: ${fields.zohoTask}`,
        `Stripe payment: ${fields.stripePaymentUrl}`,
        `User ID: ${fields.userId}`,
    ].join('\n');

    const emailLog = new EmailLogs({
        emailType: 'OTHER',
        receiverEmail: to.join(', '),
        receiverId: null,
        status: 'PENDING',
        subject,
        emailContent: text,
        emailProvider: 'AWS_SES',
        metadata: { allRecipients: to, userEmail: user.email, purchaseId: String(purchase._id), purchasedFor },
    });

    return deliver({ emailLog, to, replyTo: user.email, subject, text, html, label: `purchase ${purchase._id}` });
};

/** One SES send with its EmailLogs row. Never throws: the message id, or false. */
const deliver = async ({ emailLog, to, replyTo, subject, text, html, label, kind = 'support' }) => {
    try {
        await emailLog.save();
        const transporter = nodemailer.createTransport({
            host: 'email-smtp.us-west-2.amazonaws.com',
            port: 587,
            secure: false,
            auth: { user: process.env.ADMIN_USERNAME, pass: process.env.APP_PASSWORD },
        });
        const info = await transporter.sendMail(withEsfBrand({ from: esfFrom(), to, replyTo: replyTo || undefined, subject, text, html }));
        await emailLog.markAsSent();
        logger.info(`[FixIt] ${kind} email for ${label} sent to ${[].concat(to).join(', ')} (${info.messageId})`);
        return info.messageId;
    } catch (error) {
        logger.error(`[FixIt] ${kind} email for ${label} failed: ${error.message}`);
        await emailLog.markAsFailed(error.message).catch(() => {});
        return false;
    }
};

/**
 * A seller cancelled their Fix it subscription (or it ended): the team stops after the month
 * that is already paid for.
 * @param {object} sub  a FixItSubscription (plain object)
 */
const sendFixItCancellationEmail = async (sub) => {
    const to = recipients();
    const user = await User.findById(sub.userId).select('firstName lastName email phone whatsapp needsPhoneUpdate phoneUpdateReason').lean().catch(() => null);
    if (!user) return false;
    const userName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;
    const ended = sub.status === 'canceled';
    const until = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).toUTCString().slice(0, 16) : 'the end of the paid month';
    const where = marketplaceOf(sub.country, sub.region);
    const forWhere = where ? ` for ${where}` : '';
    const subject = ended
        ? `Fix it subscription ended: ${sub.packageName}${forWhere} — ${userName}`
        : `Fix it subscription cancelled: ${sub.packageName}${forWhere}, last paid month ends ${until} — ${userName}`;
    const text = [
        ended
            ? `${userName}'s Fix it ${sub.packageName} subscription${forWhere} has ended. No further months will be billed.`
            : `${userName} cancelled their Fix it ${sub.packageName} subscription${forWhere} (${sub.tasks} tasks/month). It stays active until ${until}; it will not renew after that.`,
        '',
        `Marketplace: ${where || 'Not recorded'}`,
        `Email: ${user.email || 'N/A'}`,
        `Phone: ${phoneOf(user, 'phone')}`,
        `WhatsApp: ${phoneOf(user, 'whatsapp')}`,
        `Stripe subscription: https://dashboard.stripe.com/subscriptions/${sub.stripeSubscriptionId}`,
        `User ID: ${String(user._id)}`,
    ].join('\n');
    const html = plainNoticeHtml(text);
    const emailLog = new EmailLogs({ emailType: 'OTHER', receiverEmail: to.join(', '), receiverId: null, status: 'PENDING', subject, emailContent: text, emailProvider: 'AWS_SES' });
    return deliver({ emailLog, to, replyTo: user.email, subject, text, html, label: `subscription ${sub.stripeSubscriptionId}` });
};

/**
 * A buyer clicked "Completed" on the access guide: they say they shared their Seller Central
 * access with eStore Factory. The team checks it and starts work.
 * @param {string} userId
 * @param {Date} [sharedAt]
 */
const sendEsfAccessSharedEmail = async (userId, sharedAt = new Date()) => {
    const to = recipients();
    const user = await User.findById(userId).select('firstName lastName email phone whatsapp needsPhoneUpdate phoneUpdateReason').lean().catch(() => null);
    if (!user) return false;
    const userName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email;

    let brand = 'Not connected';
    let marketplaces = 'Not connected';
    try {
        const seller = await Seller.findOne({ User: user._id }).select('brand sellerAccount.country sellerAccount.region').lean();
        if (seller?.brand) brand = seller.brand;
        const connected = [...new Set((seller?.sellerAccount || []).map((a) => marketplaceOf(a.country, a.region)).filter(Boolean))];
        if (connected.length) marketplaces = connected.join(', ');
    } catch (err) {
        logger.warn(`[FixIt] could not read Seller for ${user._id}: ${err.message}`);
    }

    let packages = 'None found';
    try {
        const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
        const paid = await FixItPurchase.find({ userId: user._id, status: 'paid' }).sort({ paidAt: 1 }).select('packageName billing period country region').lean();
        const firsts = paid.filter((p) => p.billing !== 'monthly' || !p.period || p.period <= 1);
        const lines = [...new Set(firsts.map((p) => `${p.packageName}${p.country ? ` (${marketplaceOf(p.country, p.region)})` : ''}`))];
        if (lines.length) packages = lines.join(', ');
    } catch (err) {
        logger.warn(`[FixIt] could not read purchases for ${user._id}: ${err.message}`);
    }

    const subject = `Seller Central access shared — ${userName}`;
    const text = [
        `${userName} says they have shared their Seller Central access with eStore Factory (they clicked "Completed" on the access guide in their eStore Factory dashboard).`,
        'Please check the access in Seller Central and start on their Fix it tasks.',
        '',
        `Clicked at: ${new Date(sharedAt).toUTCString()}`,
        `Email: ${user.email || 'N/A'}`,
        `Phone: ${phoneOf(user, 'phone')}`,
        `WhatsApp: ${phoneOf(user, 'whatsapp')}`,
        `Brand: ${brand}`,
        `Marketplaces connected: ${marketplaces}`,
        `Fix it packages bought: ${packages}`,
        `User ID: ${String(user._id)}`,
    ].join('\n');
    const html = plainNoticeHtml(text);
    const emailLog = new EmailLogs({
        emailType: 'OTHER', receiverEmail: to.join(', '), receiverId: null, status: 'PENDING', subject, emailContent: text, emailProvider: 'AWS_SES',
        metadata: { kind: 'fixit_esf_access_shared', userId: String(user._id), allRecipients: to },
    });
    return deliver({ emailLog, to, replyTo: user.email, subject, text, html, label: `user ${user._id}`, kind: 'access-shared' });
};

module.exports = { sendFixItPurchaseEmail, sendFixItCancellationEmail, sendEsfAccessSharedEmail, DEFAULT_RECIPIENT, escapeHtml, money, recipients, marketplaceOf, deliver };
