/**
 * Amazon flat files are tab-delimited and unquoted. A `"` inside a title or description must not
 * make the reader drop the line (a real listings report lost 28 of 85 lines that way).
 */
jest.mock('../../utils/Logger', () => ({ info: () => {}, warn: jest.fn(), error: () => {}, debug: () => {} }));
const zlib = require('zlib');
const logger = require('../../utils/Logger');
const { parseAsync } = require('../../utils/asyncCsvParser.js');

const tsv = (rows) => rows.map((r) => r.join('\t')).join('\n');
const HEADER = ['item-name', 'seller-sku', 'asin1', 'status'];

describe('parseAsync on Amazon tab files', () => {
    it('keeps every line that contains a double quote', async () => {
        const text = tsv([HEADER,
            ['Cutting Board 10" x 8"', 'S1', 'B0AAAAAAAA', 'Active'],
            ['The "Original" Pullover', 'S2', 'B0BBBBBBBB', 'Active'],
            ['Plain name', 'S3', 'B0CCCCCCCC', 'Inactive'],
            ['Ends with a quote"', 'S4', 'B0DDDDDDDD', 'Active'],
        ]);
        const rows = await parseAsync(text, { delimiter: '\t', reportType: 't' });
        expect(rows.map((r) => r['seller-sku'])).toEqual(['S1', 'S2', 'S3', 'S4']);
        expect(rows[0]['item-name']).toBe('Cutting Board 10" x 8"');
        expect(rows.skipped).toBe(0);
    });

    it('reads a header that starts with a byte-order mark', async () => {
        const rows = await parseAsync('﻿' + tsv([HEADER, ['A', 'S1', 'B0AAAAAAAA', 'Active']]), { delimiter: '\t', reportType: 't' });
        expect(Object.keys(rows[0])[0]).toBe('item-name');
    });

    it('still reads gzipped input', async () => {
        const buf = zlib.gzipSync(Buffer.from(tsv([HEADER, ['A "b"', 'S1', 'B0AAAAAAAA', 'Active']])));
        const rows = await parseAsync(buf, { delimiter: '\t', reportType: 't' });
        expect(rows).toHaveLength(1);
    });

    it('keeps a ragged row (missing trailing cells)', async () => {
        const rows = await parseAsync(tsv([HEADER, ['A', 'S1', 'B0AAAAAAAA']]), { delimiter: '\t', reportType: 't' });
        expect(rows).toHaveLength(1);
        expect(rows[0]['seller-sku']).toBe('S1');
    });

    it('85 lines in, 85 rows out, when a third of them contain quotes', async () => {
        const lines = Array.from({ length: 85 }, (_, i) => [i % 3 === 0 ? `Item ${i} 12" size` : `Item ${i}`, `S${i}`, `B0${String(i).padStart(8, '0')}`, 'Active']);
        const rows = await parseAsync(tsv([HEADER, ...lines]), { delimiter: '\t', reportType: 't' });
        expect(rows).toHaveLength(85);
    });

    it('comma files keep normal CSV quoting', async () => {
        const rows = await parseAsync('a,b\n"x, y",2', { delimiter: ',', reportType: 't' });
        expect(rows[0]).toEqual({ a: 'x, y', b: '2' });
    });
    it('reads a tab report that quotes every header and value (inventory ledger detail)', async () => {
        // Amazon's ledger detail report: "Date and Time"\t"Reason"... With the quotes kept, no column
        // name matched and every ledger row was saved empty from 12/04.
        const q = (cells) => cells.map((c) => `"${c}"`);
        const text = tsv([
            q(['Date and Time', 'FNSKU', 'Reason', 'Quantity', 'Title']),
            q(['2026-11-20T10:00:00-08:00', 'X002S7R33L', 'E', '-2', 'Board game 10" box']),
            q(['2026-11-21T10:00:00-08:00', 'X002S7R33L', '', '-1', 'Said ""hello""']),
        ]);
        const rows = await parseAsync(text, { delimiter: '\t', reportType: 'GET_LEDGER_DETAIL_VIEW_DATA' });
        expect(Object.keys(rows[0])).toEqual(['Date and Time', 'FNSKU', 'Reason', 'Quantity', 'Title']);
        expect(rows[0]).toEqual(expect.objectContaining({ FNSKU: 'X002S7R33L', Reason: 'E', Quantity: '-2', Title: 'Board game 10" box' }));
        expect(rows[1]).toEqual(expect.objectContaining({ Reason: '', Title: 'Said "hello"' }));
    });

    it('a quote inside an unquoted value is left as it is', async () => {
        const rows = await parseAsync(tsv([HEADER, ['"Big" 12" box', 'S1', 'B0AAAAAAAA', 'Active']]), { delimiter: '\t', reportType: 't' });
        expect(rows[0]['item-name']).toBe('"Big" 12" box');
    });
});
