/**
 * IssueSummary.getIssueSummary is the one door every reader uses (Dashboard, QMate, PPC analysis...).
 * The issue totals it returns are the live open-task counts, so they match the Tasks page.
 */
jest.mock('../../Services/Calculations/TaskCounts.js', () => ({
    getOpenTaskCounts: jest.fn(),
    fieldsFromCounts: jest.requireActual('../../Services/Calculations/TaskCounts.js').fieldsFromCounts,
}));
const { getOpenTaskCounts } = require('../../Services/Calculations/TaskCounts.js');
const IssueSummary = require('../../models/system/IssueSummaryModel.js');

const STORED = { totalIssues: 179, totalRankingErrors: 65, totalConversionErrors: 25, totalInventoryErrors: 8, totalSponsoredAdsErrors: 79,
    totalProfitabilityErrors: 1, totalAccountErrors: 1, totalActiveProducts: 28, numberOfProductsWithIssues: 24 };
const read = (doc) => IssueSummary.getIssueSummary.call({ findOne: () => ({ lean: async () => doc }) }, 'u1', 'US', 'NA');
const COUNTS = { total: 198, ranking: 48, conversion: 26, inventory: 37, profitability: 3, sponsoredAds: 83, account: 1, hasTasks: true };

it('returns the open-task counts instead of the stored per-check totals', async () => {
    getOpenTaskCounts.mockResolvedValue(COUNTS);
    const s = await read({ ...STORED });
    expect(s).toMatchObject({ totalIssues: 198, totalRankingErrors: 48, totalInventoryErrors: 37, totalSponsoredAdsErrors: 83 });
});

it('keeps every other stored field (active products, products with issues)', async () => {
    getOpenTaskCounts.mockResolvedValue(COUNTS);
    expect(await read({ ...STORED })).toMatchObject({ totalActiveProducts: 28, numberOfProductsWithIssues: 24 });
});

it('keeps the stored numbers for a marketplace with no tasks yet', async () => {
    getOpenTaskCounts.mockResolvedValue({ ...COUNTS, total: 0, hasTasks: false });
    expect((await read({ ...STORED })).totalIssues).toBe(179);
});

it('keeps the stored numbers when the counts cannot be read', async () => {
    getOpenTaskCounts.mockResolvedValue(null);
    expect((await read({ ...STORED })).totalIssues).toBe(179);
});

it('returns null when there is no summary', async () => {
    getOpenTaskCounts.mockResolvedValue(COUNTS);
    expect(await read(null)).toBeNull();
});
