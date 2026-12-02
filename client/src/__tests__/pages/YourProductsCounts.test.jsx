import { describe, it, expect } from 'vitest';
import { summarizeProducts, formatProductsAndListings } from '../../utils/productCounts.js';
import { computeCostCoverage } from '../../utils/costCoverage.js';

describe('one definition of products vs listings (client mirror)', () => {
  const rows = [
    { asin: 'b0aaa', status: 'Active', quantity: 3 },
    { asin: 'B0AAA', status: 'active', quantity: 0 },
    { asin: 'B0BBB', status: 'Inactive' },
    { asin: ' b0ccc ', status: 'Incomplete' },
    { asin: '', status: 'Active', quantity: 1 },
    { asin: 'B0DDD', status: 'Suppressed' },
  ];
  it('counts distinct upper-cased ASINs as products and every row as a listing', () => {
    const c = summarizeProducts(rows);
    expect(c.listings).toBe(6);
    expect(c.products).toBe(4);
    expect(c.activeProducts).toBe(1);
  });
  it('status tiles add up to the listings', () => {
    const { byStatus, listings } = summarizeProducts(rows);
    expect(byStatus.active + byStatus.inactive + byStatus.incomplete + byStatus.other).toBe(listings);
  });
  it('says both numbers only when they differ', () => {
    expect(formatProductsAndListings(9, 10)).toBe('9 products · 10 listings');
    expect(formatProductsAndListings(9, 9)).toBe('9 products');
    expect(formatProductsAndListings(1, 1)).toBe('1 product');
  });
  it('cost coverage ignores ASIN case', () => {
    const r = computeCostCoverage([{ asin: 'b0aaa' }, { asin: 'B0AAA' }, { asin: 'B0BBB' }], { B0AAA: 2 });
    expect(r).toEqual({ total: 2, withCogs: 1, missing: 1 });
  });
});
