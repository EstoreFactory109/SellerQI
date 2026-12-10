const { sweep } = require('../../../Services/Exports/exportSweeper.js');

const now = new Date('2026-12-10T12:00:00Z');

const deps = (over = {}) => {
    const ExportJob = {
        find: jest.fn(() => ({ limit: () => ({ lean: async () => [] }) })),
        updateOne: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
    };
    const store = {
        deleteFile: jest.fn(async () => true),
        listFilesUploadedBefore: jest.fn(async () => []),
        deleteOrphanChunks: jest.fn(async () => 0),
    };
    return { ExportJob: { ...ExportJob, ...(over.ExportJob || {}) }, store: { ...store, ...(over.store || {}) } };
};

describe('sweep', () => {
    test('deletes the file of a ready export past its hour and marks it expired', async () => {
        const d = deps({ ExportJob: { find: jest.fn(() => ({ limit: () => ({ lean: async () => [{ _id: 'e1', fileId: 'f1' }] }) })) } });
        const counts = await sweep({ now, deps: d });
        expect(d.ExportJob.find).toHaveBeenCalledWith({ status: 'ready', expiresAt: { $lte: now } });
        expect(d.store.deleteFile).toHaveBeenCalledWith('f1');
        expect(d.ExportJob.updateOne).toHaveBeenCalledWith({ _id: 'e1' }, { $set: { status: 'expired', fileId: null } });
        expect(counts.expired).toBe(1);
    });

    test('one failure does not stop the rest', async () => {
        const d = deps({
            ExportJob: { find: jest.fn(() => ({ limit: () => ({ lean: async () => [{ _id: 'e1', fileId: 'f1' }, { _id: 'e2', fileId: 'f2' }] }) })) },
            store: { deleteFile: jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(true) },
        });
        const counts = await sweep({ now, deps: d });
        expect(counts.expired).toBe(1);
        expect(d.ExportJob.updateOne).toHaveBeenCalledTimes(1);
    });

    test('fails exports stuck queued or running for 30 minutes, freeing the slot', async () => {
        const d = deps({ ExportJob: { updateMany: jest.fn(async () => ({ modifiedCount: 2 })) } });
        const counts = await sweep({ now, deps: d });
        const [filter, update] = d.ExportJob.updateMany.mock.calls[0];
        const cutoff = new Date(now.getTime() - 30 * 60 * 1000);
        expect(filter.active).toBe(true);
        expect(filter.$or).toEqual([
            { status: 'running', startedAt: { $lt: cutoff } },
            { status: 'queued', createdAt: { $lt: cutoff } },
        ]);
        expect(update.$set).toMatchObject({ status: 'failed', active: false });
        expect(counts.stuck).toBe(2);
    });

    test('files older than 2 hours are stray and removed, plus orphaned chunks', async () => {
        const d = deps({ store: { listFilesUploadedBefore: jest.fn(async () => [{ _id: 'a' }, { _id: 'b' }]), deleteOrphanChunks: jest.fn(async () => 3) } });
        const counts = await sweep({ now, deps: d });
        const cutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000);
        expect(d.store.listFilesUploadedBefore).toHaveBeenCalledWith(cutoff);
        expect(d.store.deleteOrphanChunks).toHaveBeenCalledWith(cutoff);
        expect(counts).toMatchObject({ strayFiles: 2, orphanUploads: 3 });
    });

    test('nothing to do is a quiet no-op', async () => {
        expect(await sweep({ now, deps: deps() })).toEqual({ expired: 0, stuck: 0, strayFiles: 0, orphanUploads: 0 });
    });
});
