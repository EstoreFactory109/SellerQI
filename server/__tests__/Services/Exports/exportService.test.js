/** Starting, listing and opening exports: ownership, limits, flag. */
jest.mock('../../../models/system/ExportJobModel.js', () => {
    const model = { findOne: jest.fn(), find: jest.fn(), create: jest.fn(), countDocuments: jest.fn(), updateOne: jest.fn() };
    model.EXPORT_TTL_MS = 60 * 60 * 1000;
    model.KINDS = ['your-products', 'tasks'];
    model.FORMATS = ['csv', 'xlsx'];
    return model;
});
jest.mock('../../../Services/Exports/exportQueue.js', () => ({ enqueueExport: jest.fn() }));
jest.mock('../../../Services/Exports/exportStore.js', () => ({ findFile: jest.fn(), openDownload: jest.fn() }));

const ExportJob = require('../../../models/system/ExportJobModel.js');
const { enqueueExport } = require('../../../Services/Exports/exportQueue.js');
const store = require('../../../Services/Exports/exportStore.js');
const service = require('../../../Services/Exports/exportService.js');

const OID = '64b7f0f0f0f0f0f0f0f0f0f0';
const base = { userId: 'u1', country: 'us', region: 'na', kind: 'tasks', format: 'csv', params: { filters: { status: 'pending' } } };
const doc = (over = {}) => ({ _id: OID, userId: 'u1', kind: 'tasks', format: 'csv', country: 'US', region: 'NA', status: 'queued', progress: {}, createdAt: new Date(), ...over });

beforeEach(() => {
    delete process.env.EXPORTS_ENABLED; // exports are ON by default
    Object.values(ExportJob).forEach((f) => f && f.mockReset && f.mockReset());
    ExportJob.updateOne.mockResolvedValue({});
    ExportJob.countDocuments.mockResolvedValue(0);
    ExportJob.findOne.mockResolvedValue(null);
});
afterEach(() => { delete process.env.EXPORTS_ENABLED; });

describe('startExport', () => {
    test('is refused while the feature is switched off (EXPORTS_ENABLED=false)', async () => {
        process.env.EXPORTS_ENABLED = 'false';
        await expect(service.startExport(base)).rejects.toMatchObject({ statusCode: 503 });
        expect(ExportJob.create).not.toHaveBeenCalled();
    });

    test.each([
        ['unknown kind', { kind: 'nope' }],
        ['unknown format', { format: 'pdf' }],
        ['no marketplace', { country: '' }],
    ])('rejects %s', async (_l, over) => {
        await expect(service.startExport({ ...base, ...over })).rejects.toMatchObject({ statusCode: 400 });
    });

    test('creates the export, validates params and queues it (202 path)', async () => {
        ExportJob.create.mockResolvedValue(doc());
        const { export: out, alreadyRunning } = await service.startExport({ ...base, params: { filters: { status: 'pending', evil: 'x' } } });
        expect(alreadyRunning).toBe(false);
        expect(ExportJob.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', country: 'US', region: 'NA', params: { filters: { status: 'pending' } } }));
        expect(enqueueExport).toHaveBeenCalledWith(OID);
        expect(out).toMatchObject({ id: OID, status: 'queued' });
        expect(out.fileId).toBeUndefined();
    });

    test('returns the seller\'s running export of that kind instead of starting another', async () => {
        ExportJob.findOne.mockResolvedValue(doc({ status: 'running' }));
        const { alreadyRunning, export: out } = await service.startExport(base);
        expect(alreadyRunning).toBe(true);
        expect(out.status).toBe('running');
        expect(ExportJob.create).not.toHaveBeenCalled();
    });

    test('two clicks at once: the unique index loser gets the winner back', async () => {
        ExportJob.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(doc());
        ExportJob.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
        const { alreadyRunning } = await service.startExport(base);
        expect(alreadyRunning).toBe(true);
        expect(enqueueExport).not.toHaveBeenCalled();
    });

    test('at most 3 an hour', async () => {
        ExportJob.countDocuments.mockResolvedValue(3);
        await expect(service.startExport(base)).rejects.toMatchObject({ statusCode: 429 });
    });

    test('a queue failure marks the export failed and tells the seller', async () => {
        ExportJob.create.mockResolvedValue(doc());
        enqueueExport.mockRejectedValue(new Error('redis down'));
        await expect(service.startExport(base)).rejects.toMatchObject({ statusCode: 503 });
        expect(ExportJob.updateOne).toHaveBeenCalledWith({ _id: OID }, { $set: expect.objectContaining({ status: 'failed', active: false }) });
    });

    test('a bad Your Products header is a 400', async () => {
        await expect(service.startExport({ ...base, kind: 'your-products', params: { preamble: 'x' } })).rejects.toMatchObject({ statusCode: 400 });
    });
});

describe('listExports', () => {
    test('is empty and disabled when the feature is switched off', async () => {
        process.env.EXPORTS_ENABLED = 'false';
        expect(await service.listExports({ userId: 'u1' })).toEqual({ enabled: false, exports: [] });
    });
    test('lists only the caller\'s exports', async () => {
        const chain = { sort: () => chain, limit: () => chain, lean: async () => [doc()] };
        ExportJob.find.mockReturnValue(chain);
        const out = await service.listExports({ userId: 'u1' });
        expect(ExportJob.find.mock.calls[0][0].userId).toBe('u1');
        expect(out.enabled).toBe(true);
        expect(out.exports).toHaveLength(1);
    });
});

describe('toPublic', () => {
    test('a ready export past its time reads as expired', () => {
        const out = service.toPublic(doc({ status: 'ready', expiresAt: new Date(Date.now() - 1000), fileId: 'f' }));
        expect(out.status).toBe('expired');
    });
});

const lean = (value) => ({ lean: async () => value });

describe('getExport / openExportFile', () => {
    test('another seller\'s export is not found', async () => {
        ExportJob.findOne.mockReturnValue(lean(null));
        await expect(service.getExport({ userId: 'u2', id: OID })).rejects.toMatchObject({ statusCode: 404 });
        expect(ExportJob.findOne).toHaveBeenCalledWith({ _id: OID, userId: 'u2' });
    });
    test('a malformed id is not found (no query is made)', async () => {
        await expect(service.getExport({ userId: 'u1', id: 'not-an-id' })).rejects.toMatchObject({ statusCode: 404 });
        expect(ExportJob.findOne).not.toHaveBeenCalled();
    });
    test('download: still running is 409', async () => {
        ExportJob.findOne.mockReturnValue(lean(doc({ status: 'running' })));
        await expect(service.openExportFile({ userId: 'u1', id: OID })).rejects.toMatchObject({ statusCode: 409 });
    });
    test('download: past expiry is 410', async () => {
        ExportJob.findOne.mockReturnValue(lean(doc({ status: 'ready', fileId: 'f', expiresAt: new Date(Date.now() - 1) })));
        await expect(service.openExportFile({ userId: 'u1', id: OID })).rejects.toMatchObject({ statusCode: 410 });
    });
    test('download: the file is gone is 410', async () => {
        ExportJob.findOne.mockReturnValue(lean(doc({ status: 'ready', fileId: 'f', expiresAt: new Date(Date.now() + 60000) })));
        store.findFile.mockResolvedValue(null);
        await expect(service.openExportFile({ userId: 'u1', id: OID })).rejects.toMatchObject({ statusCode: 410 });
    });
    test('download: a ready file opens with its type and encoding', async () => {
        ExportJob.findOne.mockReturnValue(lean(doc({ status: 'ready', fileId: 'f', fileName: 'a.csv', expiresAt: new Date(Date.now() + 60000) })));
        store.findFile.mockResolvedValue({ length: 99, metadata: { contentType: 'text/csv; charset=utf-8', encoding: 'gzip' } });
        store.openDownload.mockReturnValue('STREAM');
        const out = await service.openExportFile({ userId: 'u1', id: OID });
        expect(out).toMatchObject({ stream: 'STREAM', fileName: 'a.csv', gzipped: true, sizeBytes: 99, contentType: 'text/csv; charset=utf-8' });
    });
});
