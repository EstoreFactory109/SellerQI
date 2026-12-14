/**
 * Every eStore Factory payment, for the billing page, and the printable eStore Factory invoice.
 *
 *   - BidBison plans and Refunzo commission: written here (models/billing/CustomerInvoiceModel.js)
 *     when Stripe says a charge was paid, failed or voided.
 *   - Fix it packages: SellerQI's own FixItPurchase rows (one per paid period) are read as they are,
 *     so a Fix it payment is never stored twice.
 */
const crypto = require('crypto');
const CustomerInvoice = require('../../models/billing/CustomerInvoiceModel.js');
const FixItPurchase = require('../../models/system/FixItPurchaseModel.js');
const User = require('../../models/user-auth/userModel.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const PRODUCT_NAMES = { sellerqi: 'Fix it', bidbison: 'BidBison', refunzo: 'Refunzo' };

/** Our own number for a charge Stripe gave none (a one-time Checkout payment). */
/** A settled charge stays settled; only these later reports are refused for it. */
const SETTLED = ['paid', 'refunded'];
const DOWNGRADES = ['due', 'void'];

const ownNumber = () => `ESF-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

/**
 * Records a charge once. It is found again by its Stripe invoice, else its payment intent, so the
 * webhook and the page reporting the same payment write one row; a second report only moves its status.
 *
 * @param {{ userId, product: 'bidbison'|'refunzo', description: string, amountCents: number,
 *           currency?: string, status?: 'paid'|'due'|'void'|'refunded', number?: string|null,
 *           stripeInvoiceId?: string|null, stripePaymentIntentId?: string|null, hostedUrl?: string|null, issuedAt?: Date }} entry
 */
const record = async (entry) => {
    const key = entry.stripeInvoiceId ? { stripeInvoiceId: entry.stripeInvoiceId }
        : entry.stripePaymentIntentId ? { stripePaymentIntentId: entry.stripePaymentIntentId }
            : null;
    if (!key) throw new Error('A ledger entry needs its Stripe invoice or payment intent');
    const set = { status: entry.status || 'paid', ...(entry.hostedUrl ? { hostedUrl: entry.hostedUrl } : {}) };
    const insert = {
        userId: entry.userId,
        product: entry.product,
        description: String(entry.description).slice(0, 255),
        amountCents: entry.amountCents,
        currency: String(entry.currency || 'USD').toUpperCase(),
        number: String(entry.number || ownNumber()).slice(0, 40),
        stripeInvoiceId: entry.stripeInvoiceId || null,
        stripePaymentIntentId: entry.stripePaymentIntentId || null,
        issuedAt: entry.issuedAt || new Date(),
    };
    for (const field of Object.keys(set)) delete insert[field];
    // Stripe does not send events in order: a late "failed"/"open" or "void" report must never undo a payment.
    if (DOWNGRADES.includes(set.status)) {
        const moved = await CustomerInvoice.findOneAndUpdate({ ...key, status: { $nin: SETTLED } }, { $set: set }, { new: true }).lean();
        if (moved) return moved;
        try {
            // New charge: insert it. An existing settled row matches the key and stays as it is.
            return await CustomerInvoice.findOneAndUpdate(key, { $setOnInsert: { ...insert, ...set } }, { upsert: true, new: true }).lean();
        } catch (error) {
            if (error?.code !== 11000) throw error;
            return CustomerInvoice.findOne(key).lean();
        }
    }
    try {
        return await CustomerInvoice.findOneAndUpdate(key, { $set: set, $setOnInsert: insert }, { upsert: true, new: true }).lean();
    } catch (error) {
        // Two writers racing on the same new charge: the other one inserted it, so just update it.
        if (error?.code !== 11000) throw error;
        return CustomerInvoice.findOneAndUpdate(key, { $set: set }, { new: true }).lean();
    }
};

const LIMIT = 200;
const SHOWN_FIX_IT = ['paid', 'refunded'];

/** A paid Fix it period, in the ledger's shape. */
const fixItEntry = (p) => ({
    _id: p._id,
    userId: p.userId,
    number: `FIX-${String(p._id).slice(-8).toUpperCase()}`,
    product: 'sellerqi',
    description: `Fix it ${p.packageName}${p.country ? ` · ${p.country}` : ''}${p.period ? ` · month ${p.period}` : ''}`,
    amountCents: Math.round(Number(p.amount || 0) * 100),
    currency: String(p.currency || 'USD').toUpperCase(),
    status: p.status,
    amountRefundedCents: Math.round(Number(p.amountRefunded || 0) * 100),
    issuedAt: p.paidAt || p.createdAt,
    hostedUrl: null,
});

/** Every payment of the person, newest first. */
const list = async (userId) => {
    const [own, fixIt] = await Promise.all([
        CustomerInvoice.find({ userId }).sort({ issuedAt: -1 }).limit(LIMIT).lean(),
        FixItPurchase.find({ userId, status: { $in: SHOWN_FIX_IT } }).sort({ paidAt: -1 }).limit(LIMIT).lean(),
    ]);
    return [...own, ...fixIt.map(fixItEntry)]
        .sort((a, b) => new Date(b.issuedAt) - new Date(a.issuedAt))
        .slice(0, LIMIT);
};

/** One payment of the person (a ledger row or a Fix it period), or null. */
const findOwn = async (userId, invoiceId) => {
    if (!/^[0-9a-f]{24}$/i.test(String(invoiceId))) return null;
    const own = await CustomerInvoice.findOne({ _id: invoiceId, userId }).lean();
    if (own) return own;
    const fixIt = await FixItPurchase.findOne({ _id: invoiceId, userId, status: { $in: SHOWN_FIX_IT } }).lean();
    return fixIt ? fixItEntry(fixIt) : null;
};

const publicInvoice = (i) => ({
    id: String(i._id),
    number: i.number,
    product: i.product,
    productName: PRODUCT_NAMES[i.product] || i.product,
    description: i.description,
    amount: i.amountCents / 100,
    currency: i.currency,
    status: i.status,
    issuedAt: i.issuedAt,
    hostedUrl: i.hostedUrl || null,
});

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents, currency) => {
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
    } catch (_) {
        return `${(cents / 100).toFixed(2)} ${currency}`;
    }
};
const day = (d) => new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A printable eStore Factory invoice. Only its owner can fetch it. */
const invoiceHtml = async (userId, invoiceId) => {
    const invoice = await findOwn(userId, invoiceId);
    if (!invoice) throw new ApiError(404, 'Invoice not found.');
    const user = await User.findById(userId).select('firstName lastName email').lean();
    if (!user) throw new ApiError(404, 'User not found.');
    const total = money(invoice.amountCents, invoice.currency);
    const refunded = invoice.amountRefundedCents > 0 ? `<tr><td colspan="2" class="r">Refunded</td><td class="r">-${escapeHtml(money(invoice.amountRefundedCents, invoice.currency))}</td></tr>` : '';
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>eStore Factory invoice ${escapeHtml(invoice.number)}</title><style>
body{font-family:system-ui,"Segoe UI",sans-serif;color:#0A1A2E;max-width:720px;margin:40px auto;padding:0 24px}h1{color:#015091;margin:0}
table{width:100%;border-collapse:collapse;margin-top:28px}th,td{padding:12px;border-bottom:1px solid #DDE5EE;text-align:left}.r{text-align:right}
.top{display:flex;justify-content:space-between}.paid{color:#17794A;font-weight:700}.due{color:#CF2A21;font-weight:700}
@media print{body{margin:0}}</style></head><body>
<div class="top"><div><h1>eStore Factory</h1><p>Invoice ${escapeHtml(invoice.number)}</p></div>
<div class="r"><p>Date: ${escapeHtml(day(invoice.issuedAt))}</p><p class="${invoice.status === 'paid' || invoice.status === 'refunded' ? 'paid' : 'due'}">${escapeHtml(invoice.status.toUpperCase())}</p></div></div>
<p><b>Billed to</b><br>${escapeHtml(`${user.firstName || ''} ${user.lastName || ''}`.trim())}<br>${escapeHtml(user.email)}</p>
<table><tr><th>Description</th><th>Service</th><th class="r">Amount</th></tr>
<tr><td>${escapeHtml(invoice.description)}</td><td>${escapeHtml(PRODUCT_NAMES[invoice.product] || invoice.product)}</td><td class="r">${escapeHtml(total)}</td></tr>
${refunded}<tr><td colspan="2" class="r"><b>Total</b></td><td class="r"><b>${escapeHtml(total)}</b></td></tr></table>
<p style="margin-top:40px;color:#4A5A6C;font-size:13px">Questions? support@estorefactory.com</p></body></html>`;
    return { filename: `estorefactory-invoice-${invoice.number}.html`, html };
};

/** Never lets a ledger write break a payment flow: the payment already happened, the row can be rebuilt. */
const recordSafely = (entry) => record(entry).catch((error) => {
    logger.error(`[Billing] could not record ${entry.product} payment ${entry.stripeInvoiceId || entry.stripePaymentIntentId}: ${error.message}`);
    return null;
});

module.exports = { record, recordSafely, list, publicInvoice, invoiceHtml, PRODUCT_NAMES };
