import { describe, it, expect } from 'vitest';
import { computeCostCoverage } from '../../utils/costCoverage.js';

describe('computeCostCoverage', () => {
  it('counts the products that sold in the period, each once, against their cost', () => {
    const rows = [{ asin: 'A' }, { asin: 'B' }, { asin: 'B' }, { asin: 'C' }, { asin: '' }, {}];
    expect(computeCostCoverage(rows, { A: 4, B: 0, C: '2.5', Z: 9 })).toEqual({ total: 3, withCogs: 2, missing: 1 });
  });
  it('no costs at all means every product is missing one', () => {
    expect(computeCostCoverage([{ asin: 'A' }, { asin: 'B' }], {})).toEqual({ total: 2, withCogs: 0, missing: 2 });
    expect(computeCostCoverage([{ asin: 'A' }], null)).toEqual({ total: 1, withCogs: 0, missing: 1 });
  });
  it('no rows', () => {
    expect(computeCostCoverage(undefined, { A: 1 })).toEqual({ total: 0, withCogs: 0, missing: 0 });
    expect(computeCostCoverage([], {})).toEqual({ total: 0, withCogs: 0, missing: 0 });
  });
});

describe('products that only had ad spend did not sell', () => {
  const rows = [
    { asin: 'SOLD', units: 3, productSales: 60 },
    { asin: 'ADS_ONLY', units: 0, productSales: 0, adsSpend: 12 },
    { asin: 'REFUND_ONLY', units: 0, productSales: -20 },
    { asin: 'SALES_NO_UNITS', units: 0, productSales: 15 },
  ];
  it('counts only rows with units or sales', () => {
    expect(computeCostCoverage(rows, { SOLD: 5 })).toEqual({ total: 2, withCogs: 1, missing: 1 });
  });
  it('rows without unit/sales fields (older callers) still count', () => {
    expect(computeCostCoverage([{ asin: 'A' }], {})).toEqual({ total: 1, withCogs: 0, missing: 1 });
  });
});
