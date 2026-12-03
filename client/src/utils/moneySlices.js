/**
 * "Where your money goes" - the slices, built from the SAME signed terms as the Gross Profit formula
 * (server/shared/financeCalculations.js PER_ASIN_EXPENSE_TERMS; keep the two in step), so
 *
 *   sales − Σ cost slices + reimbursements === Gross Profit   (to the cent)
 *
 * Credits Amazon gives back (refunded referral fee, refunded promotion, restocking fee - positive =
 * money back) REDUCE the Refunds & Promotions slice. The old slice took |signed sum|, which counted
 * them as extra cost (Kulture Games: $2,168.71 shown, $1,718.45 real).
 */
const a = (v) => Math.abs(Number(v) || 0);
const round = (n) => Math.round(n * 100) / 100;

const AMAZON_FEE_LINES = [
  ['fbaFulfillmentFee', 'FBA Fulfillment'],
  ['referralCommission', 'Referral Commission'],
  ['closingFee', 'Closing Fee'],
  ['technologyFee', 'Technology Fee'],
  ['shippingChargeback', 'Shipping Chargeback'],
  ['giftWrapChargeback', 'Gift Wrap Chargeback'],
  ['fbaDisposalFee', 'FBA Disposal Fee'],
  ['fbaReversedReimbursement', 'Compensated Clawback'],
];
const REFUND_COST_LINES = [
  ['refundedAmount', 'Refunded Amount'],
  ['refundCommission', 'Refund Commission'],
  ['promotionsDiscount', 'Promotions Discount'],
  ['shippingDiscount', 'Shipping Discount'],
];
const REFUND_CREDIT_LINES = [
  ['refundedReferralFee', 'Refunded referral fee (credit back)'],
  ['refundedPromotion', 'Refunded promotion (credit back)'],
  ['restockingFee', 'Restocking fee (credit back)'],
];
const TAX_LINES = [
  ['taxDiscount', 'Tax discount'],
  ['shippingTaxDiscount', 'Shipping tax discount'],
  ['tdsDeducted', 'TDS deducted'],
  ['tcsCollected', 'TCS collected'],
];

/**
 * @param {object|null} totals  finance dashboard totals for the window
 * @returns {{ amazonFees, amazonFeesBreakdown, refundsPromos, refundsPromosBreakdown,
 *            additionalFees, additionalFeesBreakdown, reimbursements, perAsinExpenses }}
 */
export function computeMoneySlices(totals) {
  const t = totals || null;
  if (!t) {
    return { amazonFees: 0, amazonFeesBreakdown: [], refundsPromos: 0, refundsPromosBreakdown: [], additionalFees: 0, additionalFeesBreakdown: [], reimbursements: 0, perAsinExpenses: 0 };
  }
  const lines = (defs, sign = 1) => defs.map(([f, label]) => ({ label, amount: sign * a(t[f]) })).filter((l) => Math.abs(l.amount) > 0.005);

  const amazonFeesBreakdown = lines(AMAZON_FEE_LINES);
  const amazonFees = amazonFeesBreakdown.reduce((s, l) => s + l.amount, 0);

  const refundsPromosBreakdown = [...lines(REFUND_COST_LINES), ...lines(REFUND_CREDIT_LINES, -1)];
  const refundsPromos = refundsPromosBreakdown.reduce((s, l) => s + l.amount, 0);

  // Uncategorised Amazon fees: the TOTAL the profit uses; itemised lines are shown, and any part Amazon
  // did not itemise is added by the popup as "Other (not itemised)".
  const otherTotal = a(t.otherExpenses);
  const otherItems = (t.otherExpensesBreakdown || [])
    .filter((i) => Math.abs(Number(i?.amount) || 0) > 0.01)
    .map((i) => ({ label: i.category, amount: a(i.amount) }));
  const taxLines = lines(TAX_LINES);
  const additionalFees = otherTotal + taxLines.reduce((s, l) => s + l.amount, 0);
  const additionalFeesBreakdown = [...taxLines, ...otherItems];

  const reimbursements = a(t.fbaInventoryReimbursement);
  return {
    amazonFees: round(amazonFees),
    amazonFeesBreakdown,
    refundsPromos: round(refundsPromos),
    refundsPromosBreakdown,
    additionalFees: round(additionalFees),
    additionalFeesBreakdown,
    reimbursements: round(reimbursements),
    // The per-product expenses of the Gross Profit formula, as the sum of these three slices.
    perAsinExpenses: amazonFees + refundsPromos + additionalFees,
  };
}
