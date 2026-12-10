/**
 * exportStore.js
 *
 * Where a finished export file lives for its one hour: MongoDB GridFS, bucket "exports". No new
 * service; the database is already shared by the API and the workers, so a file built by a worker is
 * downloadable through the API whichever machine it runs on.
 *
 * Files are removed with bucket.delete(id) (never a TTL index on fs.files, which would leave the
 * fs.chunks behind).
 */

const mongoose = require('mongoose');

const BUCKET_NAME = 'exports';

let cached = null;
const getBucket = () => {
    const db = mongoose.connection && mongoose.connection.db;
    if (!db) throw new Error('Database is not connected');
    if (!cached || cached.db !== db) {
        cached = { db, bucket: new mongoose.mongo.GridFSBucket(db, { bucketName: BUCKET_NAME }) };
    }
    return cached.bucket;
};

/** A writable stream into GridFS. Its `.id` is the file id. */
const openUpload = (fileName, { userId, exportId, encoding = 'identity', contentType = 'application/octet-stream' } = {}) =>
    getBucket().openUploadStream(fileName, {
        metadata: { userId: String(userId), exportId: String(exportId), encoding, contentType },
    });

/** A readable stream of the stored bytes (still gzipped when metadata.encoding is "gzip"). */
const openDownload = (fileId) => getBucket().openDownloadStream(fileId);

/** The GridFS file document, or null. */
const findFile = async (fileId) => {
    const files = await getBucket().find({ _id: fileId }).limit(1).toArray();
    return files[0] || null;
};

/** Deletes a file and its chunks. A file that is already gone is not an error. */
const deleteFile = async (fileId) => {
    if (!fileId) return false;
    try {
        await getBucket().delete(fileId);
        return true;
    } catch (error) {
        if (/FileNotFound|File not found/i.test(error && (error.code || error.message || ''))) return false;
        throw error;
    }
};

/** GridFS files older than `before` (a Date). Used by the sweeper to find files nothing points at. */
const listFilesUploadedBefore = async (before, limit = 500) =>
    getBucket().find({ uploadDate: { $lt: before } }).limit(limit).toArray();

/** Deletes every export file a seller has (account deletion). Returns how many were removed. */
const deleteFilesForUser = async (userId) => {
    const files = await getBucket().find({ 'metadata.userId': String(userId) }).toArray();
    let removed = 0;
    for (const file of files) {
        if (await deleteFile(file._id)) removed += 1;
    }
    return removed;
};

/**
 * Chunks whose file document never got written (a worker died mid-upload) are invisible to
 * bucket.find, so they are found on the chunks collection. Only chunks of uploads started before
 * `before` are looked at, so a build in progress is never touched. Returns how many uploads were cleaned.
 */
const deleteOrphanChunks = async (before) => {
    const db = mongoose.connection.db;
    const chunks = db.collection(`${BUCKET_NAME}.chunks`);
    const files = db.collection(`${BUCKET_NAME}.files`);
    const cutoff = mongoose.mongo.ObjectId.createFromTime(Math.floor(before.getTime() / 1000));
    const ids = await chunks.distinct('files_id', { files_id: { $lt: cutoff } });
    let cleaned = 0;
    for (const id of ids) {
        // eslint-disable-next-line no-await-in-loop
        const hasFile = await files.findOne({ _id: id }, { projection: { _id: 1 } });
        if (!hasFile) {
            // eslint-disable-next-line no-await-in-loop
            await chunks.deleteMany({ files_id: id });
            cleaned += 1;
        }
    }
    return cleaned;
};

module.exports = { BUCKET_NAME, openUpload, openDownload, findFile, deleteFile, listFilesUploadedBefore, deleteFilesForUser, deleteOrphanChunks };
