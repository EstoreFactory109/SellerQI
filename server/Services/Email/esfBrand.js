/**
 * eStore Factory branding shared by every SellerQI email.
 *
 * eStore Factory sends all product mail now: the From name, the logo and the
 * colours are eStore Factory's. The logo travels inside the message as an inline
 * (CID) attachment, so it shows without being hosted anywhere and without the
 * reader allowing remote images.
 *
 * Usage in a sender:
 *   transporter.sendMail(withEsfBrand({ to, subject, text, html }))
 * withEsfBrand() sets From (ESF_FROM_EMAIL, default no-reply@estorefactory.com) and a
 * default Reply-To (ESF_REPLY_TO, default support@estorefactory.com), attaches the logo whenever the html references it and fills
 * {{esfYear}} with the current year.
 */
const path = require('path');

const ESF_SENDER_NAME = 'eStore Factory';
const ESF_SUPPORT_EMAIL = 'support@estorefactory.com';
const ESF_NO_REPLY_EMAIL = 'no-reply@estorefactory.com';
const ESF_LOGO_CID = 'esf-logo@estorefactory';
const ESF_LOGO_PATH = path.join(__dirname, '..', '..', 'Emails', 'assets', 'esf-logo.png');

// Palette of the eStore Factory site.
const ESF_COLORS = Object.freeze({
    primary: '#B3261E',
    secondary: '#CF2A21',
    tint: '#FDECEA',
    heading: '#1F2937',
    body: '#4B5563',
    muted: '#6B7280',
    border: '#E5E7EB',
    page: '#F5F5F5',
    white: '#FFFFFF',
});

// Off: SellerQI sends every sign-up / sign-in code and password reset link itself
// (branded as eStore Factory), so anyone who signs in on the dashboard directly gets
// them. Set to true to leave the mails of the sellers eStore Factory signs in to
// eStore Factory (see esfSignsInUser).
const ESF_HANDLES_SIGN_IN_MAILS = false;
const SIGN_IN_MAIL_SKIPPED = 'skipped: handled by eStore Factory';

/**
 * True when eStore Factory signs this account in, and so sends its sign-up code and
 * password reset itself: the eStore Factory pages are switched on (ESF_PAGES_ORIGIN)
 * and the account is an ordinary seller. Agency owners, agency and eStore Factory
 * clients, staff and admins still sign up / sign in on the dashboard's own pages, so
 * their mails are still sent from here; so is everyone's while the eStore Factory
 * pages are off (local, staging). An unknown account gets its mail too.
 */
const esfSignsInUser = (user) => {
    if (!ESF_HANDLES_SIGN_IN_MAILS || !user) return false;
    const { estorefactory } = require('../../config/estorefactory.js');
    if (!estorefactory().enabled) return false;
    return user.accessType === 'user'
        && user.packageType !== 'AGENCY'
        && !user.isAgencyClient
        && !user.isEsfClient
        && !user.agencyId;
};

const esfLogoAttachment = () => ({
    filename: 'esf-logo.png',
    path: ESF_LOGO_PATH,
    cid: ESF_LOGO_CID,
    contentType: 'image/png',
    contentDisposition: 'inline',
});

/** The logo <img>, for HTML built in code. */
const esfLogoImg = (width = 200) =>
    `<img src="cid:${ESF_LOGO_CID}" width="${width}" alt="eStore Factory" style="display:block;border:0;outline:none;text-decoration:none;height:auto;width:${width}px;max-width:100%;">`;

/**
 * The one sender address of every mail: eStore Factory's no-reply address. ESF_FROM_EMAIL overrides it (it must be a
 * verified SES sender: the estorefactory.com domain with DKIM, so Gmail shows "signed-by estorefactory.com").
 */
const esfFromEmail = () => (process.env.ESF_FROM_EMAIL || '').trim() || ESF_NO_REPLY_EMAIL;

/** Where replies go (the default Reply-To): eStore Factory support. ESF_REPLY_TO overrides it. */
const esfReplyTo = () => (process.env.ESF_REPLY_TO || '').trim() || ESF_SUPPORT_EMAIL;

/** `eStore Factory <no-reply@estorefactory.com>` (or ESF_FROM_EMAIL). */
const esfFrom = () => `${ESF_SENDER_NAME} <${esfFromEmail()}>`;

/**
 * Brands one outgoing mail: From is always eStore Factory, Reply-To defaults to
 * eStore Factory support (a team mail that replies to the user keeps its own),
 * the logo is attached (once) when the html references it, and {{esfYear}} is filled.
 * Returns a new options object; the input is not changed.
 */
const withEsfBrand = (mailOptions) => {
    const opts = { ...mailOptions, from: esfFrom() };
    if (!opts.replyTo) opts.replyTo = esfReplyTo();
    if (typeof opts.html === 'string') {
        opts.html = opts.html.replace(/\{\{esfYear\}\}/g, String(new Date().getFullYear()));
        if (opts.html.includes(`cid:${ESF_LOGO_CID}`)) {
            const existing = Array.isArray(opts.attachments) ? opts.attachments : [];
            if (!existing.some((a) => a && a.cid === ESF_LOGO_CID)) {
                opts.attachments = [...existing, esfLogoAttachment()];
            }
        }
    }
    return opts;
};

module.exports = {
    ESF_SENDER_NAME,
    ESF_SUPPORT_EMAIL,
    ESF_NO_REPLY_EMAIL,
    ESF_LOGO_CID,
    ESF_LOGO_PATH,
    ESF_COLORS,
    ESF_HANDLES_SIGN_IN_MAILS,
    SIGN_IN_MAIL_SKIPPED,
    esfSignsInUser,
    esfLogoAttachment,
    esfLogoImg,
    esfFromEmail,
    esfReplyTo,
    esfFrom,
    withEsfBrand,
};
