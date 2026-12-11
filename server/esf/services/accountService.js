const { z } = require('zod');
const { AccountRepository } = require('../repositories/accountRepository.js');
const { RefreshTokenRepository } = require('../repositories/refreshTokenRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { AuditService } = require('./auditService.js');
const { PasswordService } = require('./passwordService.js');
const APP_IDS = ['sellerqi', 'bidbison', 'refunzo'];
const APP_NAMES = { sellerqi: 'SellerQI', bidbison: 'BidBison', refunzo: 'Refunzo' };
// SellerQI's own limits: 2 to 50 characters.
const nameSchema = z.string().trim().min(2).max(50)
    .regex(/^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u, 'Use letters, spaces, hyphens or apostrophes only.');
const profileSchema = z.object({
    firstName: nameSchema,
    lastName: nameSchema,
    phone: z.string().trim().min(7).max(32)
});
const passwordSchema = z.object({
    currentPassword: z.string().max(200).optional(),
    newPassword: z.string().min(8, 'Password must be at least 8 characters.')
        .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, 'Password must be at most 72 bytes long.')
});
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
const day = (d) => d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const parseFeatures = (raw) => {
    try {
        const value = raw ? JSON.parse(raw) : [];
        return Array.isArray(value) ? value.filter((f) => typeof f === 'string') : [];
    }
    catch {
        return [];
    }
};
class AccountService {
    constructor(users = new UserRepository(), repo = new AccountRepository(), refreshTokens = new RefreshTokenRepository(), passwords = new PasswordService(), audit = new AuditService()) {
        this.users = users;
        this.repo = repo;
        this.refreshTokens = refreshTokens;
        this.passwords = passwords;
        this.audit = audit;
    }
    async updateProfile(userId, input) {
        const data = profileSchema.parse(input);
        const user = await this.users.updateProfile(userId, data);
        await this.audit.record('profile_updated', { userId });
        return { user: { id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email, phone: user.phone } };
    }
    async changePassword(userId, input) {
        const data = passwordSchema.parse(input);
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        // Google-only accounts have no password yet, so they may set one without a current password.
        if (user.passwordHash) {
            if (!data.currentPassword || !(await this.passwords.verify(data.currentPassword, user.passwordHash))) {
                throw new HttpError(400, 'Your current password is not correct.', 'WRONG_PASSWORD');
            }
        }
        // Also ends the person's SellerQI sessions (UserRepository.setPasswordHash).
        await this.users.setPasswordHash(userId, await this.passwords.hash(data.newPassword));
        await this.refreshTokens.revokeAllForUser(userId);
        await this.audit.record('password_changed', { userId });
        return { message: 'Password updated. Other devices have been signed out.' };
    }
    publicSubscription(s) {
        return {
            app: s.app,
            plan: s.plan,
            price: s.priceCents / 100,
            currency: s.currency,
            interval: s.billingInterval,
            status: s.status,
            features: parseFeatures(s.features),
            startedAt: s.startedAt,
            renewsAt: s.renewsAt
        };
    }
    // The Amazon connections on the account page, read from SellerQI (the only copy). Never the tokens themselves.
    async amazonAccounts(userId, connections = new (require('../repositories/amazonConnectionRepository.js').AmazonConnectionRepository)()) {
        const rows = await connections.listAccountsWithTokens(userId);
        return rows.map((a) => ({
            country: a.country,
            region: a.region,
            isPrimary: a.isPrimary,
            sellingPartnerId: a.sellingPartnerId,
            spConnected: Boolean(a.spApiRefreshToken),
            adsConnected: Boolean(a.adsRefreshToken && a.adsProfileId),
            adsProfileName: a.adsProfileName || null
        }));
    }
    async subscriptions(userId) {
        return (await this.repo.subscriptions(userId)).map((s) => this.publicSubscription(s));
    }
    async billing(userId) {
        const [subs, invs, pm] = await Promise.all([this.repo.subscriptions(userId), this.repo.invoices(userId), this.repo.paymentMethod(userId)]);
        return {
            subscriptions: subs.map((s) => this.publicSubscription(s)),
            paymentMethod: pm ? { brand: pm.brand, last4: pm.last4, expMonth: pm.expMonth, expYear: pm.expYear } : null,
            invoices: invs.map((i) => ({
                id: i.id, number: i.number, app: i.app, description: i.description,
                amount: i.amountCents / 100, currency: i.currency, status: i.status, issuedAt: i.issuedAt
            }))
        };
    }
    // Printable invoice (HTML now; the apps' own PDF invoices can replace this). Only the invoice's owner can fetch it.
    async invoiceHtml(userId, invoiceId) {
        const invoice = await this.repo.invoiceById(invoiceId);
        if (!invoice || invoice.userId !== userId)
            throw new HttpError(404, 'Invoice not found.');
        const user = await this.users.findById(userId);
        if (!user)
            throw new HttpError(404, 'User not found.');
        const appName = APP_NAMES[invoice.app] || invoice.app;
        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Invoice ${escapeHtml(invoice.number)}</title><style>
body{font-family:system-ui,"Segoe UI",sans-serif;color:#0A1A2E;max-width:720px;margin:40px auto;padding:0 24px}h1{color:#015091;margin:0}
table{width:100%;border-collapse:collapse;margin-top:28px}th,td{padding:12px;border-bottom:1px solid #DDE5EE;text-align:left}.r{text-align:right}
.top{display:flex;justify-content:space-between}.paid{color:#17794A;font-weight:700}.due{color:#CF2A21;font-weight:700}
@media print{body{margin:0}}</style></head><body>
<div class="top"><div><h1>eStore Factory</h1><p>Invoice ${escapeHtml(invoice.number)}</p></div>
<div class="r"><p>Date: ${escapeHtml(day(invoice.issuedAt))}</p><p class="${invoice.status === 'paid' ? 'paid' : 'due'}">${escapeHtml(invoice.status.toUpperCase())}</p></div></div>
<p><b>Billed to</b><br>${escapeHtml(`${user.firstName} ${user.lastName}`)}<br>${escapeHtml(user.email)}</p>
<table><tr><th>Description</th><th>App</th><th class="r">Amount</th></tr>
<tr><td>${escapeHtml(invoice.description)}</td><td>${escapeHtml(appName)}</td><td class="r">${escapeHtml(money(invoice.amountCents, invoice.currency))}</td></tr>
<tr><td colspan="2" class="r"><b>Total</b></td><td class="r"><b>${escapeHtml(money(invoice.amountCents, invoice.currency))}</b></td></tr></table>
<p style="margin-top:40px;color:#4A5A6C;font-size:13px">Questions? support@estorefactory.com</p></body></html>`;
        return { filename: `invoice-${invoice.number}.html`, html };
    }
}

module.exports = { APP_IDS, APP_NAMES, profileSchema, passwordSchema, AccountService };
