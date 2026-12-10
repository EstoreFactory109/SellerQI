/** Exports are on by default and the worker is created inside the integration worker. */
jest.mock('bullmq', () => ({ Worker: jest.fn() }));
jest.mock('../../../Services/Exports/exportProcessor.js', () => ({ processExport: jest.fn() }));

const { Worker } = require('bullmq');
const { processExport } = require('../../../Services/Exports/exportProcessor.js');
const { exportsEnabled } = require('../../../Services/Exports/exportsFlag.js');
const { createExportWorker } = require('../../../Services/Exports/exportWorker.js');
const { EXPORT_QUEUE_NAME } = require('../../../Services/Exports/exportQueue.js');

describe('exportsEnabled', () => {
    afterEach(() => { delete process.env.EXPORTS_ENABLED; });
    test('is on by default', () => {
        delete process.env.EXPORTS_ENABLED;
        expect(exportsEnabled()).toBe(true);
        process.env.EXPORTS_ENABLED = '';
        expect(exportsEnabled()).toBe(true);
    });
    test('stays on for true / 1 / anything but false', () => {
        for (const v of ['true', 'TRUE', '1', 'yes']) { process.env.EXPORTS_ENABLED = v; expect(exportsEnabled()).toBe(true); }
    });
    test('only "false" switches it off', () => {
        process.env.EXPORTS_ENABLED = 'false';
        expect(exportsEnabled()).toBe(false);
        process.env.EXPORTS_ENABLED = 'FALSE';
        expect(exportsEnabled()).toBe(false);
    });
});

describe('createExportWorker', () => {
    const handlers = {};
    beforeEach(() => {
        Worker.mockReset().mockImplementation(function Fake() { this.on = (e, fn) => { handlers[e] = fn; }; this.close = jest.fn(); });
    });

    test('listens to the export queue, one build at a time, with room to renew its lock', () => {
        createExportWorker();
        const [name, , opts] = Worker.mock.calls[0];
        expect(name).toBe(EXPORT_QUEUE_NAME);
        expect(opts).toMatchObject({ prefix: 'bullmq', concurrency: 1, lockDuration: 300000, stalledInterval: 30000, maxStalledCount: 3 });
    });

    test('concurrency can be raised with EXPORT_WORKER_CONCURRENCY', () => {
        process.env.EXPORT_WORKER_CONCURRENCY = '2';
        try { createExportWorker(); } finally { delete process.env.EXPORT_WORKER_CONCURRENCY; }
        expect(Worker.mock.calls[0][2].concurrency).toBe(2);
    });

    test('each job builds the export it names', async () => {
        processExport.mockResolvedValue({ ready: true });
        createExportWorker();
        const processor = Worker.mock.calls[0][1];
        await expect(processor({ id: 'export-1', data: { exportId: 'e1' } })).resolves.toEqual({ ready: true });
        expect(processExport).toHaveBeenCalledWith({ exportId: 'e1' });
    });

    test('does not touch the database or process signals (the integration worker owns those)', () => {
        const before = process.listenerCount('SIGTERM');
        createExportWorker();
        expect(process.listenerCount('SIGTERM')).toBe(before);
    });
});
