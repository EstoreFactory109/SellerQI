/**
 * Sends every SellerQI email once, one after another, to a single test address.
 *
 *   node server/scripts/sendAllTestEmails.js                 -> ayanm102435@gmail.com
 *   node server/scripts/sendAllTestEmails.js you@example.com -> that address
 *   node server/scripts/sendAllTestEmails.js --only otp,weekly
 *
 * Safety:
 *  - Every outgoing message is rewritten to the single test address (to / cc / bcc),
 *    whatever the sender function asked for, so team-notification mails
 *    (ADMIN_EMAIL_ID, FIXIT_PURCHASE_NOTIFY_EMAIL, support@...) never reach real inboxes.
 *  - No database is needed: models and resolveRecipientEmail are stubbed with
 *    fixed sample data. Nothing is written to Mongo.
 *  - Subjects get a "[n/N key]" prefix so the mails are easy to tell apart.
 *  - Credentials are read from the repo .env and are never printed.
 */
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? String(args[onlyIdx + 1] || '').split(',').filter(Boolean) : null;
const TARGET = args.find((a, i) => /@/.test(a) && i !== onlyIdx + 1) || 'ayanm102435@gmail.com';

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
const origCreate = nodemailer.createTransport.bind(nodemailer);
nodemailer.createTransport = (...a) => {
    const t = origCreate(...a);
    const send = t.sendMail.bind(t);
    t.sendMail = (opts, cb) => {
        const o = { ...opts, to: TARGET };
        delete o.cc; delete o.bcc;
        counter += 1;
        o.subject = `[${counter}/${TOTAL} ${currentKey}] ${opts.subject}`;
        sentLog.push({ key: currentKey, from: String(opts.from), subject: o.subject });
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

const JOBS = [
    ['otp', 'Verification code', () => E('SendOtp.js').sendEmail(TARGET, 'Test', '123456', null)],
    ['reset', 'Password reset link', () => E('SendResetLink.js').sendEmailResetLink(TARGET, 'Test', 'https://app.sellerqi.com/reset-password?token=TEST', null)],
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
    console.log(`Sending ${TOTAL} SellerQI mails to ${TARGET} (all recipients forced to this address)\n`);
    const results = [];
    for (const [key, label, run] of jobs) {
        currentKey = key;
        process.stdout.write(`- ${key.padEnd(26)} ${label} ... `);
        try {
            const r = await run();
            const ok = r !== false && r !== undefined ? true : r === undefined;
            console.log(r === false ? 'FAILED (sender returned false)' : 'sent');
            results.push({ key, ok: r !== false });
        } catch (e) {
            console.log(`FAILED: ${e.message}`);
            results.push({ key, ok: false, error: e.message });
        }
        await new Promise((r) => setTimeout(r, 1500));
    }
    console.log('\nFrom headers used:');
    [...new Set(sentLog.map((s) => s.from))].forEach((f) => console.log('  ', f));
    const bad = results.filter((r) => !r.ok);
    console.log(`\nDone: ${results.length - bad.length}/${results.length} sent${bad.length ? `, failed: ${bad.map((b) => b.key).join(', ')}` : ''}`);
    process.exit(bad.length ? 1 : 0);
})();
