const { database } = require('./client.js');
const { specs } = require('./schema.js');
// A unique index over an optional field: rows with no value must not collide with each other (MySQL allowed many NULLs in a unique
// column, MongoDB would treat "missing" as one value), so only rows that have a string are indexed.
const uniqueWhenSet = (field, name) => [{ [field]: 1 }, { name, unique: true, partialFilterExpression: { [field]: { $type: 'string' } } }];
const unique = (keys, name) => [keys, { name, unique: true }];
const plain = (keys, name) => [keys, { name }];
// The same unique rules and lookups the MySQL tables had. `pnpm db:indexes` (and the server and worker on start) create what is missing;
// creating an index that already exists is harmless. The `_id` of each collection is its primary key and needs no index.
const INDEXES = {
    [specs.refreshTokens.collection]: [unique({ tokenHash: 1 }, 'token_hash_unique'), plain({ userId: 1 }, 'user_id_idx')],
    [specs.securityEvents.collection]: [plain({ userId: 1, createdAt: 1 }, 'user_idx'), plain({ type: 1, createdAt: 1 }, 'type_idx')],
    [specs.appSubscriptions.collection]: [unique({ userId: 1, app: 1 }, 'user_app_unique')],
    [specs.appAccounts.collection]: [unique({ userId: 1, app: 1 }, 'user_app_unique'), plain({ app: 1, status: 1, requestedAt: 1 }, 'queue_idx')],
    [specs.invoices.collection]: [unique({ number: 1 }, 'number_unique'), plain({ userId: 1, issuedAt: -1 }, 'user_id_idx')],
    [specs.billingCustomers.collection]: [unique({ userId: 1 }, 'user_unique'), unique({ stripeCustomerId: 1 }, 'stripe_unique')],
    [specs.billingSubscriptions.collection]: [unique({ stripeSubscriptionId: 1 }, 'stripe_unique'), plain({ userId: 1, app: 1 }, 'user_app_idx')],
    [specs.appPurchases.collection]: [
        uniqueWhenSet('stripePaymentIntentId', 'payment_intent_unique'),
        uniqueWhenSet('stripeInvoiceId', 'invoice_unique'),
        plain({ userId: 1, app: 1, country: 1, region: 1, packageKey: 1, status: 1 }, 'user_market_idx'),
        plain({ stripeSubscriptionId: 1, status: 1 }, 'subscription_idx')
    ],
    [specs.usageRecords.collection]: [unique({ app: 1, externalRef: 1 }, 'external_ref_unique'), plain({ app: 1, status: 1, createdAt: 1 }, 'status_idx'), plain({ userId: 1, app: 1, period: 1 }, 'user_idx')],
    [specs.commissionInvoices.collection]: [
        uniqueWhenSet('stripeInvoiceId', 'stripe_invoice_unique'),
        plain({ app: 1, status: 1, chargeAfter: 1 }, 'due_idx'),
        plain({ userId: 1, app: 1, period: 1, currency: 1 }, 'user_idx')
    ],
    [specs.serviceClients.collection]: [unique({ clientId: 1 }, 'client_id_unique'), plain({ app: 1 }, 'app_idx')],
    [specs.serviceRefreshTokens.collection]: [unique({ tokenHash: 1 }, 'hash_unique'), plain({ familyId: 1 }, 'family_idx')],
    [specs.integrationOutbox.collection]: [
        unique({ seq: 1 }, 'seq_unique'),
        plain({ status: 1, nextAttemptAt: 1 }, 'due_idx'),
        plain({ userId: 1, app: 1 }, 'user_app_idx')
    ]
};
const ensureIndexes = async () => {
    const db = database();
    for (const [name, indexes] of Object.entries(INDEXES)) {
        for (const [keys, options] of indexes)
            await db.collection(name).createIndex(keys, options ?? {});
    }
};

module.exports = { INDEXES, ensureIndexes };
