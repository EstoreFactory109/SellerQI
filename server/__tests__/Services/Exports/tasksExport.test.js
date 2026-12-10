const { buildTasksExport, normalizeTasksParams } = require('../../../Services/Exports/builders/tasksExport.js');

describe('normalizeTasksParams', () => {
    test('keeps only the known filters, as short strings', () => {
        const q = normalizeTasksParams({ filters: { status: 'pending', asin: 'B01', evil: 'x', q: 'y'.repeat(500), category: '' } });
        expect(q.status).toBe('pending');
        expect(q.asin).toBe('B01');
        expect(q.evil).toBeUndefined();
        expect(q.category).toBeUndefined();
        expect(q.q.length).toBeLessThanOrEqual(200);
    });
    test('objects as filter values are ignored', () => {
        expect(normalizeTasksParams({ filters: { status: { $ne: 'x' } } })).toEqual({});
    });
    test('no filters means everything', () => {
        expect(normalizeTasksParams({})).toEqual({});
        expect(normalizeTasksParams(undefined)).toEqual({});
    });
});

describe('buildTasksExport', () => {
    test('streams the service output through, with the validated filters, and counts rows', async () => {
        const written = [];
        const out = { write: (c) => { written.push(String(c)); return true; }, once: jest.fn() };
        const service = { writeCsv: jest.fn(async (userId, country, region, query, sink) => {
            sink.write('Header\r\n');
            sink.write('a\r\nb\r\nc\r\n');
        }) };
        const result = await buildTasksExport({ userId: 'u1', country: 'US', region: 'NA', params: { filters: { status: 'pending', junk: 1 } }, out, service });
        expect(service.writeCsv).toHaveBeenCalledWith('u1', 'US', 'NA', { status: 'pending' }, expect.any(Object));
        expect(written.join('')).toBe('Header\r\na\r\nb\r\nc\r\n');
        expect(result.rows).toBe(3);
    });
});
