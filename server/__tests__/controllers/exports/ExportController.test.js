jest.mock('../../../Services/Exports/exportService.js', () => ({
    startExport: jest.fn(), listExports: jest.fn(), getExport: jest.fn(), openExportFile: jest.fn(),
}));

const { PassThrough } = require('stream');
const zlib = require('zlib');
const service = require('../../../Services/Exports/exportService.js');
const { ApiError } = require('../../../utils/ApiError.js');
const controller = require('../../../controllers/exports/ExportController.js');

const makeRes = () => {
    const res = new PassThrough();
    res.headers = {};
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.statusCode = 200;
    res.status = jest.fn((c) => { res.statusCode = c; return res; });
    res.json = jest.fn((b) => { res.body = b; return res; });
    return res;
};
const run = (handler, req, res) => new Promise((resolve) => { handler(req, res, resolve); setImmediate(resolve); });

const req = (over = {}) => ({ userId: 'u1', country: 'US', region: 'NA', adminId: null, params: {}, body: {}, ...over });

describe('startExport', () => {
    test('202 for a new export, with what the service needs', async () => {
        service.startExport.mockResolvedValue({ export: { id: 'e1' }, alreadyRunning: false });
        const res = makeRes();
        await run(controller.startExport, req({ params: { kind: 'tasks' }, body: { format: 'csv', params: { filters: {} } } }), res);
        expect(service.startExport).toHaveBeenCalledWith({ userId: 'u1', country: 'US', region: 'NA', kind: 'tasks', format: 'csv', params: { filters: {} }, adminId: null });
        expect(res.status).toHaveBeenCalledWith(202);
        expect(res.body.data).toEqual({ export: { id: 'e1' }, alreadyRunning: false });
    });
    test('200 when one is already running', async () => {
        service.startExport.mockResolvedValue({ export: { id: 'e1' }, alreadyRunning: true });
        const res = makeRes();
        await run(controller.startExport, req({ params: { kind: 'tasks' } }), res);
        expect(res.status).toHaveBeenCalledWith(200);
    });
    test('a service ApiError keeps its status and message; anything else is a plain 500', async () => {
        service.startExport.mockRejectedValueOnce(new ApiError(429, 'slow down'));
        let res = makeRes();
        await run(controller.startExport, req({ params: { kind: 'tasks' } }), res);
        expect(res.status).toHaveBeenCalledWith(429);
        expect(res.body.message).toBe('slow down');

        service.startExport.mockRejectedValueOnce(new Error('mongo secret'));
        res = makeRes();
        await run(controller.startExport, req({ params: { kind: 'tasks' } }), res);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.body.message).not.toMatch(/secret/);
    });
});

describe('listExports / getExport', () => {
    test('list is scoped to the caller', async () => {
        service.listExports.mockResolvedValue({ enabled: true, exports: [] });
        const res = makeRes();
        await run(controller.listExports, req(), res);
        expect(service.listExports).toHaveBeenCalledWith({ userId: 'u1' });
        expect(res.status).toHaveBeenCalledWith(200);
    });
    test('get passes the caller and id, 404 flows through', async () => {
        service.getExport.mockRejectedValue(new ApiError(404, 'Export not found.'));
        const res = makeRes();
        await run(controller.getExport, req({ params: { id: 'x' } }), res);
        expect(service.getExport).toHaveBeenCalledWith({ userId: 'u1', id: 'x' });
        expect(res.status).toHaveBeenCalledWith(404);
    });
});

describe('downloadExport', () => {
    test('a gzipped CSV is unpacked on the way out with safe headers and no Content-Length', async () => {
        const stored = new PassThrough();
        service.openExportFile.mockResolvedValue({ stream: stored, fileName: 'My Report/../x.csv', contentType: 'text/csv; charset=utf-8', gzipped: true, sizeBytes: 10 });
        const res = makeRes();
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        const done = new Promise((r) => res.on('end', r));
        await run(controller.downloadExport, req({ params: { id: 'e1' } }), res);
        stored.end(zlib.gzipSync(Buffer.from('a,b\r\n')));
        await done;
        expect(Buffer.concat(chunks).toString()).toBe('a,b\r\n');
        expect(res.headers['Content-Type']).toBe('text/csv; charset=utf-8');
        expect(res.headers['Content-Disposition']).toBe('attachment; filename="My_Report_.._x.csv"');
        expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
        expect(res.headers['Cache-Control']).toBe('private, no-store');
        expect(res.headers['Content-Length']).toBeUndefined();
    });
    test('a file that is not gzipped gets its length', async () => {
        const stored = new PassThrough();
        service.openExportFile.mockResolvedValue({ stream: stored, fileName: 'a.xlsx', contentType: 'application/x', gzipped: false, sizeBytes: 5 });
        const res = makeRes();
        res.resume();
        const done = new Promise((r) => res.on('end', r));
        await run(controller.downloadExport, req({ params: { id: 'e1' } }), res);
        stored.end('12345');
        await done;
        expect(res.headers['Content-Length']).toBe(5);
    });
    test('410 and 404 come back as JSON, not a file', async () => {
        service.openExportFile.mockRejectedValue(new ApiError(410, 'expired'));
        const res = makeRes();
        await run(controller.downloadExport, req({ params: { id: 'e1' } }), res);
        expect(res.status).toHaveBeenCalledWith(410);
        expect(res.headers['Content-Disposition']).toBeUndefined();
    });
});

describe('safeFileName', () => {
    test('removes anything that could break a header', () => {
        expect(controller.safeFileName('a"b\r\nc.csv')).toBe('a_b__c.csv');
        expect(controller.safeFileName('')).toBe('export');
    });
});
