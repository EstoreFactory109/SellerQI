// Test helpers for the platform's signing keys and service clients.
const { generateKeyPairSync, createHash } = require('crypto');

const makeKeyPem = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// In-memory service client store with the same contract as ServiceTokens.mongoStore.
const fakeClientStore = () => {
    const clients = new Map();
    const tokens = new Map();
    return {
        clients,
        tokens,
        addClient(app, clientId, secret, scopes, status = 'active') {
            clients.set(clientId, { app, clientId, secretHash: sha256(secret), scopes, status });
        },
        async findClient(clientId) { return clients.get(clientId); },
        async createClient() { throw new Error('not used'); },
        async createRefreshToken(input) { tokens.set(input.id, { ...input, revokedAt: null, replacedBy: null }); },
        async findRefreshToken(hash) { return [...tokens.values()].find((t) => t.tokenHash === hash); },
        async rotateRefreshToken(oldId, newId) {
            const row = tokens.get(oldId);
            if (!row || row.revokedAt) return false;
            row.revokedAt = new Date();
            row.replacedBy = newId;
            return true;
        },
        async revokeFamily(familyId) {
            for (const row of tokens.values()) if (row.familyId === familyId && !row.revokedAt) row.revokedAt = new Date();
        },
    };
};

module.exports = { makeKeyPem, fakeClientStore, sha256 };
