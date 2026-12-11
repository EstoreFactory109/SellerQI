const { randomUUID } = require('crypto');
const { collection, specs, toDoc, toRow } = require('../db/schema.js');
const clients = () => collection(specs.serviceClients);
const refreshTokens = () => collection(specs.serviceRefreshTokens);
class ServiceClientRepository {
    async findClient(clientId) {
        return toRow(specs.serviceClients, await clients().findOne({ clientId }));
    }
    async createClient(input) {
        await clients().insertOne(toDoc(specs.serviceClients, { id: randomUUID(), ...input, status: 'active' }));
    }
    async createRefreshToken(input) {
        await refreshTokens().insertOne(toDoc(specs.serviceRefreshTokens, input));
    }
    async findRefreshToken(tokenHash) {
        return toRow(specs.serviceRefreshTokens, await refreshTokens().findOne({ tokenHash }));
    }
    // Marks the old token used, only if it was still active. false = someone else used it first (reuse or a race).
    async rotateRefreshToken(oldId, newId) {
        const result = await refreshTokens().updateOne({ _id: oldId, revokedAt: null }, { $set: { revokedAt: new Date(), replacedBy: newId } });
        return result.matchedCount === 1;
    }
    async revokeFamily(familyId) {
        await refreshTokens().updateMany({ familyId, revokedAt: null }, { $set: { revokedAt: new Date() } });
    }
}

module.exports = { ServiceClientRepository };
