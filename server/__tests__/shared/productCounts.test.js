/** One definition of products vs listings, shared by every page and report. */
const { summarizeProducts, activeAsinSet, normalizeAsin } = require('../../shared/productCounts.js');

const L = (asin, status = 'Active', quantity = 5) => ({ asin, status, quantity });

describe('summarizeProducts', () => {
  test('10 listings of 9 products (the real account): listings and products differ', () => {
    const rows = [L('B1'), L('B2'), L('B3'), L('B4'), L('B5'), L('B6'), L('B7'), L('B8'), L('B9'), L('B9', 'Incomplete')];
    const s = summarizeProducts(rows);
    expect(s).toMatchObject({ listings: 10, products: 9, activeProducts: 9 });
  });

  test('ASIN and status are matched case-insensitively and trimmed', () => {
    const s = summarizeProducts([L('b1 ', 'ACTIVE'), L('B1', 'active'), L('B2', ' Inactive ')]);
    expect(s).toMatchObject({ listings: 3, products: 2, activeProducts: 1 });
    expect(s.byStatus).toEqual({ active: 2, inactive: 1, incomplete: 0, other: 0 });
  });

  test('a listing with no ASIN is a listing, never a product', () => {
    const s = summarizeProducts([L('B1'), { asin: '', status: 'Active', quantity: 3 }, { status: 'Active' }]);
    expect(s).toMatchObject({ listings: 3, products: 1, activeProducts: 1 });
  });

  test('the status breakdown always adds up to listings (unknown statuses are "other")', () => {
    const s = summarizeProducts([L('B1'), L('B2', 'Inactive'), L('B3', 'Incomplete'), L('B4', 'Suppressed'), { asin: 'B5' }]);
    expect(s.byStatus.active + s.byStatus.inactive + s.byStatus.incomplete + s.byStatus.other).toBe(s.listings);
    expect(s.byStatus.other).toBe(2);
  });

  test('sellable = active with stock; zero stock = active without; sellable products are distinct', () => {
    const s = summarizeProducts([L('B1', 'Active', 4), L('B1', 'Active', 2), L('B2', 'Active', 0), { asin: 'B3', status: 'Active' }, L('B4', 'Inactive', 9)]);
    expect(s.sellableListings).toBe(2);
    expect(s.zeroStockListings).toBe(2);
    expect(s.sellableProducts).toBe(1);
    expect(s.activeProducts).toBe(3);
  });

  test('a product with an active and an inactive listing is an active product once', () => {
    const s = summarizeProducts([L('B1'), L('B1', 'Inactive')]);
    expect(s).toMatchObject({ listings: 2, products: 1, activeProducts: 1 });
  });

  test('nothing in, zeros out', () => {
    expect(summarizeProducts(undefined)).toMatchObject({ listings: 0, products: 0, activeProducts: 0, sellableListings: 0 });
  });
});

test('activeAsinSet and normalizeAsin', () => {
  expect([...activeAsinSet([L('b1'), L('B1'), L('B2', 'Inactive'), L('')])]).toEqual(['B1']);
  expect(normalizeAsin(' b0abc ')).toBe('B0ABC');
});
