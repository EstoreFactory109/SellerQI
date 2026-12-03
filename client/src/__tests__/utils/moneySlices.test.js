import { describe, it, expect } from 'vitest';
import { computeMoneySlices } from '../../utils/moneySlices.js';

const r2 = (n) => Math.round(n * 100) / 100;
const KULTURE = { productSales: 35540, refundedAmount: -1473.55, refundCommission: -44.28, refundedReferralFee: 221.13, refundedPromotion: 0, restockingFee: 4, promotionsDiscount: -22.4, shippingDiscount: -403.35 };

describe('computeMoneySlices', () => {
  it('Refunds & Promotions is the net cost: credits back reduce it (Kulture: 1,718.45, not 2,168.71)', () => {
    const m = computeMoneySlices(KULTURE);
    expect(m.refundsPromos).toBe(1718.45);
    expect(m.refundsPromosBreakdown.find((l) => l.label.startsWith('Refunded referral fee')).amount).toBe(-221.13);
  });

  it('Amazon Fees is the sum of each fee (not the size of their net)', () => {
    expect(computeMoneySlices({ fbaFulfillmentFee: -100, referralCommission: -50, fbaReversedReimbursement: 5 }).amazonFees).toBe(155);
  });

  it('Additional Amazon Fees & Taxes uses the total the profit uses, and lists tax/TDS/TCS', () => {
    const m = computeMoneySlices({ otherExpenses: -30, otherExpensesBreakdown: [{ category: 'Misc', amount: -20 }], tdsDeducted: -25, tcsCollected: -15 });
    expect(m.additionalFees).toBe(70);
    expect(m.additionalFeesBreakdown.map((l) => l.label)).toEqual(['TDS deducted', 'TCS collected', 'Misc']);
  });

  it('the three slices are exactly the per-product expenses of the Gross Profit formula', () => {
    const t = { ...KULTURE, fbaFulfillmentFee: -900, referralCommission: -500, otherExpenses: -12, tdsDeducted: -3, fbaInventoryReimbursement: 137 };
    const m = computeMoneySlices(t);
    const profitFormula = 900 + 500 + 1473.55 + 44.28 - 221.13 - 0 - 4 + 22.4 + 403.35 + 3 + 12;
    expect(r2(m.perAsinExpenses)).toBe(r2(profitFormula));
    expect(m.reimbursements).toBe(137);
  });

  it('no totals: all zero', () => {
    expect(computeMoneySlices(null)).toMatchObject({ amazonFees: 0, refundsPromos: 0, additionalFees: 0, reimbursements: 0, perAsinExpenses: 0 });
  });
});
