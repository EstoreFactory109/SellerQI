import { describe, it, expect } from 'vitest';
import { AD_BASE, AD_TAX, FEE_TAX, isAdBillingExcluded, withoutAdBilling, overheadExpenseItems, overheadLabel, chooseAdCost } from '../../utils/adBilling.js';

const row = (category, amount, isRevenue = false) => ({ category, amount, isRevenue });
const STORAGE = row('FBA Storage Fee', -290.97);
const BASE = row(AD_BASE, -6190.94);
const TAX = row(AD_TAX, -581.51);

describe('ad invoices in overhead', () => {
  it('the ad charge is left out once the ad cost is known (spend or Ads data), kept when there is none', () => {
    expect(isAdBillingExcluded(BASE, { adSpend: 5377 })).toBe(true);
    expect(isAdBillingExcluded(BASE, { adSpend: 0, adsDataPresent: true })).toBe(true);
    expect(isAdBillingExcluded(BASE, { adSpend: 0, adsDataPresent: false })).toBe(false);
  });
  it('the tax on it is a cost in the US only', () => {
    expect(isAdBillingExcluded(TAX, { country: 'US' })).toBe(false);
    for (const c of ['UK', 'IN', 'AU', 'DE', 'CA', undefined]) expect(isAdBillingExcluded(TAX, { country: c })).toBe(true);
  });
  it('overheadExpenseItems drops money movements and ad charge, keeps real costs', () => {
    const rows = [STORAGE, BASE, TAX, row('Disbursement', -9000), row('Seller Reward', 20, true)];
    expect(overheadExpenseItems(rows, { adSpend: 5377, country: 'US' })).toEqual([STORAGE, TAX]);
    expect(overheadExpenseItems(rows, { adSpend: 5377, country: 'UK' })).toEqual([STORAGE]);
    expect(withoutAdBilling(rows, { adSpend: 0, adsDataPresent: false, country: 'US' })).toEqual(rows);
  });
});

describe('fee tax and the ad-cost choice (mirror of the server)', () => {
  it('tax on Amazon fees: a cost in the US only', () => {
    expect(isAdBillingExcluded(row(FEE_TAX, -10), { country: 'US' })).toBe(false);
    expect(isAdBillingExcluded(row(FEE_TAX, -10), { country: 'IN' })).toBe(true);
  });
  it('chooses one ad cost', () => {
    expect(chooseAdCost({ apiSpend: 5, adsDataPresent: true, perProductSpend: 9, overhead: [BASE] }).source).toBe('ads_api');
    expect(chooseAdCost({ perProductSpend: 9000, overhead: [BASE] })).toMatchObject({ adSpend: 9000, source: 'per_product' });
    expect(chooseAdCost({ perProductSpend: 100, overhead: [BASE] })).toMatchObject({ adSpend: 0, adsDataPresent: false, source: 'invoices' });
  });
});

describe('overheadLabel', () => {
  it('readable names; bare Amazon words say what they are not', () => {
    expect(overheadLabel('FBA Storage Fee')).toBe('FBA Storage Fee');
    expect(overheadLabel(AD_BASE)).toBe('Amazon Ads billing');
    expect(overheadLabel(AD_TAX)).toBe('Tax on advertising');
    expect(overheadLabel('BaseTax')).toBe('Other Amazon charge (BaseTax)');
    expect(overheadLabel('Tax')).toBe('Tax on Amazon fees');
    expect(overheadLabel(null)).toBe('Other Amazon charge');
  });
});
