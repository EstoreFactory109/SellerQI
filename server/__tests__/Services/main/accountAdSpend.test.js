/**
 * Account-level ad spend in the full Analyse pipeline: PPCMetrics (all ad types, the cards' 30
 * settled days) first, the product-wise sum (SP+SD, newest batch) only as the fallback — so this path
 * and the light Dashboard stop disagreeing.
 */
const PPCMetrics = require('../../../models/amazon-ads/PPCMetricsModel.js');
const { AnalyseService } = require('../../../Services/main/Analyse.js');

afterEach(() => jest.restoreAllMocks());

const rollup = (found, totalSpend) => ({ found, summary: { totalSpend } });

test('uses PPCMetrics spend (every ad type) over the product-wise sum', async () => {
    const spy = jest.spyOn(PPCMetrics, 'rollupLastDays').mockResolvedValue(rollup(true, 1277.304));
    expect(await AnalyseService.resolveAccountAdSpend('507f1f77bcf86cd799439011', 'US', 'NA', 596.17)).toBe(1277.3);
    expect(spy).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'US', 'NA', 30);
});

test.each([
    ['PPCMetrics has nothing', rollup(false, 0)],
    ['PPCMetrics reads zero spend', rollup(true, 0)],
    ['PPCMetrics has no summary', { found: true }],
    ['PPCMetrics returns junk', rollup(true, 'n/a')],
])('falls back to the product-wise sum when %s', async (_name, value) => {
    jest.spyOn(PPCMetrics, 'rollupLastDays').mockResolvedValue(value);
    expect(await AnalyseService.resolveAccountAdSpend('u1', 'US', 'NA', 596.17)).toBe(596.17);
});

test('falls back (and does not throw) when PPCMetrics fails', async () => {
    jest.spyOn(PPCMetrics, 'rollupLastDays').mockRejectedValue(new Error('db down'));
    expect(await AnalyseService.resolveAccountAdSpend('u1', 'US', 'NA', 12.5)).toBe(12.5);
});
