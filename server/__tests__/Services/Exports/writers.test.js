/** CSV and XLSX sinks: same CSV the browser builds, and a workbook that streams. */
const { Writable } = require('stream');
const { csvField, csvLine, createCsvSink } = require('../../../Services/Exports/csvWriter.js');

const collector = () => {
    const chunks = [];
    const out = new Writable({ write(chunk, _e, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
    out.bytes = () => Buffer.concat(chunks);
    return out;
};

describe('csvField / csvLine', () => {
    test('plain values are written as is', () => {
        expect(csvLine(['a', 1, true])).toBe('a,1,true');
    });
    test('null and undefined are empty', () => {
        expect(csvLine([null, undefined, 'x'])).toBe(',,x');
    });
    test('commas, quotes, CR and LF are quoted and quotes doubled', () => {
        expect(csvField('a,b')).toBe('"a,b"');
        expect(csvField('say "hi"')).toBe('"say ""hi"""');
        expect(csvField('line1\nline2')).toBe('"line1\nline2"');
        expect(csvField('line1\rline2')).toBe('"line1\rline2"');
    });
    test('leading or trailing spaces are quoted', () => {
        expect(csvField(' x')).toBe('" x"');
        expect(csvField('x ')).toBe('"x "');
    });
});

describe('createCsvSink', () => {
    test('writes a BOM, CRLF rows and blank lines, and ends the stream', async () => {
        const out = collector();
        const sink = createCsvSink(out);
        await sink.row(['Title', 'Price']);
        await sink.blank();
        await sink.row(['Café, "big"', '$1.00']);
        await sink.end();
        const text = out.bytes().toString('utf8');
        expect(text.charCodeAt(0)).toBe(0xfeff);
        expect(text.slice(1)).toBe('Title,Price\r\n\r\n"Café, ""big""",$1.00\r\n');
        expect(sink.rows).toBe(3);
        expect(out.writableEnded).toBe(true);
    });

    test('a large file is written in several chunks (memory stays flat)', async () => {
        const writes = [];
        const out = new Writable({ write(chunk, _e, cb) { writes.push(chunk.length); cb(); } });
        const sink = createCsvSink(out);
        const row = ['x'.repeat(500), 'y'.repeat(500)];
        for (let i = 0; i < 400; i += 1) await sink.row(row);
        await sink.end();
        expect(writes.length).toBeGreaterThan(2);
        expect(writes.reduce((a, b) => a + b, 0)).toBeGreaterThan(400 * 1000);
    });
});

describe('createXlsxSink', () => {
    let ExcelJS;
    beforeAll(() => {
        try { ExcelJS = require('exceljs'); } catch (e) { ExcelJS = null; }
    });

    test('writes a readable workbook with a bold header row and every row', async () => {
        if (!ExcelJS) return; // exceljs is installed by the root package.json on the server
        const { createXlsxSink } = require('../../../Services/Exports/xlsxWriter.js');
        const out = collector();
        const sink = createXlsxSink(out);
        await sink.row(['Product', 'Sales']);
        await sink.row(['Mug', 12.5]);
        await sink.blank();
        await sink.row(['Plate', 3]);
        await sink.end();

        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(out.bytes());
        const ws = wb.getWorksheet('Report');
        expect(ws.getRow(1).values.slice(1)).toEqual(['Product', 'Sales']);
        expect(ws.getRow(1).font.bold).toBe(true);
        expect(ws.getRow(2).values.slice(1)).toEqual(['Mug', 12.5]);
        expect(ws.getRow(4).values.slice(1)).toEqual(['Plate', 3]);
        expect(sink.rows).toBe(4);
    });
});
