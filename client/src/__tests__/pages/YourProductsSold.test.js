import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const src = fs.readFileSync(path.resolve(__dirname, '../../Pages/Products/YourProducts.jsx'), 'utf8');

describe('Your Products shows the products that sold', () => {
  it('the header uses the shared note with the sold count, period and not-listed hint', () => {
    expect(src).toMatch(/<ProductCountsNote[\s\S]*sold=\{soldProducts\}[\s\S]*period=\{soldPeriod\}[\s\S]*notListed=\{summary\.soldNotInListings\}/);
  });
  it('has a "Sold in period" tile that is left out when the count is unknown', () => {
    expect(src).toMatch(/soldProducts !== null && \([\s\S]*label="Sold in period"/);
  });
  it('the export carries the count and the period', () => {
    expect(src).toMatch(/'Products sold in period', soldProducts/);
    expect(src).toMatch(/\['Period', soldPeriod/);
  });
});
