/** QMate follows the same ad-invoice rules as the Dashboard. */
const FE = require('../../../Services/AI/layers/services/FinanceEngine.js');

const DASH = {
  totals: { productSales: 30000, units: 100 },
  asinWise: [],
  overhead: [
    { category: 'FBA Storage Fee', isRevenue: false, amount: -300 },
    { category: 'Advertising / PPC', isRevenue: false, amount: -6190.94 },
    { category: 'Advertising Tax', isRevenue: false, amount: -581.51 },
  ],
  overheadTotal: -300 - 6190.94 - 581.51, // the raw signed total the read service returns
};
const range = { startDate: '2026-11-01', endDate: '2026-11-30', dayCount: 30 };

describe('QMate finance summary', () => {
  it('US: counts the ads once (spend) plus the ad tax; overhead excludes the invoice charge', () => {
    const s = FE.computeFinanceSummary(DASH, new Map(), 5377.87, range, { country: 'US' });
    expect(s.displayTotalExpenses).toBeCloseTo(300 + 581.51 + 5377.87, 2);
    expect(s.overheadTotal).toBeCloseTo(-300 - 581.51, 2);
  });
  it('UK: the VAT on the invoice is not a cost', () => {
    const s = FE.computeFinanceSummary(DASH, new Map(), 5377.87, range, { country: 'UK' });
    expect(s.displayTotalExpenses).toBeCloseTo(300 + 5377.87, 2);
    expect(s.overheadTotal).toBeCloseTo(-300, 2);
  });
  it('no ad data: the billed charge stays in overhead', () => {
    const s = FE.computeFinanceSummary(DASH, new Map(), 0, range, { country: 'US' });
    expect(s.displayTotalExpenses).toBeCloseTo(300 + 6190.94 + 581.51, 2);
    expect(s.overheadTotal).toBeCloseTo(DASH.overheadTotal, 2);
  });
});
