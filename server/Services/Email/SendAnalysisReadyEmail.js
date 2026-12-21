const nodemailer = require('nodemailer');
const logger = require('../../utils/Logger.js');
const EmailLogs = require('../../models/system/EmailLogsModel.js');
const { resolveRecipientEmail } = require('./resolveRecipientEmail.js');
const { esfFrom, withEsfBrand } = require('./esfBrand.js');
const fs = require('fs');
const path = require('path');

let AnalysisReadyEmailTemplate = fs.readFileSync(path.join(__dirname, '..', '..', 'Emails', 'AmazonAnalyseReadyEmailTemplate.html'), 'utf8');

const isValidEmail = (email) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
};

const sendAnalysisReadyEmail = async (email, firstName, dashboardUrl, userId = null) => {
    email = await resolveRecipientEmail(email, userId);

    // Create email log entry
    const emailLog = new EmailLogs({
        emailType: 'ANALYSIS_READY',
        receiverEmail: email,
        receiverId: userId,
        status: 'PENDING',
        subject: "Your eStore Factory Account is Ready",
        emailContent: 'Your eStore Factory account analysis is complete and your dashboard is ready.',
        emailProvider: 'AWS_SES'
    });

    let template = AnalysisReadyEmailTemplate
        .replace('{{userName}}', firstName)
        .replace('{{dashboardUrl}}', dashboardUrl)
        .replace('{{facebookUrl}}', process.env.FACEBOOK_URL || '#')
        .replace('{{twitterUrl}}', process.env.TWITTER_URL || '#')
        .replace('{{linkedinUrl}}', process.env.LINKEDIN_URL || '#')
        .replace('{{youtubeUrl}}', process.env.YOUTUBE_URL || '#')
        .replace('{{privacyUrl}}', process.env.PRIVACY_POLICY_URL || 'https://www.estorefactory.com/privacy-policy/')
        .replace('{{termsUrl}}', process.env.TERMS_OF_SERVICE_URL || 'https://www.estorefactory.com/terms-of-use/')
        .replace('{{refundUrl}}', process.env.REFUND_URL || 'https://www.estorefactory.com/refund-policy/')
        .replace('{{cancellationUrl}}', process.env.CANCELLATION_URL || 'https://www.estorefactory.com/terms-of-use/')
        .replace('{{unsubscribeUrl}}', process.env.UNSUBSCRIBE_URL || '#');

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
            return false;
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

        const subject = "Your eStore Factory Account is Ready";
        const text = `
            Dear ${firstName},

            Great news! Your eStore Factory account analysis is complete and your dashboard is ready with all your Amazon data.

            You can now access:
            • Sales & profit analytics
            • Inventory & restock suggestions  
            • PPC & keyword performance
            • Competitor tracking & product rankings

            Access your dashboard: ${dashboardUrl}

            Need help? Contact us:
            Email: support@estorefactory.com
            Phone: +1 818 350 5203
            Live chat: Available Mon-Fri, 9 AM - 6 PM EST

            Best regards,  
            The eStore Factory team
            `;
        const body = template;

        // Send mail with defined transport object
        const info = await transporter.sendMail(withEsfBrand({
            from: esfFrom(), // Sender address (first email only)
            to: email, // User's email
            subject: subject, // Subject line
            text: text, // Plain text body
            html: body, // HTML body
        }));

        // Mark email as sent
        await emailLog.markAsSent();
        logger.info(`Analysis ready email sent successfully to ${email}. Message ID: ${info.messageId}`);
        return info.messageId; // Return the message ID on success
    } catch (error) {
        logger.error(`Failed to send analysis ready email to ${email}:`, error);
        logger.error(`Error details: ${error.message}`);
        if (error.response) {
            logger.error(`SMTP Response: ${error.response}`);
        }
        await emailLog.markAsFailed(error.message);
        return false;
    }
};

module.exports = { sendAnalysisReadyEmail }; 