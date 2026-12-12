const { database } = require('./client.js');
const { specs } = require('./schema.js');
const unique = (keys, name) => [keys, { name, unique: true }];
const plain = (keys, name) => [keys, { name }];
// The same unique rules and lookups the MySQL tables had. `pnpm db:indexes` (and the server and worker on start) create what is missing;
// creating an index that already exists is harmless. The `_id` of each collection is its primary key and needs no index.
const INDEXES = {
    [specs.securityEvents.collection]: [plain({ userId: 1, createdAt: 1 }, 'user_idx'), plain({ type: 1, createdAt: 1 }, 'type_idx')],
    [specs.appAccounts.collection]: [unique({ userId: 1, app: 1 }, 'user_app_unique'), plain({ app: 1, status: 1, requestedAt: 1 }, 'queue_idx')],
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
