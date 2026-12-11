const { database } = require('./client.js');
const now = () => new Date();
const spec = (name, key, nulls, defaults) => ({ collection: `esf_${name}`, key, nulls, defaults });
// People and their Amazon connection are SellerQI's own (User, Seller, RegionGrant): there is no esf_users here.
// ---- collections --------------------------------------------------------------------------------------------------------
const specs = {
    refreshTokens: spec('refresh_tokens', 'id', ['userAgent', 'ipAddress', 'revokedAt'], () => ({ createdAt: now() })),
    securityEvents: spec('security_events', 'id', ['userId', 'ipAddress', 'userAgent', 'detail'], () => ({ createdAt: now() })),
    passwordResets: spec('password_resets', 'userId', []),
    // The sign-up verification code of a person not verified yet (hashed, with its expiry, send time and attempt count).
    otpCodes: spec('otp_codes', 'userId', ['otpHash', 'otpExpiresAt', 'otpSentAt'], () => ({ otpAttempts: 0 })),
    appSubscriptions: spec('app_subscriptions', 'id', ['features', 'renewsAt'], () => ({ currency: 'USD', billingInterval: 'month', status: 'active', createdAt: now(), updatedAt: now() })),
    appAccounts: spec('app_accounts', 'id', ['lastError', 'appUserRef', 'claimedAt', 'readyAt'], () => ({ status: 'pending', attempts: 0, createdAt: now(), updatedAt: now() })),
    invoices: spec('invoices', 'id', [], () => ({ currency: 'USD', status: 'paid', createdAt: now() })),
    paymentMethods: spec('payment_methods', 'userId', ['stripePaymentMethodId'], () => ({ updatedAt: now() })),
    billingCustomers: spec('billing_customers', 'id', [], () => ({ createdAt: now() })),
    billingSubscriptions: spec('billing_subscriptions', 'id', ['planKey', 'currentPeriodStart', 'currentPeriodEnd', 'trialStart', 'trialEnd', 'canceledAt', 'country', 'region'], () => ({ billingInterval: 'month', amountCents: 0, currency: 'USD', cancelAtPeriodEnd: false, createdAt: now(), updatedAt: now() })),
    appPurchases: spec('app_purchases', 'id', ['stripePaymentIntentId', 'stripeSubscriptionId', 'stripeInvoiceId', 'period', 'periodEnd', 'cardBrand', 'cardLast4', 'context', 'paidAt', 'refundedAt'], () => ({ status: 'pending', currency: 'USD', amountRefundedCents: 0, createdAt: now(), updatedAt: now() })),
    usageRecords: spec('usage_records', 'id', ['commissionInvoiceId'], () => ({ status: 'recorded' })),
    commissionInvoices: spec('commission_invoices', 'id', ['stripeInvoiceId', 'number', 'hostedUrl', 'chargeAfter', 'lastError', 'paidAt'], () => ({ amountMinor: 0, status: 'draft', attempts: 0, updatedAt: now() })),
    stripeEvents: spec('stripe_events', 'id', [], () => ({ receivedAt: now() })),
    serviceClients: spec('service_clients', 'id', ['rotatedAt'], () => ({ status: 'active', createdAt: now() })),
    serviceRefreshTokens: spec('service_refresh_tokens', 'id', ['revokedAt', 'replacedBy'], () => ({ createdAt: now() })),
    integrationOutbox: spec('integration_outbox', 'id', ['userId', 'aggregateId', 'data', 'lastError', 'queuedAt', 'sentAt'], () => ({ status: 'pending', attempts: 0 }))
};
// The only collection not holding rows: one counter per sequence (the outbox `seq`, which MongoDB cannot auto-increment).
const COUNTERS = 'esf_counters';
const collection = (s) => database().collection(s.collection);
// Database document -> row (key back to its field name, empty optional fields as null).
const toRow = (s, doc) => {
    if (!doc)
        return undefined;
    const { _id, ...rest } = doc;
    const row = { ...rest, [s.key]: _id };
    for (const field of s.nulls)
        if (row[field] === undefined)
            row[field] = null;
    return row;
};
const toRows = (s, docs) => docs.map((d) => toRow(s, d));
// Row (as the caller gives it, defaults left out) -> the document to insert: defaults applied, `undefined` ignored, empty optional fields null.
const toDoc = (s, data) => {
    const given = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
    const merged = { ...s.defaults?.(), ...given };
    for (const field of s.nulls)
        if (merged[field] === undefined)
            merged[field] = null;
    const { [s.key]: id, ...rest } = merged;
    return { _id: id, ...rest };
};
// An upsert that only changes what the caller gave. Defaults and empty optional fields are written only when the row is
// created ($setOnInsert), so an update that leaves a field out never resets it (country, currency, cancelAtPeriodEnd...).
// `keyFields` are the fields the row is found by: they are written on insert only. A field given as null is set to null.
const toUpsert = (s, data, keyFields) => {
    const inserted = toDoc(s, data);
    const set = {};
    for (const [field, value] of Object.entries(data)) {
        if (value === undefined || field === s.key || field === 'createdAt' || keyFields.includes(field))
            continue;
        set[field] = value;
    }
    if (s.defaults && 'updatedAt' in s.defaults())
        set.updatedAt = new Date();
    const setOnInsert = {};
    for (const [field, value] of Object.entries(inserted)) {
        if (!(field in set))
            setOnInsert[field] = value;
    }
    return { $set: set, $setOnInsert: setOnInsert };
};

module.exports = { specs, COUNTERS, collection, toRow, toRows, toDoc, toUpsert };
