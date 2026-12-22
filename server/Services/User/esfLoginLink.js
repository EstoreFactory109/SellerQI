/**
 * The eStore Factory portal's emailed one-time sign-in link.
 *
 * Team members who joined by invitation have no password: they sign in with this link.
 * Sent from "Email me a sign-in link" on the sign-in pages, and from "Forgot password",
 * where a team member has no password to reset and this link is what gets them back in.
 */
const LoginLink = require('../../models/user-auth/LoginLinkModel.js');
const { sendAuthLinkEmail } = require('../Email/SendAuthLinkEmail.js');
const { appLink } = require('../../utils/appBaseUrl.js');

/**
 * Issue a link for this staff account and email it.
 * @param {{ _id: any, email: string }} user  an accessType 'esfUser' account
 * @param {{ forgotPassword?: boolean }} [opts]  true when they asked to reset a password
 * @returns {Promise<boolean>} whether the email was sent
 */
const sendEsfSignInLink = async (user, { forgotPassword = false } = {}) => {
    const email = String(user.email).trim().toLowerCase();
    const token = await LoginLink.issue('esf', email);
    return sendAuthLinkEmail({
        email,
        subject: 'Your sign-in link for the eStore Factory portal',
        title: 'Sign in to the eStore Factory portal',
        subtitle: 'Your one-time sign-in link',
        intro: forgotPassword
            ? 'You asked to reset your password. Team members sign in without a password: use the button below to sign in. The link works once and expires in 15 minutes.'
            : 'Use the button below to sign in. The link works once and expires in 15 minutes.',
        buttonLabel: 'Sign in',
        link: appLink('/esf-login/verify', token),
        note: 'If you did not ask to sign in, you can safely ignore this email — nobody can sign in without this link.',
        logLabel: 'ESF portal sign-in link',
        receiverId: user._id,
    });
};

module.exports = { sendEsfSignInLink };
