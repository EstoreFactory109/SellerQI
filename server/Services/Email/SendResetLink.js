const nodemailer = require('nodemailer');
const logger = require('../../utils/Logger.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const { resolveRecipientEmail } = require('./resolveRecipientEmail.js');
const { esfFrom, withEsfBrand, esfSignsInUser, SIGN_IN_MAIL_SKIPPED } = require('./esfBrand.js');
const fs = require('fs');
const path = require('path');

let VerificationEmailTemplate= fs.readFileSync(path.join(__dirname, '..', '..', 'Emails', 'ResetPasswordEmailTemplate.html'), 'utf8');


const isValidEmail = (email) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
};

const sendEmailResetLink = async (email, firstName, link, userId = null, { user } = {}) => {
    // eStore Factory sends the password reset mails of the accounts it signs in (`user`,
    // see esfSignsInUser). Nothing is sent for those; the caller sees a truthy result so
    // its response still succeeds. Agency, staff and managed accounts still get the link.
    if (esfSignsInUser(user)) {
        logger.info(`Password reset email to ${email} skipped: handled by eStore Factory`);
        return SIGN_IN_MAIL_SKIPPED;
    }

    // fanOut:false on purpose — a reset link goes to the exact address the user
    // typed, even if they have muted it. Muting an address must not remove it as
    // a way back into the account. Agency redirection still applies.
    email = await resolveRecipientEmail(email, userId, { fanOut: false });

    // Create email log entry
    const emailLog = new EmailLogs({
        emailType: 'PASSWORD_RESET',
        receiverEmail: email,
        receiverId: userId,
        status: 'PENDING',
        subject: "Your Reset Password Link",
        emailContent: `Password reset link: ${link}`,
        emailProvider: 'AWS_SES'
    });

          // console.log("Email file: ");
      // console.log(email,firstName,link);
    let template = VerificationEmailTemplate
    .replace('{{userName}}',firstName)
    .replace('{{resetLink}}', link);
    try {
        // Save initial log
        await emailLog.save();
        // Check if required environment variables are set
        if (!process.env.ADMIN_USERNAME || !process.env.APP_PASSWORD || !process.env.ADMIN_EMAIL_ID) {
            logger.error('Missing required environment variables: ADMIN_USERNAME, APP_PASSWORD, or ADMIN_EMAIL_ID');
            return false;
        }

        if (!isValidEmail(email)) {
            logger.error(`Invalid email address: ${email}`);
            await emailLog.markAsFailed('Invalid email address');
            return false
        }

        const transporter = nodemailer.createTransport({
            host: "email-smtp.us-west-2.amazonaws.com",
            port: 587, // Use 587 for STARTTLS
            secure: false, // Set to false for STARTTLS
            auth: {
                user: process.env.ADMIN_USERNAME, // AWS SES SMTP username
                pass: process.env.APP_PASSWORD, // AWS SES SMTP password
            },
        });

        const subject = "Your Reset Password Link";
        const text = `
            Dear ${firstName},

            We received a request to reset the password for your eStore Factory account.

            To proceed, please click the link below to set a new password:
            ${link}

            This link will expire in 30 minutes for security reasons.

            If you did not request this, you can safely ignore this email.

            Best regards,  
            The eStore Factory team
            
            `;
        const body = template;

        // Send mail with defined transport object
        const info = await transporter.sendMail(withEsfBrand({
            from: esfFrom(),
            to: email, // List of receivers
            subject: subject, // Subject line
            text: text, // Plain text body
            html: body, // HTML body
        }));

        // Mark email as sent
        await emailLog.markAsSent();
        logger.info(`Email sent successfully to ${email}. Message ID: ${info.messageId}`);
        return info.messageId; // Return the message ID on success
    } catch (error) {
        logger.error(`Failed to send email to ${email}:`, error);
        logger.error(`Error details: ${error.message}`);
        if (error.response) {
            logger.error(`SMTP Response: ${error.response}`);
        }
        await emailLog.markAsFailed(error.message);
        return false;

    }
};

module.exports = { sendEmailResetLink };