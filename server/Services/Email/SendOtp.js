const nodemailer = require('nodemailer');
const logger = require('../../utils/Logger.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const { resolveRecipientEmail } = require('./resolveRecipientEmail.js');
const { esfFrom, esfReplyTo, withEsfBrand, esfSignsInUser, SIGN_IN_MAIL_SKIPPED } = require('./esfBrand.js');
const fs = require('fs');
const path = require('path');

let VerificationEmailTemplate = fs.readFileSync(
    path.join(__dirname, '..', '..', 'Emails', 'verificationCodeTemplate.html'),
    'utf8'
);

// Validate template loaded correctly
if (!VerificationEmailTemplate || VerificationEmailTemplate.trim().length === 0) {
    logger.error('Email template is empty or failed to load');
}

const isValidEmail = (email) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
};

// Create transporter once and reuse (connection pooling)
const transporter = nodemailer.createTransport({
    host: "email-smtp.us-west-2.amazonaws.com",
    port: 587,
    secure: false,
    auth: {
        user: process.env.ADMIN_USERNAME,
        pass: process.env.APP_PASSWORD,
    },
    pool: true,           // reuse connections
    maxConnections: 5,     // limit concurrent connections
    maxMessages: 100,      // messages per connection before reconnecting
});

// Verify SMTP connection on startup
transporter.verify((err) => {
    if (err) {
        logger.error('SMTP connection verification failed:', err);
    } else {
        logger.info('SMTP server is ready to send emails');
    }
});

const sendEmail = async (email, firstName, otp, userId = null, options = {}) => {
    const { user, ...recipientOptions } = options;
    // eStore Factory sends the sign-up / sign-in codes of the accounts it signs in
    // (`user`, see esfSignsInUser), so those are not sent here: the caller sees a truthy
    // result and its response still succeeds. Agency owners and the other accounts that
    // sign up on the dashboard still get their code. A code that verifies an address
    // added in account settings is not sign-in: it pins delivery to that one address
    // (fanOut: false) and is always sent.
    if (recipientOptions.fanOut !== false && esfSignsInUser(user)) {
        logger.info(`OTP email to ${email} skipped: handled by eStore Factory`);
        return SIGN_IN_MAIL_SKIPPED;
    }

    const originalEmail = email;
    // `options` lets callers pin the code to one address — adding a new email
    // must send its code only there, not to every address on the account.
    email = await resolveRecipientEmail(email, userId, recipientOptions);

    // Log if email was changed by resolver
    if (originalEmail !== email) {
        logger.info(`Email resolved: ${originalEmail} -> ${email}`);
    }

    // Create email log entry
    const emailLog = new EmailLogs({
        emailType: 'OTP',
        receiverEmail: email,
        receiverId: userId,
        status: 'PENDING',
        subject: "Your One-Time Password (OTP) for Verification",
        emailContent: `OTP verification code: ${otp}`,
        emailProvider: 'AWS_SES'
    });

    // Use replaceAll to catch all occurrences, with fallbacks for safety
    let template = VerificationEmailTemplate
        .replaceAll('{{userName}}', firstName || 'User')
        .replaceAll('{{verificationCode}}', otp || '');

    try {
        // Save initial log
        await emailLog.save();

        if (!isValidEmail(email)) {
            logger.error(`Invalid email address: ${email}`);
            await emailLog.markAsFailed('Invalid email address');
            return false;
        }

        const subject = "Your One-Time Password (OTP) for Verification";
        const text = `Hi ${firstName || 'User'},\n\nThanks for signing up with eStore Factory. Your one-time verification code is: ${otp}\n\nThis code is valid for 10 minutes. Please do not share it with anyone. Our team will never ask you for your verification code.\n\nIf you did not request this code, please ignore this email.\n\nWelcome aboard,\nThe eStore Factory team\n\nNeed help? Contact us at support@estorefactory.com`;

        // Send mail with defined transport object
        const info = await transporter.sendMail(withEsfBrand({
            from: esfFrom(), // "eStore Factory <no-reply@estorefactory.com>", like the portal's own codes
            replyTo: esfReplyTo(), // replies go to eStore Factory support
            to: email,
            subject: subject,
            text: text,
            html: template,
        }));

        // Mark email as sent
        await emailLog.markAsSent();
        logger.info(`OTP email sent successfully to ${email}. Message ID: ${info.messageId}`);

        return info.messageId;
    } catch (error) {
        logger.error(`Failed to send email to ${email}:`, error);
        await emailLog.markAsFailed(error.message);
        return false;
    }
};

module.exports = { sendEmail };