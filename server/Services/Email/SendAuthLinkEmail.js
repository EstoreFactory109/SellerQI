const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const logger = require('../../utils/Logger.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const { esfFrom, withEsfBrand, ESF_SUPPORT_EMAIL } = require('./esfBrand.js');

/**
 * One email with one button: sign-in links and member invitations.
 *
 * Like SendEsfInviteEmail, this goes to exactly the address given and never
 * through resolveRecipientEmail — a sign-in link fanned out to a user's other
 * addresses would hand their session to whoever reads those inboxes.
 */

// Every mail reads as coming from eStore Factory, so the app is named as eStore Factory too.
const APP_NAME = 'eStore Factory';

const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '');

// Values come from users (names, brands), so they are escaped before landing in HTML.
const escapeHtml = (value) =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

// Same SES transport and credentials the other senders use.
const transporter = nodemailer.createTransport({
    host: "email-smtp.us-west-2.amazonaws.com",
    port: 587,
    secure: false,
    auth: {
        user: process.env.ADMIN_USERNAME,
        pass: process.env.APP_PASSWORD,
    },
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
});

/**
 * @param {object} params
 * @param {string} params.email
 * @param {string} params.subject
 * @param {string} params.title        Header line
 * @param {string} params.subtitle
 * @param {string} params.intro        Paragraph above the button
 * @param {string} params.buttonLabel
 * @param {string} params.link         Absolute URL
 * @param {string} params.note         Small print below the button
 * @param {string} params.logLabel     Short description stored in EmailLogs
 * @param {string|null} params.receiverId
 * @returns {Promise<string|false>} messageId, or false when the send failed
 */
const sendAuthLinkEmail = async ({ email, subject, title, subtitle, intro, buttonLabel, link, note, logLabel, receiverId = null }) => {
    const emailLog = new EmailLogs({
        emailType: 'OTHER',
        receiverEmail: email,
        receiverId,
        status: 'PENDING',
        subject,
        emailContent: logLabel || subject,
        emailProvider: 'AWS_SES',
    });

    try {
        await emailLog.save();

        if (!isValidEmail(email)) {
            logger.error(`[AuthLinkEmail] Invalid email address: ${email}`);
            await emailLog.markAsFailed('Invalid email address');
            return false;
        }

        const html = fs
            .readFileSync(path.join(__dirname, '..', '..', 'Emails', 'AuthLinkTemplate.html'), 'utf8')
            // Replacer functions, not strings: a brand like "Cash$'n Carry" would
            // otherwise be read as a `$'` replacement pattern and garble the email.
            .replace(/\{\{appName\}\}/g, () => APP_NAME)
            .replace(/\{\{title\}\}/g, () => escapeHtml(title))
            .replace(/\{\{subtitle\}\}/g, () => escapeHtml(subtitle))
            .replace(/\{\{intro\}\}/g, () => escapeHtml(intro))
            .replace(/\{\{buttonLabel\}\}/g, () => escapeHtml(buttonLabel))
            .replace(/\{\{note\}\}/g, () => escapeHtml(note))
            .replace(/\{\{link\}\}/g, () => escapeHtml(link));

        const text = `${title}\n\n${intro}\n\n${buttonLabel}: ${link}\n\n${note}\n\nNeed help? Contact ${ESF_SUPPORT_EMAIL}`;

        const info = await transporter.sendMail(withEsfBrand({
            from: esfFrom(),
            replyTo: ESF_SUPPORT_EMAIL,
            to: email,
            subject,
            text,
            html,
        }));

        await emailLog.markAsSent();
        logger.info(`[AuthLinkEmail] "${subject}" sent to ${email}. Message ID: ${info.messageId}`);
        return info.messageId;
    } catch (error) {
        logger.error(`[AuthLinkEmail] Failed to send "${subject}" to ${email}:`, error);
        await emailLog.markAsFailed(error.message);
        return false;
    }
};

module.exports = { sendAuthLinkEmail, APP_NAME };
