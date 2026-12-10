/**
 * xlsxWriter.js
 *
 * A row sink that writes an Excel workbook to a writable stream using ExcelJS' streaming writer, so a
 * file of 100k+ rows is produced row by row and never held in memory (the browser used to build it
 * whole with writeBuffer). Same look as the browser export: one sheet named "Report", first row bold
 * on a grey fill, columns 30 wide. A sheet holds at most 1,000,000 rows (Excel's limit is 1,048,576),
 * then the sink continues on "Report 2", "Report 3" ...
 */

const { once } = require('events');

const MAX_ROWS_PER_SHEET = 1000000;
const DRAIN_CHECK_EVERY = 1000;

/** @param {import('stream').Writable} out */
const createXlsxSink = (out) => {
    // required here so a process that only writes CSV never loads ExcelJS
    // eslint-disable-next-line global-require
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: false });

    let sheet = null;
    let sheetNumber = 0;
    let rowsInSheet = 0;

    const openSheet = () => {
        sheetNumber += 1;
        sheet = workbook.addWorksheet(sheetNumber === 1 ? 'Report' : `Report ${sheetNumber}`);
        sheet.columns = Array.from({ length: 12 }, () => ({ width: 30 }));
        rowsInSheet = 0;
    };

    const sink = {
        rows: 0,
        async row(cells) {
            if (!sheet || rowsInSheet >= MAX_ROWS_PER_SHEET) {
                if (sheet) sheet.commit();
                openSheet();
            }
            const added = sheet.addRow(cells && cells.length ? cells : []);
            if (sink.rows === 0) {
                added.font = { bold: true };
                added.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            }
            added.commit();
            rowsInSheet += 1;
            sink.rows += 1;
            // ExcelJS does not wait for the stream; check now and then so memory stays flat.
            if (sink.rows % DRAIN_CHECK_EVERY === 0 && out.writableNeedDrain) await once(out, 'drain');
        },
        async blank() {
            await sink.row([]);
        },
        async end() {
            if (sheet) sheet.commit();
            await workbook.commit();
        },
    };
    return sink;
};

module.exports = { createXlsxSink, MAX_ROWS_PER_SHEET };
