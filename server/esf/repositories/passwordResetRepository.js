const { collection, specs, toRow } = require('../db/schema.js');
const resets = () => collection(specs.passwordResets);
class PasswordResetRepository {
    async find(userId) {
        return toRow(specs.passwordResets, await resets().findOne({ _id: userId }));
    }
    // A new code replaces any earlier one and resets the attempt counter.
    async upsert(userId, codeHash, expiresAt) {
        await resets().updateOne({ _id: userId }, { $set: { codeHash, expiresAt, attempts: 0, sentAt: new Date() } }, { upsert: true });
    }
    // Counts one guess atomically; false once the cap is reached (parallel guesses cannot exceed it).
    async reserveAttempt(userId, max) {
        const result = await resets().updateOne({ _id: userId, attempts: { $lt: max } }, { $inc: { attempts: 1 } });
        return result.matchedCount > 0;
    }
    async remove(userId) {
        await resets().deleteOne({ _id: userId });
    }
}

module.exports = { PasswordResetRepository };
