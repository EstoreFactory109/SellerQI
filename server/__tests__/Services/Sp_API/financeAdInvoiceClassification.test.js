/**
 * Amazon's ad invoice (Finances v2024-06-19 `ProductAdsPayment`): its item breakdowns are just
 * "Base" (the ad charge, before tax) and "Tax", with no product. They used to be named by those bare
 * words and deducted from profit on top of the Ads API spend. Now they are classified at the source.
 * The transaction below is the real shape Amazon returned (invoice amounts as received).
 */
const { parseTransactionsV2024 } = require('../../../Services/Sp_API/Expences.js');
const { buildOverheadBuckets } = require('../../../Services/Sp_API/FinanceService.js');

const adsTxn = (id, base, tax, postedDate = '2026-11-02T16:54:13Z', type = 'ProductAdsPayment') => ({
  transactionType: type,
  transactionId: id,
  description: type,
  postedDate,
  totalAmount: { currencyAmount: base + tax, currencyCode: 'USD' },
  items: [{
    description: 'Charge',
    totalAmount: { currencyAmount: base + tax, currencyCode: 'USD' },
    relatedIdentifiers: [{ itemRelatedIdentifierName: 'INVOICE_ID', itemRelatedIdentifierValue: 'INV1' }],
    breakdowns: [
      { breakdownType: 'Base', breakdownAmount: { currencyAmount: base, currencyCode: 'USD' }, breakdowns: null },
      { breakdownType: 'Tax', breakdownAmount: { currencyAmount: tax, currencyCode: 'USD' }, breakdowns: null },
    ],
    contexts: null,
  }],
  breakdowns: [
    { breakdownType: 'Sales', breakdownAmount: { currencyAmount: 0, currencyCode: 'USD' }, breakdowns: [] },
    { breakdownType: 'Expenses', breakdownAmount: { currencyAmount: base + tax, currencyCode: 'USD' }, breakdowns: [
      { breakdownType: 'AdvertisingFee', breakdownAmount: { currencyAmount: base + tax, currencyCode: 'USD' }, breakdowns: null },
    ] },
  ],
});

describe('ProductAdsPayment', () => {
  test('its Base is Advertising / PPC and its Tax is Advertising Tax; amounts and no product kept', () => {
    const rows = parseTransactionsV2024([adsTxn('t1', -494.61, -52.18)]);
    expect(rows.map((r) => [r.category, r.amount, r.sku, r.transactionType])).toEqual([
      ['Advertising / PPC', -494.61, 'N/A', 'ProductAdsPayment'],
      ['Advertising Tax', -52.18, 'N/A', 'ProductAdsPayment'],
    ]);
  });

  test('another no-product transaction with the same breakdown names is not re-labelled', () => {
    const rows = parseTransactionsV2024([adsTxn('t2', -10, -1, '2026-11-02T10:00:00Z', 'ServiceFee')]);
    expect(rows.map((r) => r.category)).toEqual(['Base', 'Tax']);
  });

  test('stored as two overhead rows per day: the ad charge and the tax on it', () => {
    const rows = parseTransactionsV2024([adsTxn('t1', -494.61, -52.18)]);
    const buckets = [...buildOverheadBuckets(rows, [], '2026-11-01', '2026-11-30', 'US').values()];
    const byCategory = Object.fromEntries(buckets.map((b) => [b.category, b]));
    expect(Object.keys(byCategory).sort()).toEqual(['Advertising / PPC', 'Advertising Tax']);
    expect(byCategory['Advertising / PPC']).toMatchObject({ date: '2026-11-02', isRevenue: false, count: 1 });
    expect(byCategory['Advertising / PPC'].amount).toBeCloseTo(-494.61, 2);
    expect(byCategory['Advertising Tax'].amount).toBeCloseTo(-52.18, 2);
  });

  test('two invoices on one day add up per category', () => {
    const rows = parseTransactionsV2024([adsTxn('a', -500, -50), adsTxn('b', -120.5, -12, '2026-11-02T20:00:00Z')]);
    const buckets = [...buildOverheadBuckets(rows, [], '2026-11-01', '2026-11-30', 'US').values()];
    expect(buckets.find((b) => b.category === 'Advertising / PPC').amount).toBeCloseTo(-620.5, 2);
    expect(buckets.find((b) => b.category === 'Advertising Tax').amount).toBeCloseTo(-62, 2);
  });
});

describe('other no-product fees that used to be filed as "Base"', () => {
  const feeTxn = (parents, amount = -26.1) => ({
    transactionType: 'ServiceFee',
    transactionId: 'sf1',
    postedDate: '2026-11-05T12:00:00Z',
    items: [{ description: 'fee', breakdowns: [{ breakdownType: parents[0], breakdownAmount: { currencyAmount: amount, currencyCode: 'USD' }, breakdowns: parents.slice(1).reduceRight((child, name) => [{ breakdownType: name, breakdownAmount: { currencyAmount: amount, currencyCode: 'USD' }, breakdowns: child }], [{ breakdownType: 'Base', breakdownAmount: { currencyAmount: amount, currencyCode: 'USD' }, breakdowns: null }]) }], contexts: null }],
    breakdowns: [],
  });

  test('are named after the fee, not "Base"', () => {
    const rows = parseTransactionsV2024([
      feeTxn(['FBAFees', 'AWDMcdTransportationFeeStatementRollUp', 'AWDMcdTransportationFee'], -26.1),
      feeTxn(['FBAFees', 'AmazonUpstreamProcessingFee'], -2.8),
      feeTxn(['FBAFees', 'AWDStorageFees', 'STARStorageFee'], -155.98),
    ]);
    expect(rows.map((r) => r.category).sort()).toEqual(['AWD Mcd Transportation Fee', 'Amazon Upstream Processing Fee', 'STAR Storage Fee']);
    expect(rows.every((r) => r.sku === 'N/A')).toBe(true);
  });

  test('buckets keep them apart per name per day', () => {
    const rows = parseTransactionsV2024([feeTxn(['FBAFees', 'AmazonUpstreamProcessingFee'], -2.8), feeTxn(['FBAFees', 'AmazonUpstreamProcessingFee'], -1.4)]);
    const buckets = [...buildOverheadBuckets(rows, [], '2026-11-01', '2026-11-30', 'US').values()];
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ category: 'Amazon Upstream Processing Fee', count: 2 });
    expect(buckets[0].amount).toBeCloseTo(-4.2, 2);
  });
});
