/**
 * The SP-only date-wise source (GetDateWiseSpendsKeywords) used to prefer 14-day sales "to match
 * Seller Central", which made its charts disagree with the Dashboard cards (PPCMetrics, 7-day) and —
 * per Bid-Bison's console check — overstated SP sales by ~10% for sellers. It now reads the 7-day
 * figure everywhere. Pinned: 7-day wins even when it is "0"; 14-day is only the fallback for old
 * documents with no `sales7d`; the daily chart and the campaign totals both use it.
 */
const { spSalesSevenDay } = require('../../../Services/Calculations/AdsSignals.js');
const { calculateDateWiseTotalCosts, calculateCampaignWiseTotalSalesAndCost } = require('../../../Services/Calculations/DashboardCalculation.js');

describe('spSalesSevenDay', () => {
    test('uses the 7-day figure, ignoring the 14-day one', () => {
        expect(spSalesSevenDay({ sales7d: '725.99', sales14d: '806.98' })).toBe(725.99);
        expect(spSalesSevenDay({ sales7d: 62, sales14d: 124 })).toBe(62);
    });

    test('a 7-day figure of 0 is a real zero, not a cue to fall back to the 14-day figure', () => {
        expect(spSalesSevenDay({ sales7d: '0', sales14d: '80.99' })).toBe(0);
        expect(spSalesSevenDay({ sales7d: 0, sales14d: 80.99 })).toBe(0);
    });

    test('falls back to the 14-day figure only when the record has no 7-day field at all', () => {
        expect(spSalesSevenDay({ sales14d: '80.99' })).toBe(80.99);
        expect(spSalesSevenDay({ sales7d: null, sales14d: '12' })).toBe(12);
        expect(spSalesSevenDay({ sales7d: '', sales14d: '12' })).toBe(12);
    });

    test('junk and empty records are 0, never NaN', () => {
        expect(spSalesSevenDay({})).toBe(0);
        expect(spSalesSevenDay(null)).toBe(0);
        expect(spSalesSevenDay({ sales7d: 'n/a', sales14d: 'n/a' })).toBe(0);
    });
});

describe('the date-wise ad chart and the campaign totals use 7-day sales', () => {
    const rows = [
        { date: '2026-11-11', campaignId: 'c1', campaignName: 'Auto', cost: '10', sales7d: '0', sales14d: '80.99' },
        { date: '2026-11-13', campaignId: 'c1', campaignName: 'Auto', cost: '5', sales7d: '146', sales14d: '146' },
        { date: '2026-11-13', campaignId: 'c2', campaignName: 'Exact', cost: '2', sales7d: '62', sales14d: '124' },
    ];

    test('calculateDateWiseTotalCosts', () => {
        const byDate = Object.fromEntries(calculateDateWiseTotalCosts(rows).map((r) => [r.date, r]));
        expect(byDate['2026-11-11'].sales).toBe(0);       // 14-day would have said 80.99
        expect(byDate['2026-11-13'].sales).toBe(208);     // 146 + 62 (14-day would have said 270)
        expect(byDate['2026-11-13'].totalCost).toBe(7);
    });

    test('calculateCampaignWiseTotalSalesAndCost', () => {
        const byId = Object.fromEntries(calculateCampaignWiseTotalSalesAndCost(rows).map((r) => [r.campaignId, r]));
        expect(byId.c1.totalSales).toBe(146);   // 14-day would have said 226.99
        expect(byId.c2.totalSales).toBe(62);    // 14-day would have said 124
        expect(byId.c1.totalSpend).toBe(15);
    });
});
