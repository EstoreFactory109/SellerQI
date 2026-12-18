/**
 * Sends every SellerQI email once, one after another, to a single test address.
 *
 *   node server/scripts/sendAllTestEmails.js                 -> ayanm102435@gmail.com
 *   node server/scripts/sendAllTestEmails.js you@example.com -> that address
 *   node server/scripts/sendAllTestEmails.js --only otp,weekly
 *   node server/scripts/sendAllTestEmails.js --dry [--out <dir>]
 *       -> builds every mail without sending (nodemailer stream transport),
 *          checks the eStore Factory logo is attached inline, writes each html to <dir>
 *
 * Safety:
 *  - Every outgoing message is rewritten to the single test address (to / cc / bcc),
 *    whatever the sender function asked for, so team-notification mails
 *    (ADMIN_EMAIL_ID, FIXIT_PURCHASE_NOTIFY_EMAIL, support@...) never reach real inboxes.
 *  - No database is needed: models and resolveRecipientEmail are stubbed with
 *    fixed sample data. Nothing is written to Mongo.
 *  - Subjects get a "[n/N key]" prefix so the mails are easy to tell apart.
 *  - Credentials are read from the repo .env and are never printed.
 *  - Every mail goes out as eStore Factory with its logo attached inline (cid:esf-logo@estorefactory),
 *    which the senders do through Services/Email/esfBrand.js. A seller's sign-up / sign-in code and
 *    password reset link are sent by eStore Factory itself while its pages are on (ESF_PAGES_ORIGIN),
 *    so those senders skip and are reported as skipped; an agency owner's are still sent.
 */
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

const fs = require('fs');
const os = require('os');
const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? String(args[onlyIdx + 1] || '').split(',').filter(Boolean) : null;
const DRY = args.includes('--dry');
const outIdx = args.indexOf('--out');
const OUT_DIR = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(os.tmpdir(), 'esf-email-preview');
const TARGET = args.find((a, i) => /@/.test(a) && i !== onlyIdx + 1 && i !== outIdx + 1) || 'ayanm102435@gmail.com';

// Team-notification recipients: point them at the test address. ADMIN_EMAIL_ID is
// left alone on purpose: some mails use its first entry as the From address, which
// must stay a verified sender. Recipients are forced to TARGET by the transport wrapper below.
process.env.FIXIT_PURCHASE_NOTIFY_EMAIL = TARGET;

// ---------- stubs (no database) ----------
const chain = (value) => {
    const c = {
        select: () => c, lean: () => c, sort: () => c, limit: () => c, populate: () => c, exec: () => c,
        then: (res, rej) => Promise.resolve(value).then(res, rej),
        catch: (rej) => Promise.resolve(value).catch(rej),
        finally: (fn) => Promise.resolve(value).finally(fn),
    };
    return c;
};
const FIXTURE_USER = {
    _id: '64b000000000000000000001', firstName: 'Test', lastName: 'Seller', email: TARGET,
    phone: '+1 555 010 1234', whatsapp: '+1 555 010 1234', packageType: 'PRO', isInTrialPeriod: false,
    isEsfClient: true, sellerCentral: '64b000000000000000000002',
};
const FIXTURE_SELLER = { brand: 'Acme Brands', sellerAccount: [{ country: 'US', region: 'NA' }] };
const modelStub = (file) => {
    const lower = file.toLowerCase();
    const fixture = lower.includes('usermodel') || /[\\/]user[^\\/]*$/.test(lower) ? FIXTURE_USER
        : lower.includes('seller') ? FIXTURE_SELLER
            : lower.includes('fixitsubscription') ? { currentPeriodEnd: new Date(Date.now() + 25 * 864e5) }
                : null;
    class Doc {
        constructor(d) { Object.assign(this, d); }
        async save() { return this; }
        async markAsSent() {} async markAsFailed() {} async markAsDelivered() {}
    }
    return new Proxy(Doc, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (typeof prop !== 'string') return undefined;
            if (prop === 'find') return () => chain([]);
            return () => chain(fixture);
        },
    });
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
    let resolved = '';
    try { resolved = Module._resolveFilename(request, parent, isMain); } catch { /* builtin / unresolved */ }
    const norm = resolved.replace(/\\/g, '/');
    if (norm.startsWith(SERVER.replace(/\\/g, '/')) && norm.includes('/models/')) return modelStub(norm);
    if (norm.endsWith('/Services/Email/resolveRecipientEmail.js')) return { resolveRecipientEmail: async () => TARGET };
    if (norm.endsWith('/utils/Logger.js')) {
        const log = (lvl) => (...a) => { if (lvl !== 'info') console.log(`   [${lvl}]`, ...a); };
        return { info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
    }
    return origLoad.apply(this, arguments);
};

// ---------- force every outgoing message to the test address ----------
const nodemailer = require('nodemailer');
let counter = 0;
let currentKey = '';
let TOTAL = 0;
const sentLog = [];
const LOGO_CID = 'esf-logo@estorefactory';
const origCreate = nodemailer.createTransport.bind(nodemailer);
nodemailer.createTransport = (...a) => {
    // --dry: build the full MIME message in memory instead of talking to SES.
    const t = DRY ? origCreate({ streamTransport: true, buffer: true, newline: 'unix' }) : origCreate(...a);
    const send = t.sendMail.bind(t);
    t.sendMail = async (opts, cb) => {
        const o = { ...opts, to: TARGET };
        delete o.cc; delete o.bcc;
        counter += 1;
        o.subject = `[${counter}/${TOTAL} ${currentKey}] ${opts.subject}`;
        const html = typeof opts.html === 'string' ? opts.html : '';
        const usesLogo = html.includes(`cid:${LOGO_CID}`);
        const attachesLogo = (opts.attachments || []).some((att) => att && att.cid === LOGO_CID);
        sentLog.push({ key: currentKey, from: String(opts.from), replyTo: String(opts.replyTo || ''), subject: o.subject, usesLogo, attachesLogo });
        if (DRY) {
            fs.mkdirSync(OUT_DIR, { recursive: true });
            // Inline the logo so the saved page shows what a mail client shows.
            const logo = `data:image/png;base64,${fs.readFileSync(path.join(SERVER, 'Emails', 'assets', 'esf-logo.png')).toString('base64')}`;
            fs.writeFileSync(path.join(OUT_DIR, `${currentKey}.html`), html.split(`cid:${LOGO_CID}`).join(logo));
            const info = await send(o);
            const raw = info.message.toString();
            if (usesLogo && !raw.includes(`Content-ID: <${LOGO_CID}>`)) throw new Error('logo referenced but not attached inline');
            return cb ? cb(null, info) : info;
        }
        return cb ? send(o, cb) : send(o);
    };
    return t;
};
// Silence the SES verify() ping some modules run at require time.
// (kept: it just logs through the stubbed logger)

const E = (f) => require(path.join(SERVER, 'Services', 'Email', f));
const dashboard = 'https://app.sellerqi.com/seller-central-checker/dashboard';
const alertsPayload = {
    productContentChange: { count: 2, products: [{ asin: 'B0TEST0001', title: 'Sample Product One', sku: 'SKU-1' }, { asin: 'B0TEST0002', title: 'Sample Product Two', sku: 'SKU-2' }] },
    negativeReviews: { count: 1, products: [{ asin: 'B0TEST0003', title: 'Sample Product Three', rating: 3.4 }] },
    buyBoxMissing: { count: 1, products: [{ asin: 'B0TEST0004', title: 'Sample Product Four' }] },
    aplusMissing: { count: 3, products: [] },
    salesDrop: { count: 1, drops: [{ date: '2026-12-10', drop: 32 }] },
    lowInventory: { count: 2, products: [] },
    strandedInventory: { count: 1, products: [] },
    inboundShipment: { count: 1, products: [] },
};
const purchase = {
    _id: '64b000000000000000000010', userId: FIXTURE_USER._id, packageName: 'Listing Fix Pack', tasks: 10,
    amount: 29900, currency: 'usd', billing: 'monthly', period: 1, country: 'US', region: 'NA',
    stripeSubscriptionId: 'sub_TEST', paidAt: new Date(), duplicate: false,
};
const subscription = { userId: FIXTURE_USER._id, packageName: 'Listing Fix Pack', tasks: 10, status: 'canceled', country: 'US', region: 'NA', stripeSubscriptionId: 'sub_TEST', currentPeriodEnd: new Date(Date.now() + 20 * 864e5) };

// The accounts a sign-in mail is sent for: an ordinary seller (eStore Factory signs them in) and an agency owner.
const SELLER = { accessType: 'user', packageType: 'PRO', isAgencyClient: false, isEsfClient: false, agencyId: null };
const AGENCY_OWNER = { ...SELLER, accessType: 'enterpriseAdmin', packageType: 'AGENCY' };

const JOBS = [
    // A seller's sign-up / sign-in code and password reset: sent by eStore Factory while its pages are on, these skip.
    // An agency owner signs up on the dashboard, so theirs are still sent.
    ['otp', 'Verification code (seller sign-up / sign-in)', () => E('SendOtp.js').sendEmail(TARGET, 'Test', '123456', null, { user: SELLER })],
    ['otp-agency', 'Verification code (agency owner sign-up)', () => E('SendOtp.js').sendEmail(TARGET, 'Test', '123456', null, { user: AGENCY_OWNER })],
    ['otp-add-email', 'Verification code (address added in settings)', () => E('SendOtp.js').sendEmail(TARGET, 'Test', '123456', null, { fanOut: false, agencyRedirect: false })],
    ['reset', 'Password reset link (seller)', () => E('SendResetLink.js').sendEmailResetLink(TARGET, 'Test', 'https://app.sellerqi.com/reset-password?token=TEST', null, { user: SELLER })],
    ['reset-agency', 'Password reset link (agency owner)', () => E('SendResetLink.js').sendEmailResetLink(TARGET, 'Test', 'https://app.sellerqi.com/reset-password?token=TEST', null, { user: AGENCY_OWNER })],
    ['auth-link', 'Account link (auth link)', () => E('SendAuthLinkEmail.js').sendAuthLinkEmail({ email: TARGET, subject: 'Confirm your email address', title: 'Confirm your email', subtitle: 'One more step', intro: 'Use the button below to confirm your address.', buttonLabel: 'Confirm email', link: 'https://app.sellerqi.com/confirm?token=TEST', note: 'This link expires in 24 hours.', logLabel: 'test' })],
    ['esf-invite', 'Portal invite', () => E('SendEsfInviteEmail.js').sendEsfInviteEmail({ email: TARGET, role: 'CLIENT', inviterName: 'Test Admin', inviteLink: 'https://app.sellerqi.com/esf/invite?token=TEST', expiresAt: new Date(Date.now() + 7 * 864e5) })],
    ['welcome-analysis', 'Analysis ready', () => E('SendAnalysisReadyEmail.js').sendAnalysisReadyEmail(TARGET, 'Test', dashboard)],
    ['after-48h', 'Connect-account reminder (48h)', () => E('sendEmailAfter48hrs.js').sendAnalysisReadyEmail(TARGET, 'Test', 'https://app.sellerqi.com/login')],
    ['upgrade-reminder', 'Trial ending / upgrade reminder', () => E('ReminderEmailToUpgrade.js').RemiderEmail(TARGET, 3, 'Test', 'https://app.sellerqi.com/pricing')],
    ['weekly', 'Weekly report', () => E('SendWeeklyEmail.js').sendWeeklyEmailToUser('Test', TARGET, 'US', 'Acme Brands', 82, 4, 3, 2, 5, 6, 1, 21, 118)],
    ['alerts-full', 'Alerts (full)', () => E('SendAlertsEmail.js').sendAlertsEmail(TARGET, 'Test', alertsPayload, undefined, null, {})],
    ['alerts-summary', 'Alerts (summary)', () => E('SendAlertsEmail.js').sendAlertsEmail(TARGET, 'Test', alertsPayload, undefined, null, { summaryOnly: true })],
    ['six-month', 'Six-month inactivity warning', () => E('SendSixMonthAccountWarning.js').sendSixMonthAccountWarning({ email: TARGET, firstName: 'Test', lastName: 'Seller', registeredAt: new Date(Date.now() - 170 * 864e5) })],
    ['suspended', 'Account suspended', () => E('SendAccountSuspendedEmail.js').sendAccountSuspendedEmail({ email: TARGET, firstName: 'Test', lastName: 'Seller' })],
    ['fixit-ack', 'Fix it acknowledgement (to buyer)', () => E('SendFixItAcknowledgementEmail.js').sendFixItAcknowledgementEmail(purchase)],
    ['esf-reports', 'eStore Factory reports (PDF)', async () => {
        const m = E('SendEsfReportsEmail.js');
        return m.sendEsfReportsEmail({
            email: TARGET, firstName: 'Test', userId: null, cadenceLabel: 'Weekly',
            reports: [{ name: 'Sales summary', date: 'Dec 7 – Dec 13, 2026', insight: 'Sales up 8% week over week', tone: 'good', marketplaceLabel: 'US' }, { name: 'Inventory health', date: 'Dec 13, 2026', insight: '3 SKUs at risk of stock-out', tone: 'watch' }],
            attachments: [{ filename: 'sample-report.pdf', content: Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF') }],
            transport: m.createReportsTransport(),
        });
    }],
    // internal / team notifications (recipients forced to the test address)
    ['internal-registered', 'New user registered (team)', () => E('SendEmailOnRegistered.js').sendRegisteredEmail('64b000000000000000000001', 'Test', 'Seller', '+1 555 010 1234', TARGET, null)],
    ['internal-support', 'Support message (team)', () => E('SendClientMessageEmail.js').sendEmail(TARGET, 'Test', 'This is a sample support message.', 'Sample support request', 'Technical', null)],
    ['internal-cancel-feedback', 'Cancellation feedback (team)', () => E('SendCancellationFeedbackEmail.js').sendCancellationFeedbackEmail({ ...FIXIT_USER_LIKE(), }, { reason: 'too_expensive', feedback: 'Sample feedback text.', wantsProductUpdates: true })],
    ['internal-trial-to-pro', 'Trial converted to Pro (team)', () => E('SendTrialToProSupportEmail.js').sendTrialToProSupportEmail({ userId: null, firstName: 'Test', lastName: 'Seller', userEmail: TARGET, userPhone: '+1 555 010 1234', planType: 'PRO', amountPaid: '$99', invoiceNumber: 'INV-TEST', invoiceId: 'in_TEST', recipientEmail: TARGET })],
    ['internal-fixit-purchase', 'Fix it purchase (team)', () => E('SendFixItPurchaseEmail.js').sendFixItPurchaseEmail(purchase)],
    ['internal-fixit-cancel', 'Fix it cancellation (team)', () => E('SendFixItPurchaseEmail.js').sendFixItCancellationEmail(subscription)],
    ['internal-esf-access', 'ESF access shared (team)', () => E('SendFixItPurchaseEmail.js').sendEsfAccessSharedEmail(FIXTURE_USER._id)],
];

function FIXIT_USER_LIKE() {
    return { ...FIXTURE_USER, save: async () => {} };
}

(async () => {
    const jobs = JOBS.filter(([key]) => !only || only.includes(key));
    TOTAL = jobs.length;
    const { SIGN_IN_MAIL_SKIPPED } = E('esfBrand.js');
    console.log(DRY
        ? `Building ${TOTAL} mails without sending (dry run); html written to ${OUT_DIR}\n`
        : `Sending ${TOTAL} mails to ${TARGET} (all recipients forced to this address)\n`);
    const results = [];
    for (const [key, label, run] of jobs) {
        currentKey = key;
        process.stdout.write(`- ${key.padEnd(26)} ${label} ... `);
        try {
            const before = sentLog.length;
            const r = await run();
            if (r === SIGN_IN_MAIL_SKIPPED) {
                console.log('skipped (handled by eStore Factory)');
                results.push({ key, ok: true, skipped: true });
            } else {
                const failed = r === false || (r && r.success === false);
                const last = sentLog.length > before ? sentLog[sentLog.length - 1] : null;
                const logoOk = !last || !last.usesLogo || last.attachesLogo;
                console.log(failed ? 'FAILED (sender returned false)' : `${DRY ? 'built' : 'sent'}${last && last.usesLogo ? ' (logo inline)' : ''}${logoOk ? '' : ' - LOGO NOT ATTACHED'}`);
                results.push({ key, ok: !failed && logoOk });
            }
        } catch (e) {
            console.log(`FAILED: ${e.message}`);
            results.push({ key, ok: false, error: e.message });
        }
        if (!DRY) await new Promise((r) => setTimeout(r, 1500));
    }
    console.log('\nFrom headers used:');
    [...new Set(sentLog.map((s) => s.from))].forEach((f) => console.log('  ', f));
    console.log('Reply-To headers used:');
    [...new Set(sentLog.map((s) => s.replyTo))].forEach((f) => console.log('  ', f || '(none)'));
    const bad = results.filter((r) => !r.ok);
    const skipped = results.filter((r) => r.skipped);
    console.log(`\nDone: ${results.length - bad.length - skipped.length}/${results.length} ${DRY ? 'built' : 'sent'}${skipped.length ? `, skipped: ${skipped.map((b) => b.key).join(', ')}` : ''}${bad.length ? `, failed: ${bad.map((b) => b.key).join(', ')}` : ''}`);
    process.exit(bad.length ? 1 : 0);
})();
