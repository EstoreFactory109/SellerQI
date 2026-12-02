/**
 * The products a seller prices (one row per ASIN, per marketplace) and the bulk write from the
 * template. Everything in an upload row is checked server-side.
 */
const SELLER = {
  sellerAccount: [
    { country: 'US', region: 'NA', products: [
      { asin: 'B001', sku: 'S-1', itemName: 'Blue mug', status: 'Active', mainImage: 'http://img/b001.jpg' },
      { asin: 'B001', sku: 'S-1b', itemName: 'Blue mug', status: 'Inactive' },
      { asin: 'B002', sku: 'S-2', itemName: 'Red mug', status: 'Inactive' },
      { asin: 'B003', sku: 'S-3', itemName: 'Green mug', status: 'Active' },
    ] },
    { country: 'UK', region: 'EU', products: [{ asin: 'B001', sku: 'U-1', itemName: 'Blue mug UK', status: 'Active' }] },
    { country: 'DE', region: 'EU', products: [] },
  ],
};
jest.mock('../../../models/user-auth/sellerCentralModel', () => ({
  findOne: () => ({ select: () => ({ lean: async () => SELLER }) }),
}));
jest.mock('../../../models/seller-performance/NumberOfProductReviewsModel', () => ({
  findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => ({ Products: [{ asin: 'B003', product_title: 'Scraped', product_photos: ['http://img/b003.jpg'] }] }) }) }) }),
}));
const mockCosts = { 'US:NA': { B001: 4 }, 'UK:EU': {} };
const mockBulk = jest.fn(async () => ({ success: true }));
jest.mock('../../../Services/Finance/CogsService', () => ({
  getCogsForMarketplace: async (_u, country, region) => ({ data: { cogsValues: mockCosts[`${country}:${region}`] || {} } }),
  bulkUpdateCogs: (...a) => mockBulk(...a),
}));
jest.mock('../../../utils/marketplaceAccess', () => ({
  listOwnedMarketplaces: async () => [
    { country: 'US', region: 'NA' }, { country: 'UK', region: 'EU' }, { country: 'DE', region: 'EU' },
  ],
}));
jest.mock('../../../utils/Logger', () => ({ info: () => {}, warn: () => {}, error: () => {} }));

const { listCostProducts, applyCostRows, parseCost, invalidateProductsCache } = require('../../../Services/Finance/CogsProductsService.js');

beforeEach(() => { mockBulk.mockClear(); invalidateProductsCache('u1'); });

describe('listCostProducts', () => {
  it('one row per ASIN with its SKUs, active first, costs merged, images with a fallback', async () => {
    const { marketplaces } = await listCostProducts('u1', { country: 'US', region: 'NA' });
    expect(marketplaces).toHaveLength(1);
    const us = marketplaces[0];
    expect(us.products.map((p) => p.asin)).toEqual(['B001', 'B003', 'B002']);
    const b001 = us.products[0];
    expect(b001).toMatchObject({ skus: ['S-1', 'S-1b'], status: 'Active', active: true, cogs: 4, image: 'http://img/b001.jpg' });
    expect(us.products[1]).toMatchObject({ asin: 'B003', cogs: null, image: 'http://img/b003.jpg' });
    expect(us.products[2]).toMatchObject({ asin: 'B002', active: false });
    expect(us).toMatchObject({ requiredCount: 2, costedCount: 1, currency: 'USD' });
  });

  it('scope all: every owned marketplace that has products (no tab for an empty one)', async () => {
    const { marketplaces } = await listCostProducts('u1', { all: true });
    expect(marketplaces.map((m) => `${m.country}:${m.region}`)).toEqual(['US:NA', 'UK:EU']);
  });

  it('a marketplace the seller does not have gives nothing', async () => {
    expect((await listCostProducts('u1', { country: 'JP', region: 'FE' })).marketplaces).toEqual([]);
  });
});

describe('applyCostRows', () => {
  it('writes valid rows per marketplace; blanks are left alone; bad rows are reported with the reason', async () => {
    const out = await applyCostRows('u1', [
      { row: 2, marketplace: 'US:NA', asin: 'B001', cost: '5' },
      { row: 3, marketplace: 'US:NA', asin: 'b003', cost: 2.5 },
      { row: 4, marketplace: 'UK:EU', asin: 'B001', cost: '£3,50' },
      { row: 5, marketplace: 'US:NA', asin: 'B002', cost: '' },
      { row: 6, marketplace: 'US:NA', asin: 'B002', cost: '-4' },
      { row: 7, marketplace: 'US:NA', asin: 'B002', cost: 'abc' },
      { row: 8, marketplace: 'US:NA', asin: 'ZZZZ', cost: '1' },
      { row: 9, marketplace: 'JP:FE', asin: 'B001', cost: '1' },
      { row: 10, marketplace: 'usa', asin: 'B001', cost: '1' },
      { row: 11, marketplace: 'US:NA', asin: '', cost: '1' },
    ]);
    expect(out.updated).toBe(3);
    expect(out.unchanged).toBe(1); // the blank cell
    expect(out.skipped.map((s) => s.row)).toEqual([6, 7, 8, 9, 10, 11]);
    expect(out.skipped.find((s) => s.row === 6).reason).toMatch(/negative/i);
    expect(out.skipped.find((s) => s.row === 8).reason).toMatch(/not one of your/i);
    expect(out.skipped.find((s) => s.row === 9).reason).toMatch(/do not have/i);
    const calls = mockBulk.mock.calls.map(([, id, values]) => [id, values]);
    expect(calls).toContainEqual([{ country: 'US', region: 'NA' }, { B001: 5, B003: 2.5 }]);
    expect(calls).toContainEqual([{ country: 'UK', region: 'EU' }, { B001: 3.5 }]);
  });

  it('a cost equal to the saved one is unchanged and not written', async () => {
    const out = await applyCostRows('u1', [{ row: 2, marketplace: 'US:NA', asin: 'B001', cost: '4' }]);
    expect(out).toMatchObject({ updated: 0, unchanged: 1 });
    expect(mockBulk).not.toHaveBeenCalled();
  });

  it('refuses more than 1000 rows or a non-list', async () => {
    await expect(applyCostRows('u1', new Array(1001).fill({}))).rejects.toMatchObject({ status: 400 });
    await expect(applyCostRows('u1', 'x')).rejects.toMatchObject({ status: 400 });
  });
});

describe('parseCost', () => {
  it('reads numbers as people type them', () => {
    expect(parseCost(4.5)).toBe(4.5);
    expect(parseCost('4.50')).toBe(4.5);
    expect(parseCost('$4.50')).toBe(4.5);
    expect(parseCost('USD 4.5')).toBe(4.5);
    expect(parseCost('1,234.50')).toBe(1234.5);
    expect(parseCost('4,50')).toBe(4.5);
    expect(parseCost(' 7 ')).toBe(7);
  });
  it('never guesses', () => {
    expect(parseCost('abc')).toBeNaN();
    expect(parseCost('1.2.3')).toBeNaN();
    expect(parseCost('=SUM(A1)')).toBeNaN();
  });
});
