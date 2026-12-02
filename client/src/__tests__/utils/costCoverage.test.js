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
