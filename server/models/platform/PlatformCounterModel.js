/** Counters MongoDB cannot keep itself: one document per sequence (the outbox `seq`). */
const mongoose = require('mongoose');

const platformCounterSchema = new mongoose.Schema({ _id: { type: String }, seq: { type: Number, default: 0 } }, { versionKey: false });

module.exports = mongoose.model('PlatformCounter', platformCounterSchema);
