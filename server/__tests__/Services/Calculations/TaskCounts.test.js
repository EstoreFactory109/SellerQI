/**
 * "Total issues" is the number of OPEN tasks (the Tasks page's list), by the six categories.
 */
const mongoose = require('mongoose');
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
jest.mock('../../../models/MCP/TaskItemModel.js', () => ({
    OPEN_STATUSES: ['pending', 'in_progress'],
    scopeFilter: (userId, country, region) => ({ userId, country, region }),
    aggregate: jest.fn(),
    distinct: jest.fn(),
}));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({
    findOne: jest.fn(),
}));
const TaskItem = require('../../../models/MCP/TaskItemModel.js');
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const { countsFromRows, getOpenTaskCounts, fieldsFromCounts, countProductsWithIssues } = require('../../../Services/Calculations/TaskCounts.js');

const connected = (state) => Object.defineProperty(mongoose.connection, 'readyState', { get: () => state, configurable: true });
afterEach(() => { delete mongoose.connection.readyState; });

describe('countsFromRows', () => {
    it('sums the open tasks per category into a total', () => {
        const c = countsFromRows([
            { _id: 'ranking', all: 60, open: 48 }, { _id: 'conversion', all: 30, open: 26 }, { _id: 'inventory', all: 50, open: 37 },
            { _id: 'sponsoredAds', all: 90, open: 83 }, { _id: 'profitability', all: 4, open: 3 }, { _id: 'account', all: 2, open: 1 },
        ]);
        expect(c).toMatchObject({ ranking: 48, conversion: 26, inventory: 37, sponsoredAds: 83, profitability: 3, account: 1, total: 198, hasTasks: true });
    });
    it('resolved-only history still means the marketplace has tasks (zero open)', () => {
        expect(countsFromRows([{ _id: 'ranking', all: 5, open: 0 }])).toMatchObject({ total: 0, hasTasks: true });
    });
    it('no rows = no tasks', () => {
        expect(countsFromRows([])).toMatchObject({ total: 0, hasTasks: false });
        expect(countsFromRows(undefined)).toMatchObject({ total: 0, hasTasks: false });
    });
    it('ignores an unknown category', () => {
        expect(countsFromRows([{ _id: 'mystery', all: 3, open: 3 }]).total).toBe(0);
    });
});

describe('getOpenTaskCounts', () => {
    it('is null without a database connection (callers keep their own numbers)', async () => {
        connected(0);
        expect(await getOpenTaskCounts('507f1f77bcf86cd799439011', 'US', 'NA')).toBeNull();
        expect(TaskItem.aggregate).not.toHaveBeenCalled();
    });
    it('counts open tasks for the marketplace', async () => {
        connected(1);
        TaskItem.aggregate.mockResolvedValue([{ _id: 'inventory', all: 5, open: 4 }]);
        TaskItem.distinct.mockResolvedValue(['B0AAA', 'b0aaa', 'ACCOUNT', '123456789']);
        Seller.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ sellerAccount: [
            { country: 'CA', region: 'NA', products: [{ asin: 'B0AAA' }] },
            { country: 'US', region: 'NA', products: [{ asin: 'B0AAA' }, { asin: 'B0BBB' }] },
        ] }) }) });
        expect(await getOpenTaskCounts('507f1f77bcf86cd799439011', 'US', 'NA')).toMatchObject({ inventory: 4, total: 4, hasTasks: true, productsWithIssues: 1 });
        const pipeline = TaskItem.aggregate.mock.calls[0][0];
        expect(pipeline[0].$match).toMatchObject({ country: 'US', region: 'NA' });
    });
    it('is null when the query fails', async () => {
        connected(1);
        TaskItem.aggregate.mockRejectedValue(new Error('boom'));
        expect(await getOpenTaskCounts('507f1f77bcf86cd799439011', 'US', 'NA')).toBeNull();
    });
});

describe('fieldsFromCounts', () => {
    const c = { total: 198, ranking: 48, conversion: 26, inventory: 37, profitability: 3, sponsoredAds: 83, account: 1 };
    it('fills the dashboard fields', () => {
        expect(fieldsFromCounts(c).dashboard).toEqual({
            TotalRankingerrors: 48, totalErrorInConversion: 26, totalInventoryErrors: 37,
            totalProfitabilityErrors: 3, totalSponsoredAdsErrors: 83, totalErrorInAccount: 1,
        });
    });
    it('fills the issue summary fields, total included', () => {
        expect(fieldsFromCounts(c).summary).toMatchObject({ totalIssues: 198, totalRankingErrors: 48, totalAccountErrors: 1 });
    });
});

describe('countProductsWithIssues', () => {
    it('counts distinct catalogue products with an open task, ignoring case and non-product ids', () => {
        expect(countProductsWithIssues(['B0AAA', 'b0aaa', ' B0BBB ', 'ACCOUNT', 'ORDER:1', '21130285011292', 'B0ZZZ'], ['B0AAA', 'B0BBB', 'B0CCC'])).toBe(2);
    });
    it('is 0 with no tasks or no catalogue', () => {
        expect(countProductsWithIssues([], ['B0AAA'])).toBe(0);
        expect(countProductsWithIssues(['B0AAA'], [])).toBe(0);
        expect(countProductsWithIssues(undefined, undefined)).toBe(0);
    });
});

describe('products-with-issues in the legacy field names', () => {
    const c = { total: 5, ranking: 5, conversion: 0, inventory: 0, profitability: 0, sponsoredAds: 0, account: 0 };
    it('is included when computed and left out when not (the stored value stays)', () => {
        expect(fieldsFromCounts({ ...c, productsWithIssues: 28 }).summary.numberOfProductsWithIssues).toBe(28);
        expect(fieldsFromCounts({ ...c, productsWithIssues: 28 }).dashboard.numberOfProductsWithIssues).toBe(28);
        expect('numberOfProductsWithIssues' in fieldsFromCounts(c).summary).toBe(false);
    });
});
