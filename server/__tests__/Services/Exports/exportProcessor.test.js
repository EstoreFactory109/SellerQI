/** The worker's build: status transitions, the failure path, and the size cap. */
const { PassThrough, Writable } = require('stream');

jest.mock('../../../models/system/ExportJobModel.js', () => {
    const model = { findOneAndUpdate: jest.fn(), updateOne: jest.fn() };
    model.EXPORT_TTL_MS = 60 * 60 * 1000;
    return model;
});

const ExportJob = require('../../../models/system/ExportJobModel.js');
const { processExport, buildFileName, createByteCap, ExportTooLargeError, FRIENDLY_ERROR, TOO_LARGE_ERROR } = require('../../../Services/Exports/exportProcessor.js');

const job = (over = {}) => ({ _id: 'e1', userId: 'u1', country: 'us', region: 'NA', kind: 'your-products', format: 'csv', params: {}, ...over });

/** A fake GridFS upload: a Writable with an id, collecting what it is given. */
const fakeStore = (opts = {}) => {
    const chunks = [];
    const upload = new Writable({ write(c, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
    upload.id = 'file1';
    upload.abort = jest.fn(async () => {});
    return {
        chunks,
        upload,
        store: {
            openUpload: jest.fn(() => upload),
            findFile: jest.fn(async () => ({ length: Buffer.concat(chunks).length })),
            deleteFile: jest.fn(async () => true),
            ...opts,
        },
    };
};

const fixedNow = new Date('2026-12-10T10:00:00Z');

beforeEach(() => {
    ExportJob.findOneAndUpdate.mockReset();
    ExportJob.updateOne.mockReset().mockResolvedValue({});
});

describe('buildFileName', () => {
    test('names the file for the report, marketplace and date', () => {
        expect(buildFileName(job(), fixedNow)).toBe('Your_Products_Report_US_2026-12-10.csv');
        expect(buildFileName(job({ kind: 'tasks', format: 'xlsx' }), fixedNow)).toBe('tasks_US_2026-12-10.xlsx');
    });
});

describe('createByteCap', () => {
    test('passes bytes until the limit, then errors', async () => {
        const cap = createByteCap(10);
        const sink = new PassThrough();
        cap.pipe(sink);
        const err = new Promise((resolve) => cap.once('error', resolve));
        cap.write(Buffer.alloc(6));
        cap.write(Buffer.alloc(6));
        expect(await err).toBeInstanceOf(ExportTooLargeError);
    });
});

describe('processExport', () => {
    test('does nothing for an export that is not queued or running', async () => {
        ExportJob.findOneAndUpdate.mockResolvedValue(null);
        const { store } = fakeStore();
        const result = await processExport({ exportId: 'e1' }, { store, builders: {} });
        expect(result).toEqual({ skipped: true });
        expect(store.openUpload).not.toHaveBeenCalled();
    });

    test('builds a CSV, gzips it into the store and marks the export ready for one hour', async () => {
        ExportJob.findOneAndUpdate.mockResolvedValue(job());
        const { store, chunks } = fakeStore();
        const builder = jest.fn(async ({ sink }) => { await sink.row(['A', 'B']); await sink.row(['1', '2']); return { rows: 2 }; });
        const result = await processExport({ exportId: 'e1' }, { store, builders: { 'your-products': builder }, now: () => fixedNow });

        expect(result).toEqual({ ready: true, rows: 2 });
        expect(store.openUpload).toHaveBeenCalledWith('Your_Products_Report_US_2026-12-10.csv', expect.objectContaining({ userId: 'u1', encoding: 'gzip' }));
        const text = require('zlib').gunzipSync(Buffer.concat(chunks)).toString('utf8');
        expect(text.slice(1)).toBe('A,B\r\n1,2\r\n');

        const ready = ExportJob.updateOne.mock.calls.map((c) => c[1].$set).find((s) => s.status === 'ready');
        expect(ready).toMatchObject({ status: 'ready', active: false, fileId: 'file1', rowCount: 2, fileName: 'Your_Products_Report_US_2026-12-10.csv' });
        expect(ready.expiresAt.getTime() - fixedNow.getTime()).toBe(60 * 60 * 1000);
        expect(ready.sizeBytes).toBeGreaterThan(0);
    });

    test('the Tasks kind streams into the same pipeline and ends it', async () => {
        ExportJob.findOneAndUpdate.mockResolvedValue(job({ kind: 'tasks' }));
        const { store, chunks } = fakeStore();
        const builder = jest.fn(async ({ out }) => { out.write('H\r\nx\r\n'); return { rows: 1 }; });
        const result = await processExport({ exportId: 'e1' }, { store, builders: { tasks: builder }, now: () => fixedNow });
        expect(result.ready).toBe(true);
        expect(require('zlib').gunzipSync(Buffer.concat(chunks)).toString('utf8')).toBe('H\r\nx\r\n');
    });

    test('a failing build is recorded for the seller, the half file is removed, and nothing is thrown', async () => {
        ExportJob.findOneAndUpdate.mockResolvedValue(job());
        const { store, upload } = fakeStore();
        const builder = jest.fn(async () => { throw new Error('secret db detail'); });
        const result = await processExport({ exportId: 'e1' }, { store, builders: { 'your-products': builder }, now: () => fixedNow });

        expect(result).toEqual({ failed: true });
        expect(upload.abort).toHaveBeenCalled();
        expect(store.deleteFile).toHaveBeenCalledWith('file1');
        const failed = ExportJob.updateOne.mock.calls.map((c) => c[1].$set).find((s) => s.status === 'failed');
        expect(failed).toMatchObject({ status: 'failed', active: false, error: FRIENDLY_ERROR, fileId: null });
        expect(failed.error).not.toMatch(/secret/);
    });

    test('an unknown kind fails cleanly', async () => {
        ExportJob.findOneAndUpdate.mockResolvedValue(job({ kind: 'nope' }));
        const { store } = fakeStore();
        const result = await processExport({ exportId: 'e1' }, { store, builders: {}, now: () => fixedNow });
        expect(result).toEqual({ failed: true });
    });

    test('a file over the size cap fails with the "too large" message and is removed', async () => {
        process.env.EXPORT_MAX_BYTES = '50';
        try {
            ExportJob.findOneAndUpdate.mockResolvedValue(job());
            const { store } = fakeStore();
            // random hex does not gzip down, so the stored bytes pass the 50-byte cap
            const noisy = jest.fn(async ({ sink }) => {
                for (let i = 0; i < 200; i += 1) await sink.row([require('crypto').randomBytes(40).toString('hex')]);
                return { rows: 200 };
            });
            const result = await processExport({ exportId: 'e1' }, { store, builders: { 'your-products': noisy }, now: () => fixedNow });
            expect(result).toEqual({ failed: true });
            const failed = ExportJob.updateOne.mock.calls.map((c) => c[1].$set).find((s) => s.status === 'failed');
            expect(failed.error).toBe(TOO_LARGE_ERROR);
            expect(store.deleteFile).toHaveBeenCalledWith('file1');
        } finally {
            delete process.env.EXPORT_MAX_BYTES;
        }
    });
});
