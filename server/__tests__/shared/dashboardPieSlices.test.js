/**
 * computeDashboardPieSlices must match TotalSales.jsx's pieMetrics exactly — the combined
 * Dashboard adds these up per marketplace, so any drift shows as a combined total that doesn't
 * equal the single-marketplace Dashboards. The expected numbers below are worked by hand from
 * the TotalSales.jsx formulas.
 */
const { computeDashboardPieSlices } = require('../../shared/financeCalculations.js');

const totals = {
    productSales: 1000,
    fbaFulfillmentFee: -150,
    referralCommission: -120,
    closingFee: -5,
    technologyFee: 0,
    refundedAmount: -40,
    refundCommission: -2,
    refundedReferralFee: 4,
    promotionsDiscount: -10,
    fbaInventoryReimbursement: 12,
    otherExpenses: -8,
    otherExpensesBreakdown: [{ category: 'Misc', amount: -8 }],
    adsSpend: 70,
};
const overhead = [
    { category: 'Storage', isRevenue: false, amount: -30 },
    { category: 'Disbursement', isRevenue: false, amount: -500 }, // money movement, not a cost
    { category: 'Seller Reward', isRevenue: false, amount: 20 },
];

test('matches the TotalSales.jsx formulas', () => {
    const s = computeDashboardPieSlices(totals, overhead, 100, 60);

    expect(s.productSales).toBe(1000);
    expect(s.amazonFees).toBe(275);                 // |-150 -120 -5 + 0|
    expect(s.refundsPromos).toBe(48);               // 40 + 2 + 10 - 4 (the refunded referral fee is a credit back)
    expect(s.uncategorizedAmazonFees).toBe(8);
    expect(s.additionalAmazonFees).toBe(8);         // Amazon's own fees and taxes; COGS is separate
    expect(s.totalCogs).toBe(100);
    expect(s.overhead).toBe(30);
    expect(s.reimbursements).toBe(12);
    expect(s.ppcSpend).toBe(60);
    // perAsinExpenses = 150+120+5+40+2-4+10+8 = 331; + overhead 30 - reimbursements 12 = 349
    // gross = 1000 - 349 - 60 - 100 = 491
    expect(s.grossProfitRaw).toBe(491);
});

test('no totals: everything is zero', () => {
    const s = computeDashboardPieSlices(null, [], 0, 0);
    expect(s.productSales).toBe(0);
    expect(s.grossProfitRaw).toBe(0);
});


const identity = (t, overhead, cogs, ppc, adCtx) => {
    const s = computeDashboardPieSlices(t, overhead, cogs, ppc, adCtx);
    const costs = s.amazonFees + s.refundsPromos + s.additionalAmazonFees + s.totalCogs + s.overhead + s.ppcSpend;
    return { s, rebuilt: Math.round((s.productSales - costs + s.reimbursements) * 100) / 100 };
};

test('sales - every cost slice + reimbursements = Gross Profit, to the cent', () => {
    const { s, rebuilt } = identity(totals, overhead, 100, 60);
    expect(rebuilt).toBe(Math.round(s.grossProfitRaw * 100) / 100);
});

test("Kulture Games' real refund fields: Refunds & Promotions is the net cost, not the credits added on top", () => {
    const t = { productSales: 35540, refundedAmount: -1473.55, refundCommission: -44.28, refundedReferralFee: 221.13, refundedPromotion: 0, restockingFee: 4, promotionsDiscount: -22.4, shippingDiscount: -403.35 };
    const s = computeDashboardPieSlices(t, [], 0, 0);
    expect(Math.round(s.refundsPromos * 100) / 100).toBe(1718.45);
});

test('India: tax discounts, TDS and TCS are in Additional Amazon Fees & Taxes, so the slices still add up', () => {
    const t = { ...totals, taxDiscount: -3, shippingTaxDiscount: -1, tdsDeducted: -25, tcsCollected: -15 };
    const { s, rebuilt } = identity(t, overhead, 0, 0);
    expect(s.taxesAndWithholding).toBe(44);
    expect(s.additionalAmazonFees).toBe(52);
    expect(rebuilt).toBe(Math.round(s.grossProfitRaw * 100) / 100);
});

test('a loss-making window still reconciles (Gross Profit negative)', () => {
    const t = { productSales: 100, fbaFulfillmentFee: -90, referralCommission: -15, refundedAmount: -40, refundedReferralFee: 2, otherExpenses: -7, fbaInventoryReimbursement: 3 };
    const { s, rebuilt } = identity(t, [{ category: 'Storage', isRevenue: false, amount: -20 }], 10, 30);
    expect(s.grossProfitRaw).toBeLessThan(0);
    expect(rebuilt).toBe(Math.round(s.grossProfitRaw * 100) / 100);
});
