import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// The Dashboard headline uses the account-wide figure whenever it is a number, including a real 0.
const src = fs.readFileSync(path.resolve(__dirname, '../../Pages/Dashboard/Dashboard.jsx'), 'utf8');

describe('Dashboard potential profit impact', () => {
  it('prefers a numeric potentialProfitImpact over the sum of the shown cards', () => {
    expect(src).toMatch(/isNum\(topOpportunities\.potentialProfitImpact\)\s*\?\s*topOpportunities\.potentialProfitImpact/);
  });
  it('no longer treats a real 0 as missing (no || chain on the headline)', () => {
    expect(src).not.toMatch(/topOpportunities\.potentialProfitImpact\s*\|\|/);
  });
  it('the Fees at Risk footnote explains the over-threshold split', () => {
    expect(src).toMatch(/belowThreshold/);
    expect(src).toMatch(/appear as tasks/);
  });
});
