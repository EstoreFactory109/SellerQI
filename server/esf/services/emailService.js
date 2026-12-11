const nodemailer = require('nodemailer');
const { env } = require('../config/env.js');
const { OTP_TTL_MINUTES } = require('./otpService.js');
// eStore Factory's own emails (sign-up code, password reset code), sent through the same SES SMTP account as SellerQI's emails
// (SES_SMTP_HOST, ADMIN_USERNAME, APP_PASSWORD). The From address must be a verified SES identity (ESF_FROM_EMAIL).
let transport;
const transporter = () => (transport ??= nodemailer.createTransport({
    host: env.mail.smtpHost,
    port: 587,
    secure: false,
    auth: { user: env.mail.smtpUser, pass: env.mail.smtpPassword }
}));
const escapeHtml = (value) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const otpTemplate = (firstNameRaw, otpRaw) => {
    const firstName = escapeHtml(firstNameRaw || 'User');
    const otp = escapeHtml(otpRaw);
    const replyTo = escapeHtml(env.mail.replyTo);
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Verify your email</title></head>
<body style="margin:0;padding:40px 0;background:#f7fafc;font-family:Arial,sans-serif;color:#2d3748;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:48px;box-shadow:0 10px 24px rgba(0,0,0,.08);">
    <div style="text-align:center;margin-bottom:36px;">
      <h1 style="margin:0;font-size:30px;line-height:1.2;">Verify your email</h1>
      <p style="margin:8px 0 0;color:#4a5568;">Complete your eStore Factory account setup</p>
    </div>
    <p style="line-height:1.6;color:#4a5568;">Hi <strong>${firstName}</strong>,</p>
    <p style="line-height:1.6;color:#4a5568;">Thanks for signing up with <strong>eStore Factory</strong>. Enter the one-time verification code below. This code expires in <strong>${OTP_TTL_MINUTES} minutes</strong>.</p>
    <div style="margin:32px 0;padding:24px;border-radius:12px;background:#ebf8ff;text-align:center;">
      <p style="margin:0 0 8px;color:#4a5568;font-size:14px;">Your verification code</p>
      <p style="margin:0;color:#2b6cb0;font-size:34px;font-weight:700;letter-spacing:8px;">${otp}</p>
    </div>
    <p style="line-height:1.6;color:#4a5568;">For your security, do not share this code with anyone. Our team will never ask for it.</p>
    <p style="line-height:1.6;color:#4a5568;">Welcome aboard,<br><strong>The eStore Factory Team</strong></p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:36px 0;">
    <p style="font-size:13px;line-height:1.5;color:#718096;text-align:center;">Need help? Contact us at <a href="mailto:${replyTo}" style="color:#2b6cb0;">${replyTo}</a></p>
  </div>
</body>
</html>`;
};
// What to do about the usual reasons a send fails (shown next to the error in the server log).
// What to look at when a mail could not be sent (logged next to the error, never sent to the browser).
const sesHint = (error) => {
    const message = String(error?.message || '');
    const code = String(error?.code || error?.responseCode || '');
    if (/EAUTH|535/.test(code + message))
        return 'The SES SMTP user name or password was refused. Check ADMIN_USERNAME / APP_PASSWORD.';
    if (/not verified|554/i.test(message))
        return `SES refused the sender. Verify ${env.mail.from} (or its domain) in the SES console; in sandbox mode the recipient must be verified too.`;
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ESOCKET|ECONNECTION/.test(code + message))
        return `Could not reach ${env.mail.smtpHost}. Check SES_SMTP_HOST and the network.`;
    return 'See the error above.';
};
const resetTemplate = (firstNameRaw, codeRaw) => {
    const firstName = escapeHtml(firstNameRaw || 'there');
    const code = escapeHtml(codeRaw);
    const replyTo = escapeHtml(env.mail.replyTo);
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Reset your password</title></head>
<body style="margin:0;padding:40px 0;background:#f7fafc;font-family:Arial,sans-serif;color:#2d3748;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;padding:48px;">
    <h1 style="margin:0 0 8px;font-size:28px;">Reset your password</h1>
    <p style="line-height:1.6;color:#4a5568;">Hi <strong>${firstName}</strong>, use this code to set a new eStore Factory password. It expires in <strong>${OTP_TTL_MINUTES} minutes</strong>.</p>
    <div style="margin:28px 0;padding:24px;border-radius:12px;background:#ebf8ff;text-align:center;">
      <p style="margin:0;color:#2b6cb0;font-size:34px;font-weight:700;letter-spacing:8px;">${code}</p>
    </div>
    <p style="line-height:1.6;color:#4a5568;">If you did not ask for this, ignore this email: your password has not changed. Never share this code.</p>
    <p style="font-size:13px;color:#718096;">Need help? <a href="mailto:${replyTo}" style="color:#2b6cb0;">${replyTo}</a></p>
  </div></body></html>`;
};
class EmailService {
    constructor(send = (message) => transporter().sendMail(message)) {
        this.send = send;
    }
    async sendPasswordResetEmail(email, firstName, code) {
        await this.send({
            from: env.mail.from,
            to: email,
            replyTo: env.mail.replyTo,
            subject: 'Your eStore Factory password reset code',
            text: `Hi ${firstName || 'there'},\n\nYour password reset code is: ${code}\n\nIt is valid for ${OTP_TTL_MINUTES} minutes. If you did not ask for it, ignore this email.\n\nThe eStore Factory Team`,
            html: resetTemplate(firstName, code)
        });
    }
    async sendOtpEmail(email, firstName, otp) {
        await this.send({
            from: env.mail.from,
            to: email,
            replyTo: env.mail.replyTo,
            subject: 'Your One-Time Password (OTP) for Verification',
            text: `Hi ${firstName || 'User'},\n\nThanks for signing up with eStore Factory. Your one-time verification code is: ${otp}\n\nThis code is valid for ${OTP_TTL_MINUTES} minutes. Please do not share it with anyone.\n\nWelcome aboard,\nThe eStore Factory Team`,
            html: otpTemplate(firstName, otp)
        });
    }
}

module.exports = { otpTemplate, sesHint, resetTemplate, EmailService };
