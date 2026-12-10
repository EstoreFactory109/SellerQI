/**
 * ExportJobModel.js
 *
 * One document per large export a seller asked for (Your Products, Tasks). A BullMQ worker builds the
 * file in one pass and stores it in MongoDB GridFS (bucket "exports") for one hour, so the seller can
 * close the tab and still download it. This document is what the app lists ("my exports"), polls for
 * progress and checks ownership against; the file itself lives in GridFS (`fileId`).
 *
 * Ownership is by `userId` alone: a seller who switches marketplace keeps their file. `country` and
 * `region` say which marketplace the data is from (shown in the tray).
 */

const mongoose = require('mongoose');

/** How long a finished file stays downloadable. */
const EXPORT_TTL_MS = 60 * 60 * 1000;

const KINDS = ['your-products', 'tasks'];
const FORMATS = ['csv', 'xlsx'];
const STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'];

const ExportJobSchema = new mongoose.Schema({
    userId: { type: String, required: true, index: true },
    country: { type: String, required: true },
    region: { type: String, required: true },
    kind: { type: String, enum: KINDS, required: true },
    format: { type: String, enum: FORMATS, required: true },
    // What the file is built from (Tasks filters; Your Products sort, currency and the header rows
    // the page already shows). Validated by ExportService before it is stored.
    params: { type: mongoose.Schema.Types.Mixed, default: {} },

    status: { type: String, enum: STATUSES, default: 'queued', required: true },
    // true while queued or running: the partial unique index below allows one active export per
    // seller and kind (a second click returns the running one instead of starting another).
    active: { type: Boolean, default: true },
    progress: {
        stage: { type: String, default: '' },
        rowsDone: { type: Number, default: 0 },
        rowsTotal: { type: Number, default: 0 },
    },

    fileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    fileName: { type: String, default: '' },
    sizeBytes: { type: Number, default: 0 },
    rowCount: { type: Number, default: 0 },
    error: { type: String, default: '' },

    requestedByAdminId: { type: String, default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    // finishedAt + EXPORT_TTL_MS once ready; the sweeper deletes the file after this.
    expiresAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now },
});

ExportJobSchema.index({ userId: 1, createdAt: -1 });
ExportJobSchema.index({ userId: 1, kind: 1 }, { unique: true, partialFilterExpression: { active: true } });
// The small job document is dropped a day after it was made, long after its file is gone.
ExportJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

module.exports = mongoose.model('ExportJob', ExportJobSchema);
module.exports.EXPORT_TTL_MS = EXPORT_TTL_MS;
module.exports.KINDS = KINDS;
module.exports.FORMATS = FORMATS;
module.exports.STATUSES = STATUSES;
