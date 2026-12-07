import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// The Dashboard account-wide headline uses the de-duplicated product rollup whenever it is a number, including a real 0.
const src = fs.readFileSync(path.resolve(__dirname, '../../Pages/Dashboard/Dashboard.jsx'), 'utf8');

describe('Dashboard open task recovery', () => {
  it('prefers the de-duplicated product rollup over the raw task total', () => {
    expect(src).toMatch(/isNum\(topOpportunities\.potentialProfitImpact\)\s*\?\s*topOpportunities\.potentialProfitImpact/);
    expect(src).toMatch(/isNum\(topOpportunities\.totalRecoverableAmount\)\s*\?\s*topOpportunities\.totalRecoverableAmount/);
  });
  it('no longer treats a real 0 as missing (no || chain on the task total)', () => {
    expect(src).not.toMatch(/topOpportunities\.totalRecoverableAmount\s*\|\|/);
    expect(src).not.toMatch(/topOpportunities\.potentialProfitImpact\s*\|\|/);
  });
  it('keeps Fees at Risk compact while opening its detail modal', () => {
    expect(src).toMatch(/Amazon estimates; returns fees not included/);
    expect(src).toMatch(/Fees at Risk details/);
    expect(src).toMatch(/Dollar rows total/);
  });
});

describe('Dashboard banner scope', () => {
  it('talks about the top things to fix and gives their own shown-list amount', () => {
    expect(src).toMatch(/your top \$\{n === 1 \? '1 thing' : `\$\{n\} things`\} to fix/);
    expect(src).toMatch(/const topFixesAmount = topFixesSum/);
  });
  it('keeps the account-wide figure separate from the shown fixes total', () => {
    expect(src).toMatch(/account-wide de-duplicated impact/);
    expect(src).toMatch(/Potential Profit Impact/);
    expect(src).toMatch(/De-duplicated estimate from open tasks/);
    expect(src).toMatch(/Shown group impact/);
  });
  it('does not use monthly recovery wording for the de-duplicated headline', () => {
    expect(src).not.toMatch(/all your open tasks together: .*\/mo/);
    expect(src).not.toMatch(/could recover about .*\/mo/);
  });
  it('no longer says the top priorities and the account-wide dollars in one breath', () => {
    expect(src).not.toMatch(/top priorities need attention/);
  });
});
