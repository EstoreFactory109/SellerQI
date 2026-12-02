/**
 * Wasted Ad Spend for a window with no ads data is 0 — not "no total". The Dashboard shows a
 * fallback (another window's figure) when the total is absent, so a picked range without ads data
 * must answer 0.
 */
jest.mock('../../../models/amazon-ads/adsKeywordsPerformanceModel', () => ({
    exists: async () => null,
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }),
    aggregate: async () => [],
}));
jest.mock('../../../utils/Logger', () => ({ info: () => {}, warn: () => {}, error: () => {} }));

const { getWastedSpendKeywords } = require('../../../Services/Calculations/PPCCampaignAnalysisService.js');

describe('getWastedSpendKeywords for a window with no ads data', () => {
    it('answers totalWastedSpend 0 with an empty page', async () => {
        const out = await getWastedSpendKeywords('507f1f77bcf86cd799439011', 'US', 'NA', 1, 1, '2026-05-01', '2026-05-07');
        expect(out.totalWastedSpend).toBe(0);
        expect(out.data).toEqual([]);
        expect(out.pagination.totalItems ?? out.pagination.total ?? 0).toBe(0);
    });
});
