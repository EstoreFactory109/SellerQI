const { collection, specs, toDoc, toRow } = require('../db/schema.js');
const tokens = () => collection(specs.refreshTokens);
class RefreshTokenRepository {
    async create(data) {
        await tokens().insertOne(toDoc(specs.refreshTokens, data));
    }
    async findActiveByHash(tokenHash) {
        return toRow(specs.refreshTokens, await tokens().findOne({ tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } }));
    }
    // Includes revoked and expired rows, so a replayed (already rotated) token can be recognised.
    async findByHash(tokenHash) {
        return toRow(specs.refreshTokens, await tokens().findOne({ tokenHash }));
    }
    // True when a token was issued for this user at/after `since` and is still active, i.e. the revoked token was rotated
    // (a successor exists) rather than killed by a logout, password change or theft response.
    async hasActiveSuccessor(userId, since) {
        const row = await tokens().findOne({ userId, revokedAt: null, expiresAt: { $gt: new Date() }, createdAt: { $gte: since } }, { projection: { _id: 1 } });
        return Boolean(row);
    }
    // Revokes only if still active, and says whether this call did it, so two parallel refreshes cannot both rotate.
    async revokeIfActive(tokenHash) {
        const result = await tokens().updateOne({ tokenHash, revokedAt: null }, { $set: { revokedAt: new Date() } });
        return result.matchedCount > 0;
    }
    async revokeByHash(tokenHash) {
        await tokens().updateOne({ tokenHash }, { $set: { revokedAt: new Date() } });
    }
    async revokeAllForUser(userId) {
        await tokens().updateMany({ userId }, { $set: { revokedAt: new Date() } });
    }
}

module.exports = { RefreshTokenRepository };
