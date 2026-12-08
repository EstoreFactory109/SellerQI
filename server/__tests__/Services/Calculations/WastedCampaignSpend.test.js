/**
 * The Wasted Ad Spend card: spend in campaigns with no purchases in the dates picked, across
 * every ad type, as the Amazon Ads console shows it.
 *
 * It used to sum only Sponsored Products keyword rows older than 7 days with 10+ clicks, so a
 * recent range always read "$0.00, 100% working" (Buoy Up, 1-6 Dec: $0 shown, $57.01 in the
 * console; Kulture: $0 shown, SB video campaigns with no purchases left out).
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const { summariseWastedCampaigns } = require('../../../Services/Calculations/PPCCampaignAnalysisService.js');

const day = (metricDate, campaignSummaries) => ({ metricDate, campaignSummaries });
const c = (campaignId, campaignName, spend, purchases = 0, sales = 0, clicks = 1) => ({ campaignId, campaignName, spend, purchases, sales, clicks });

describe('summariseWastedCampaigns', () => {
    it('sums each campaign over all the days; a purchase on any day clears it', () => {
        const docs = [
            day('2026-12-01', { sponsoredProducts: [c(1, 'Quarter Zip', 20), c(2, 'Seller', 30, 1, 60)] }),
            day('2026-12-02', { sponsoredProducts: [c(1, 'Quarter Zip', 13.55), c(2, 'Seller', 39.36)] }),
            day('2026-12-03', { sponsoredProducts: [c(3, 'Late sale', 5), c(1, 'Quarter Zip', 0)] }),
            day('2026-12-04', { sponsoredProducts: [c(3, 'Late sale', 2, 1, 19)] }),
        ];
        const r = summariseWastedCampaigns(docs, null);
        expect(r.totalWastedSpend).toBe(33.55);
        expect(r.wastedCampaignCount).toBe(1);
        expect(r.campaigns).toEqual([{ campaignId: 1, campaignName: 'Quarter Zip', type: 'SP', spend: 33.55, clicks: 3 }]);
        expect(r.adSpend).toBe(109.91);
        expect(r.daysWithData).toBe(4);
        expect(r.noData).toBe(false);
    });

    it('counts Sponsored Brands and Display campaigns, not only keywords', () => {
        const docs = [day('2026-12-02', {
            sponsoredProducts: [c(1, 'SP Video', 4.25)],
            sponsoredBrands: [c(2, 'Get VersED - SB - Video', 8.04), c(3, 'Bible Kids Games - SB - Video', 7.13)],
            sponsoredDisplay: [c(4, 'All View and Purchase SD', 11.53)],
        })];
        const r = summariseWastedCampaigns(docs, null);
        expect(r.totalWastedSpend).toBe(30.95);
        expect(r.campaigns.map((x) => x.type)).toEqual(['SD', 'SB', 'SB', 'SP']);
    });

    it('a campaign id shared across ad types is two campaigns', () => {
        const docs = [day('2026-12-02', { sponsoredProducts: [c(7, 'A', 5, 1, 10)], sponsoredBrands: [c(7, 'B', 3)] })];
        expect(summariseWastedCampaigns(docs, null).totalWastedSpend).toBe(3);
    });

    it('splits out the spend from the last 7 days (purchases can still be credited)', () => {
        const docs = [
            day('2026-11-20', { sponsoredProducts: [c(1, 'A', 10)] }),
            day('2026-12-02', { sponsoredProducts: [c(1, 'A', 4)] }),
        ];
        const r = summariseWastedCampaigns(docs, '2026-12-01');
        expect(r.totalWastedSpend).toBe(14);
        expect(r.recentWastedSpend).toBe(4);
    });

    it('no ads day in the range: noData, so the card never claims "nothing wasted"', () => {
        const r = summariseWastedCampaigns([], '2026-12-01');
        expect(r).toMatchObject({ noData: true, totalWastedSpend: 0, daysWithData: 0, campaigns: [] });
    });

    it('a day with ad data but no campaign that wasted money is judged, not noData', () => {
        const r = summariseWastedCampaigns([day('2026-12-02', { sponsoredProducts: [c(1, 'A', 5, 2, 40)] })], null);
        expect(r).toMatchObject({ noData: false, totalWastedSpend: 0, adSpend: 5 });
    });
});
