/**
 * Refresh tokens issued to a service client. Each use replaces the token (`replacedBy`); a token used twice
 * revokes its whole family, so a stolen one stops working as soon as either side uses it again.
 */
const mongoose = require('mongoose');

const serviceRefreshTokenSchema = new mongoose.Schema(
    {
        _id: { type: String },
        clientId: { type: String, required: true },
        tokenHash: { type: String, required: true, unique: true },
        familyId: { type: String, required: true, index: true },
        scopes: { type: String, default: '' },
        expiresAt: { type: Date, required: true },
        revokedAt: { type: Date, default: null },
        replacedBy: { type: String, default: null },
    },
    { timestamps: true }
);

module.exports = mongoose.model('ServiceRefreshToken', serviceRefreshTokenSchema);
