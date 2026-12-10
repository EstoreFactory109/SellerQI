/** The GridFS wrapper: orphan-chunk cleanup and per-user deletion. */
jest.mock('mongoose', () => {
    const actual = jest.requireActual('mongoose');
    return actual;
});
const mongoose = require('mongoose');
const store = require('../../../Services/Exports/exportStore.js');

const fakeDb = ({ chunkIds = [], fileIds = [] } = {}) => {
    const chunks = { distinct: jest.fn(async () => chunkIds), deleteMany: jest.fn(async () => ({})) };
    const files = { findOne: jest.fn(async (q) => (fileIds.includes(String(q._id)) ? { _id: q._id } : null)) };
    return { chunks, files, collection: (name) => (name.endsWith('.chunks') ? chunks : files) };
};

describe('deleteOrphanChunks', () => {
    afterEach(() => { mongoose.connection.db = undefined; });

    test('deletes the chunks of uploads that have no file document, and only those', async () => {
        const db = fakeDb({ chunkIds: ['a', 'b', 'c'], fileIds: ['b'] });
        Object.defineProperty(mongoose.connection, 'db', { value: db, configurable: true, writable: true });
        const before = new Date('2026-12-10T10:00:00Z');
        const cleaned = await store.deleteOrphanChunks(before);
        expect(cleaned).toBe(2);
        expect(db.chunks.deleteMany).toHaveBeenCalledWith({ files_id: 'a' });
        expect(db.chunks.deleteMany).toHaveBeenCalledWith({ files_id: 'c' });
        expect(db.chunks.deleteMany).not.toHaveBeenCalledWith({ files_id: 'b' });
        const filter = db.chunks.distinct.mock.calls[0][1];
        expect(filter.files_id.$lt.getTimestamp().toISOString()).toBe('2026-12-10T10:00:00.000Z');
    });
});
