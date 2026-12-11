const { generateKeyPairSync } = require('crypto');
const { sha256 } = require('../../esf/services/serviceTokenService.js');
const makeKeyPem = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
// In-memory service client store with the same contract as ServiceClientRepository.
const fakeClientStore = () => {
    const clients = new Map();
    const tokens = new Map();
    const store = {
        clients,
        tokens,
        addClient(app, clientId, secret, scopes, status = 'active') {
            clients.set(clientId, { id: clientId, app, clientId, secretHash: sha256(secret), scopes, status, createdAt: new Date(), rotatedAt: null });
        },
        async findClient(clientId) { return clients.get(clientId); },
        async createClient() { throw new Error('not used'); },
        async createRefreshToken(input) {
            tokens.set(input.id, { ...input, revokedAt: null, replacedBy: null, createdAt: new Date() });
        },
        async findRefreshToken(hash) { return [...tokens.values()].find((t) => t.tokenHash === hash); },
        async rotateRefreshToken(oldId, newId) {
            const row = tokens.get(oldId);
            if (!row || row.revokedAt)
                return false;
            row.revokedAt = new Date();
            row.replacedBy = newId;
            return true;
        },
        async revokeFamily(familyId) {
            for (const row of tokens.values())
                if (row.familyId === familyId && !row.revokedAt)
                    row.revokedAt = new Date();
        }
    };
    return store;
};

module.exports = { makeKeyPem, fakeClientStore };
