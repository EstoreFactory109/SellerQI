/**
 * Amazon Ads invoices in profit. The ad charge (Advertising / PPC) is the same cost the Ads API
 * reports as spend, so it is left out of overhead when that spend is known; where there is no ad
 * data at all it stays an expense. The tax on the invoice (Advertising Tax) is not in the Ads API
 * spend: a cost in the US, left out where VAT/GST is reclaimed. No guessing from amounts.
 */
const {
  AD_BASE, AD_TAX, FEE_TAX, taxIsCost, adCostCountedElsewhere, isAdBillingExcluded, withoutAdBilling, adBillingLabel, chooseAdCost,
} = require('../../shared/adBilling.js');
const {
  computeDisplayTotalExpenses, computeDashboardPieSlices, computeDailyGrossProfit,
} = require('../../shared/financeCalculations.js');

const row = (category, amount, isRevenue = false) => ({ category, amount, isRevenue });
const STORAGE = row('FBA Storage Fee', -300);
const BASE = row(AD_BASE, -6190.94);
const TAX = row(AD_TAX, -581.51);
const TOTALS = { productSales: 30000 };

describe('rules', () => {
  test('the ad charge is left out once the ad cost is known elsewhere — by spend or by Ads data', () => {
    expect(isAdBillingExcluded(BASE, { adSpend: 5377.87 })).toBe(true);
    expect(isAdBillingExcluded(BASE, { adSpend: 0, adsDataPresent: true })).toBe(true); // billed earlier spend, none this window
    expect(adCostCountedElsewhere({})).toBe(false);
  });
  test('with no ad data at all the invoice is the only ad cost there is: it stays', () => {
    expect(isAdBillingExcluded(BASE, { adSpend: 0, adsDataPresent: false })).toBe(false);
  });
  test('ad tax is a cost only in the US', () => {
    expect(isAdBillingExcluded(TAX, { country: 'US' })).toBe(false);
    for (const c of ['UK', 'GB', 'DE', 'IN', 'AU', 'CA', 'MX', undefined]) expect(isAdBillingExcluded(TAX, { country: c })).toBe(true);
    expect(isAdBillingExcluded(TAX, { country: 'us' })).toBe(false);
  });
  test('other rows and revenue rows are never touched', () => {
    expect(isAdBillingExcluded(STORAGE, { adSpend: 1000, country: 'UK' })).toBe(false);
    expect(isAdBillingExcluded(row(AD_BASE, 50, true), { adSpend: 1000 })).toBe(false);
    expect(withoutAdBilling([STORAGE, BASE, TAX], { adSpend: 1000, country: 'US' })).toEqual([STORAGE, TAX]);
    expect(withoutAdBilling([STORAGE, BASE, TAX], { adSpend: 1000, country: 'UK' })).toEqual([STORAGE]);
  });
  test('labels', () => {
    expect(adBillingLabel(AD_BASE)).toBe('Amazon Ads billing');
    expect(adBillingLabel(AD_TAX)).toBe('Tax on advertising');
    expect(adBillingLabel('FBA Storage Fee')).toBeNull();
  });
});

describe('tax on Amazon fees follows the same rule as tax on ads', () => {
  test('a cost in the US, left out where VAT/GST is reclaimed', () => {
    const feeTax = row(FEE_TAX, -120);
    expect(isAdBillingExcluded(feeTax, { country: 'US' })).toBe(false);
    for (const c of ['IN', 'UK', 'AU', 'DE']) expect(isAdBillingExcluded(feeTax, { country: c })).toBe(true);
    expect(adBillingLabel(FEE_TAX)).toBe('Tax on Amazon fees');
  });
});

describe("the seller's own VAT/GST choice wins over the country default", () => {
  test('taxIsCost', () => {
    expect(taxIsCost({ country: 'US' })).toBe(true);
    expect(taxIsCost({ country: 'UK' })).toBe(false);
    expect(taxIsCost({ country: 'UK', reclaimsVat: false })).toBe(true); // not VAT registered: a cost
    expect(taxIsCost({ country: 'US', reclaimsVat: true })).toBe(false);
    expect(taxIsCost({ country: 'IN', reclaimsVat: null })).toBe(false);
  });
  test('it decides both ad tax and fee tax', () => {
    for (const cat of [AD_TAX, FEE_TAX]) {
      expect(isAdBillingExcluded(row(cat, -10), { country: 'UK', reclaimsVat: false })).toBe(false);
      expect(isAdBillingExcluded(row(cat, -10), { country: 'US', reclaimsVat: true })).toBe(true);
    }
  });
});

describe('chooseAdCost: one ad cost, never two that overlap', () => {
  const inv = (amount) => [row(AD_BASE, -amount)];
  test('Ads API data wins whenever there is any (invoices left out)', () => {
    expect(chooseAdCost({ apiSpend: 500, adsDataPresent: true, perProductSpend: 300, overhead: inv(900) })).toEqual({ adSpend: 500, adsDataPresent: true, source: 'ads_api' });
    expect(chooseAdCost({ apiSpend: 0, adsDataPresent: true, overhead: inv(900) })).toMatchObject({ adSpend: 0, adsDataPresent: true, source: 'ads_api' });
  });
  test('no Ads API data: the larger of per-product spend and invoices', () => {
    expect(chooseAdCost({ perProductSpend: 300, overhead: inv(200) })).toEqual({ adSpend: 300, adsDataPresent: true, source: 'per_product' });
    expect(chooseAdCost({ perProductSpend: 300, overhead: inv(900) })).toEqual({ adSpend: 0, adsDataPresent: false, source: 'invoices' });
    expect(chooseAdCost({ perProductSpend: 0, overhead: inv(50) })).toMatchObject({ source: 'invoices' });
    expect(chooseAdCost({})).toEqual({ adSpend: 0, adsDataPresent: false, source: 'none' });
  });
  test('whatever is chosen, ad cost is counted once in the expenses', () => {
    for (const [perProduct, invoice] of [[300, 200], [300, 900]]) {
      const overhead = [STORAGE, row(AD_BASE, -invoice)];
      const c = chooseAdCost({ perProductSpend: perProduct, overhead });
      const expenses = computeDisplayTotalExpenses(TOTALS, overhead, c.adSpend, { country: 'US', adsDataPresent: c.adsDataPresent });
      expect(expenses).toBeCloseTo(300 + Math.max(perProduct, invoice), 2);
    }
  });
});

describe('profit counts advertising once', () => {
  test('US with Ads data: storage + ad tax + the ad spend; the invoice charge is not added again', () => {
    const expenses = computeDisplayTotalExpenses(TOTALS, [STORAGE, BASE, TAX], 5377.87, { country: 'US', adsDataPresent: true });
    expect(expenses).toBeCloseTo(300 + 581.51 + 5377.87, 2);
  });
  test('UK with Ads data: the VAT on the invoice is not a cost either', () => {
    const expenses = computeDisplayTotalExpenses(TOTALS, [STORAGE, BASE, TAX], 5377.87, { country: 'UK', adsDataPresent: true });
    expect(expenses).toBeCloseTo(300 + 5377.87, 2);
  });
  test('an account with no ad data: the billed charge stays (US keeps the tax too)', () => {
    const expenses = computeDisplayTotalExpenses(TOTALS, [STORAGE, BASE, TAX], 0, { country: 'US', adsDataPresent: false });
    expect(expenses).toBeCloseTo(300 + 6190.94 + 581.51, 2);
  });
  test('callers that pass no context behave as before for everything but ad invoices', () => {
    expect(computeDisplayTotalExpenses(TOTALS, [STORAGE], 100)).toBeCloseTo(400, 2);
  });
  test('pie slices and gross profit agree', () => {
    const s = computeDashboardPieSlices(TOTALS, [STORAGE, BASE, TAX], 0, 5377.87, { country: 'US', adsDataPresent: true });
    expect(s.overhead).toBeCloseTo(300 + 581.51, 2);
    expect(s.ppcSpend).toBeCloseTo(5377.87, 2);
    expect(s.grossProfitRaw).toBeCloseTo(30000 - 300 - 581.51 - 5377.87, 2);
  });
  test('the daily series adds up to the headline with the same rules', () => {
    const skuRows = [{ date: '2026-11-01', asin: 'A', units: 1, productSales: 600 }, { date: '2026-11-02', asin: 'A', units: 1, productSales: 400 }];
    const overheadRows = [
      { date: '2026-11-01', category: 'FBA Storage Fee', isRevenue: false, amount: -20 },
      { date: '2026-11-02', category: AD_BASE, isRevenue: false, amount: -494.61 },
      { date: '2026-11-02', category: AD_TAX, isRevenue: false, amount: -52.18 },
    ];
    const adSpendByDate = { '2026-11-01': 300, '2026-11-02': 290 };
    for (const country of ['US', 'UK']) {
      const daily = computeDailyGrossProfit({ skuRows, overheadRows, adSpendByDate, cogsByAsin: {}, country, adsDataPresent: true });
      const headline = computeDashboardPieSlices({ productSales: 1000 }, overheadRows.map(({ date, ...r }) => r), 0, 590, { country, adsDataPresent: true }).grossProfitRaw;
      expect(daily.reduce((s, d) => s + d.profit, 0)).toBeCloseTo(headline, 2);
    }
    // US: the tax is a cost; UK: it is not
    const us = computeDailyGrossProfit({ skuRows, overheadRows, adSpendByDate, cogsByAsin: {}, country: 'US', adsDataPresent: true }).reduce((s, d) => s + d.profit, 0);
    const uk = computeDailyGrossProfit({ skuRows, overheadRows, adSpendByDate, cogsByAsin: {}, country: 'UK', adsDataPresent: true }).reduce((s, d) => s + d.profit, 0);
    expect(uk - us).toBeCloseTo(52.18, 2);
  });
});
