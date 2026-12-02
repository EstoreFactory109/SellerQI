import { describe, it, expect } from 'vitest';
import { buildTemplateRecords, parseTemplateRecords, cellText, safeText, TEMPLATE_HEADERS } from '../../utils/costTemplate.js';

const MARKETS = [
  { country: 'US', region: 'NA', currency: 'USD', products: [
    { asin: 'B001', skus: ['S-1', 'S-1b'], title: 'Blue mug', status: 'Active', cogs: 4 },
    { asin: 'B002', skus: ['S-2'], title: '=HYPERLINK("x")', status: 'Inactive', cogs: null },
  ] },
  { country: 'UK', region: 'EU', currency: 'GBP', products: [{ asin: 'B001', skus: ['U-1'], title: 'Blue mug UK', status: 'Active', cogs: null }] },
];

describe('buildTemplateRecords', () => {
  it('one row per product per marketplace, prefilled with the current cost', () => {
    const rows = buildTemplateRecords(MARKETS);
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[0])).toEqual(TEMPLATE_HEADERS);
    expect(rows[0]).toMatchObject({ Marketplace: 'US:NA', Country: 'US', ASIN: 'B001', SKU: 'S-1, S-1b', Currency: 'USD', 'Cost per unit': 4 });
    expect(rows[2]).toMatchObject({ Marketplace: 'UK:EU', ASIN: 'B001', 'Cost per unit': '' });
  });
  it('neutralises text a spreadsheet would run as a formula', () => {
    expect(buildTemplateRecords(MARKETS)[1]['Product name']).toBe("'=HYPERLINK(\"x\")");
    expect(safeText('+1 pack')).toBe("'+1 pack");
    expect(safeText('Blue mug')).toBe('Blue mug');
  });
});

describe('parseTemplateRecords', () => {
  it('reads the template back; blank rows dropped; blank cost kept blank; row numbers follow the sheet', () => {
    const records = [
      { Marketplace: 'US:NA', ASIN: 'B001', 'Cost per unit': '4.5' },
      { Marketplace: 'US:NA', ASIN: '', 'Cost per unit': '' },
      { Marketplace: 'UK:EU', ASIN: 'B001', 'Cost per unit': '' },
    ];
    const out = parseTemplateRecords(records, 2);
    expect(out.rows).toEqual([
      { row: 2, marketplace: 'US:NA', asin: 'B001', cost: '4.5' },
      { row: 4, marketplace: 'UK:EU', asin: 'B001', cost: '' },
    ]);
  });
  it('is tolerant about column names', () => {
    const out = parseTemplateRecords([{ marketplace: 'US:NA', Asin: 'B001', COGS: 3 }]);
    expect(out.rows[0]).toMatchObject({ asin: 'B001', cost: '3' });
  });
  it('explains a file that is not the template', () => {
    expect(parseTemplateRecords([{ Name: 'x', Price: 1 }]).error).toMatch(/template/i);
    expect(parseTemplateRecords([]).error).toMatch(/no rows/i);
    expect(parseTemplateRecords([{ Marketplace: 'US:NA', ASIN: '', 'Cost per unit': '' }]).error).toMatch(/no products/i);
  });
});

describe('cellText', () => {
  it('reads every kind of spreadsheet cell', () => {
    expect(cellText(4.5)).toBe('4.5');
    expect(cellText({ result: 7 })).toBe('7');
    expect(cellText({ richText: [{ text: 'B0' }, { text: '01' }] })).toBe('B001');
    expect(cellText({ text: 'link', hyperlink: 'http://x' })).toBe('link');
    expect(cellText(null)).toBe('');
  });
});
