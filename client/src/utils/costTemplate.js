/**
 * The product-cost (COGS) template: building it from the seller's products and reading the filled-in
 * file back. Spreadsheets are read HERE, in the browser: only the validated rows are sent to the
 * server, so no uploaded file is ever stored there.
 */

export const TEMPLATE_HEADERS = ['Marketplace', 'Country', 'ASIN', 'SKU', 'Product name', 'Currency', 'Status', 'Cost per unit'];
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_SHEET_ROWS = 20000;

/** Text that a spreadsheet would run as a formula is stored as text instead. */
export const safeText = (value) => {
  const s = value == null ? '' : String(value);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

/**
 * One record per product per marketplace, in the template's columns.
 * @param {Array<{country, region, currency, products: Array}>} marketplaces  from GET /api/cogs/products
 */
export function buildTemplateRecords(marketplaces) {
  const records = [];
  for (const m of marketplaces || []) {
    for (const p of m.products || []) {
      records.push({
        Marketplace: `${m.country}:${m.region}`,
        Country: m.country,
        ASIN: p.asin,
        SKU: safeText((p.skus || []).join(', ')),
        'Product name': safeText(p.title),
        Currency: m.currency || '',
        Status: p.status || '',
        'Cost per unit': p.cogs != null ? p.cogs : '',
      });
    }
  }
  return records;
}

const norm = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const COST_HEADERS = new Set(['costperunit', 'cogs', 'cost', 'costperunitcogs', 'unitcost', 'productcost']);

/** The text of a spreadsheet cell, whatever its type (number, formula result, rich text, link). */
export function cellText(value) {
  if (value == null) return '';
  if (typeof value === 'object') {
    if (value instanceof Date) return '';
    if ('result' in value) return cellText(value.result);
    if (Array.isArray(value.richText)) return value.richText.map((r) => r.text).join('');
    if ('text' in value) return cellText(value.text);
    return '';
  }
  return String(value).trim();
}

/**
 * Header-keyed records -> upload rows [{ row, marketplace, asin, cost }].
 * `firstRowNumber` is the sheet row number of records[0] (for messages).
 * Rows without an ASIN are dropped (blank lines); blank costs stay blank (= leave as is).
 * @returns {{ rows: object[] } | { error: string }}
 */
export function parseTemplateRecords(records, firstRowNumber = 2) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) return { error: 'The file has no rows.' };
  const headers = Object.keys(list[0] || {});
  const find = (pred) => headers.find((h) => pred(norm(h)));
  const marketplaceKey = find((h) => h === 'marketplace');
  const asinKey = find((h) => h === 'asin');
  const costKey = find((h) => COST_HEADERS.has(h));
  if (!asinKey || !marketplaceKey || !costKey) {
    return { error: 'We could not find the Marketplace, ASIN and "Cost per unit" columns. Please use the template you downloaded and keep its column names.' };
  }
  if (list.length > MAX_SHEET_ROWS) return { error: `The file has more than ${MAX_SHEET_ROWS.toLocaleString()} rows.` };
  const rows = [];
  list.forEach((rec, i) => {
    const asin = cellText(rec[asinKey]);
    if (!asin) return;
    rows.push({ row: firstRowNumber + i, marketplace: cellText(rec[marketplaceKey]), asin, cost: cellText(rec[costKey]) });
  });
  if (rows.length === 0) return { error: 'The file has no products in it.' };
  return { rows };
}

const readWith = (file, method) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader[method](file);
});

/** Read a .csv / .xlsx file (File) into upload rows. */
export async function readCostFile(file) {
  if (!file) return { error: 'No file chosen.' };
  if (file.size > MAX_FILE_BYTES) return { error: 'The file is larger than 5 MB.' };
  const name = String(file.name || '').toLowerCase();
  try {
    if (name.endsWith('.csv')) {
      const Papa = (await import('papaparse')).default;
      const text = String(await readWith(file, 'readAsText')).replace(/^\uFEFF/, '');
      const parsed = Papa.parse(text, { header: true, skipEmptyLines: true, transformHeader: (h) => String(h).trim() });
      return parseTemplateRecords(parsed.data, 2);
    }
    if (name.endsWith('.xlsx')) {
      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await readWith(file, 'readAsArrayBuffer'));
      const sheet = workbook.worksheets[0];
      if (!sheet) return { error: 'The file has no sheet.' };
      let headerRow = 0;
      for (let r = 1; r <= Math.min(10, sheet.rowCount); r += 1) {
        const cells = sheet.getRow(r).values || [];
        if (cells.some((c) => norm(cellText(c)) === 'asin')) { headerRow = r; break; }
      }
      if (!headerRow) return { error: 'We could not find the header row (ASIN, Marketplace, Cost per unit). Please use the template you downloaded.' };
      const headers = (sheet.getRow(headerRow).values || []).map((c) => cellText(c));
      const records = [];
      for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
        const values = sheet.getRow(r).values || [];
        const rec = {};
        headers.forEach((h, c) => { if (h) rec[h] = values[c]; });
        records.push(rec);
        if (records.length > MAX_SHEET_ROWS) break;
      }
      return parseTemplateRecords(records, headerRow + 1);
    }
    return { error: 'Please choose the template as an .xlsx or .csv file.' };
  } catch {
    return { error: 'We could not read that file. Please use the template you downloaded.' };
  }
}

/** Download the template as .xlsx or .csv. */
export async function downloadCostTemplate(marketplaces, format = 'xlsx') {
  const records = buildTemplateRecords(marketplaces);
  const { saveAs } = await import('file-saver');
  const stamp = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    const Papa = (await import('papaparse')).default;
    const csv = Papa.unparse({ fields: TEMPLATE_HEADERS, data: records.map((r) => TEMPLATE_HEADERS.map((h) => r[h])) });
    saveAs(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' }), `product-costs-template-${stamp}.csv`);
    return records.length;
  }
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Product costs');
  sheet.columns = TEMPLATE_HEADERS.map((h) => ({ header: h, key: h, width: h === 'Product name' ? 48 : h === 'SKU' ? 24 : 16 }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  records.forEach((r) => sheet.addRow(r));
  // Only the cost column is meant to be edited; mark it so.
  sheet.getColumn('Cost per unit').eachCell((cell, rowNumber) => {
    if (rowNumber === 1) return;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7D6' } };
    cell.numFmt = '0.00';
  });
  const buffer = await workbook.xlsx.writeBuffer();
  saveAs(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `product-costs-template-${stamp}.xlsx`);
  return records.length;
}
