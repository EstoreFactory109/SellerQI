/**
 * The credentials BidBison's and Refunzo's backends use to get service tokens from eStore Factory
 * (POST /app/platform/oauth/token). Only the secret's sha256 is stored; `npm run platform:create-client` prints it once.
 */
const mongoose = require('mongoose');

const serviceClientSchema = new mongoose.Schema(
    {
        clientId: { type: String, required: true, unique: true },
        app: { type: String, enum: ['bidbison', 'refunzo'], required: true, index: true },
        secretHash: { type: String, required: true },
        scopes: { type: String, default: '' }, // space-separated
        status: { type: String, enum: ['active', 'disabled'], default: 'active' },
    },
    { timestamps: true }
);

module.exports = mongoose.model('ServiceClient', serviceClientSchema);
