/**
 * Messages waiting to be sent to BidBison or Refunzo (account.provision, billing.state). The background worker
 * (Services/Platform/PlatformWorker.js) sends them in `seq` order, retries failures, and parks the ones an app
 * refuses (`dead`) for someone to look at. The message body is built when it is sent, from the state then.
 */
const mongoose = require('mongoose');

const integrationOutboxSchema = new mongoose.Schema(
    {
        // Increases by one for every message (from PlatformCounter), so an app can ignore an older message that arrives late.
        seq: { type: Number, required: true },
        app: { type: String, enum: ['bidbison', 'refunzo'], required: true },
        type: { type: String, required: true, maxlength: 64 },
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        data: { type: mongoose.Schema.Types.Mixed, default: null },
        status: { type: String, enum: ['pending', 'queued', 'sent', 'failed', 'dead'], default: 'pending' },
        attempts: { type: Number, default: 0 },
        lastError: { type: String, default: null, maxlength: 255 },
        nextAttemptAt: { type: Date, default: Date.now },
        queuedAt: { type: Date, default: null },
        sentAt: { type: Date, default: null },
    },
    { timestamps: true }
);

integrationOutboxSchema.index({ seq: 1 }, { unique: true });
integrationOutboxSchema.index({ status: 1, nextAttemptAt: 1 });
integrationOutboxSchema.index({ userId: 1, app: 1, type: 1, status: 1 });

module.exports = mongoose.model('IntegrationOutbox', integrationOutboxSchema);
