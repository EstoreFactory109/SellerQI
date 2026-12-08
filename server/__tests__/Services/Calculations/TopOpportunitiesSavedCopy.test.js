/**
 * "What to fix first" reads the daily job's saved copy (milliseconds at any account size) instead
 * of walking every open task twice on each Dashboard load (14-16 s on big accounts).
 *
 *  - the daily job saves the list exactly as the page shows it (priced, ordered, plain wording);
 *  - a current copy no task has changed since is served as it is;
 *  - a task change (or an old-format copy) makes a small account build live and save the result,
 *    and a large account keep its copy on screen while one background rebuild saves a fresh one.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const mockGroups = jest.fn();
const mockRollup = jest.fn();
jest.mock('../../../Services/Calculations/TaskOpportunityGroupsService.js', () => ({
    getTaskOpportunityGroups: (...a) => mockGroups(...a),
    getTopProductsToFix: (...a) => mockRollup(...a),
    openTasksFilter: () => ({}),
}));
const mockCount = jest.fn();
jest.mock('../../../models/MCP/TaskItemModel.js', () => ({ countDocuments: (...a) => mockCount(...a) }));
const mockClearCaches = jest.fn();
jest.mock('../../../middlewares/redisCache.js', () => ({ clearTaskViewCaches: (...a) => mockClearCaches(...a) }));
const mockGetForAccount = jest.fn();
const mockUpsert = jest.fn();
jest.mock('../../../models/system/TopOpportunitiesModel.js', () => ({
    getForAccount: (...a) => mockGetForAccount(...a),
    upsertForAccount: (...a) => mockUpsert(...a),
}));

delete process.env.OPENAPI_KEY; // the AI step falls back to the deterministic picks

const TopOpportunitiesService = require('../../../Services/AI/TopOpportunitiesService.js');
const { getTopOpportunitiesForMarketplace, LIVE_MAX_TASKS } = require('../../../Services/Calculations/TopOpportunitiesResolver.js');
const { resetBackgroundState } = require('../../../Services/Calculations/TaskViewsFreshness.js');

const flush = () => new Promise((r) => setImmediate(r));
const group = (id, totalAmount, count = 1) => ({ id, category: 'inventory', issueType: id, title: `Title ${id}`, totalAmount, count, confidence: 'measured', action: `Fix ${id}` });
const LIVE_GROUPS = [group('big', 379, 3), group('mid', 255, 2), group('small', 12)];
const RANKED = { success: true, groups: LIVE_GROUPS, tasksConsidered: 6, totalRecoverableAmount: 646 };
const ROLLUP = { success: true, potentialProfitImpact: 600, lostSalesAtRisk: 40, oneTimeRecoverable: 25, capitalTiedUp: 900 };

const SAVED = {
    copyVersion: 2,
    issuesConsidered: 30000,
    generatedAt: new Date('2026-12-08T02:00:00Z'),
    currencyCode: 'USD',
    opportunities: [{ candidateId: 'big', rank: 1, amount: 379, count: 3, why: 'saved' }],
    potentialProfitImpact: 600,
};

beforeEach(() => {
    resetBackgroundState();
    mockGroups.mockReset().mockResolvedValue(RANKED);
    mockRollup.mockReset().mockResolvedValue(ROLLUP);
    mockCount.mockReset().mockResolvedValue(50);
    mockGetForAccount.mockReset().mockResolvedValue(null);
    mockUpsert.mockReset().mockImplementation(async (u, c, r, payload) => payload);
    mockClearCaches.mockReset().mockResolvedValue();
});
afterEach(flush);

describe('the daily job saves the list as the page shows it', () => {
    it('cards priced, in live order (biggest first), plain wording, current format, stamped with the start time', async () => {
        const before = Date.now();
        const result = await TopOpportunitiesService.calculateAndStoreTopOpportunities('u', 'US', 'NA', 'schedule', { minIntervalHours: 0 });
        expect(result.success).toBe(true);
        const payload = mockUpsert.mock.calls[0][3];
        expect(payload.opportunities.map((o) => [o.candidateId, o.rank, o.amount])).toEqual([['big', 1, 379], ['mid', 2, 255], ['small', 3, 12]]);
        expect(payload.opportunities[0].why).toMatch(/3 item\(s\) affected, with about .*379/);
        expect(payload.copyVersion).toBe(TopOpportunitiesService.COPY_VERSION);
        expect(payload.generatedAt.getTime()).toBeGreaterThanOrEqual(before - 5);
        expect(payload.generatedAt.getTime()).toBeLessThanOrEqual(Date.now());
        expect(payload).toMatchObject({ totalRecoverableAmount: 646, potentialProfitImpact: 600, lostSalesAtRisk: 40, oneTimeRecoverable: 25, capitalTiedUp: 900 });
    });

    it('an account with no open tasks still saves a current-format copy with its figures', async () => {
        mockGroups.mockResolvedValue({ success: true, groups: [], tasksConsidered: 0, totalRecoverableAmount: 0 });
        await TopOpportunitiesService.calculateAndStoreTopOpportunities('u', 'US', 'NA', 'schedule', { minIntervalHours: 0 });
        expect(mockUpsert.mock.calls[0][3]).toMatchObject({ opportunities: [], copyVersion: 2, potentialProfitImpact: 600 });
    });
});

describe('getTopOpportunitiesForMarketplace', () => {
    it('serves a current copy no task has changed since, without touching the tasks', async () => {
        mockGetForAccount.mockResolvedValue({ ...SAVED, tasksChangedAt: new Date('2026-12-08T01:00:00Z') });
        const { data } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(data.opportunities).toEqual(SAVED.opportunities);
        expect(data.awaitingRefresh).toBeUndefined();
        await flush();
        expect(mockGroups).not.toHaveBeenCalled();
        expect(mockRollup).not.toHaveBeenCalled();
        expect(mockCount).not.toHaveBeenCalled();
        expect(mockUpsert).not.toHaveBeenCalled();
    });

    it('a large account whose copy a task change made out of date: copy now, one background rebuild saves a fresh one', async () => {
        mockGetForAccount.mockResolvedValue({ ...SAVED, tasksChangedAt: new Date('2026-12-08T09:30:00Z') });
        const { data } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(data.awaitingRefresh).toBe(true);
        expect(data.opportunities).toEqual(SAVED.opportunities);
        expect(mockGroups).not.toHaveBeenCalled(); // the page did not wait for the task walk
        await flush(); await flush();
        expect(mockGroups).toHaveBeenCalledTimes(1);
        expect(mockUpsert).toHaveBeenCalledTimes(1);
        const payload = mockUpsert.mock.calls[0][3];
        expect(payload.copyVersion).toBe(2);
        expect(payload.opportunities.map((o) => o.candidateId)).toEqual(['big', 'mid', 'small']);
        // A burst of loads starts one rebuild, not one each.
        await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        await flush(); await flush();
        expect(mockGroups).toHaveBeenCalledTimes(1);
    });

    it('a large account with an old-format copy is upgraded in the background the same way', async () => {
        mockGetForAccount.mockResolvedValue({ ...SAVED, copyVersion: undefined, issuesConsidered: LIVE_MAX_TASKS + 1 });
        const { data } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(data.awaitingRefresh).toBe(true);
        await flush(); await flush();
        expect(mockUpsert).toHaveBeenCalledTimes(1);
    });

    it('a small account whose copy is out of date is built live (today’s money) and the result saved', async () => {
        mockGetForAccount.mockResolvedValue({ ...SAVED, issuesConsidered: 40, tasksChangedAt: new Date('2026-12-08T09:30:00Z') });
        const { data } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(data.opportunities.map((o) => [o.candidateId, o.amount])).toEqual([['big', 379], ['mid', 255], ['small', 12]]);
        expect(data.totalRecoverableAmount).toBe(646);
        await flush();
        expect(mockGroups).toHaveBeenCalledTimes(1); // saved from the same build, not rebuilt
        expect(mockUpsert).toHaveBeenCalledTimes(1);
        expect(mockUpsert.mock.calls[0][3].copyVersion).toBe(2);
    });

    it('nothing saved yet: built live and saved', async () => {
        const { data, message } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(message).toMatch(/on the fly/);
        expect(data.opportunities).toHaveLength(3);
        await flush();
        expect(mockUpsert).toHaveBeenCalledTimes(1);
    });

    it('a large account with nothing saved answers at once (preparing) and builds its first copy in the background', async () => {
        mockCount.mockResolvedValue(91796);
        const { data } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(data).toMatchObject({ preparing: true, awaitingRefresh: true, opportunities: [], issuesConsidered: 91796 });
        expect(mockGroups).not.toHaveBeenCalled(); // the Dashboard did not wait 34 s
        await flush(); await flush(); await flush();
        expect(mockGroups).toHaveBeenCalledTimes(1);
        expect(mockUpsert).toHaveBeenCalledTimes(1);
        expect(mockUpsert.mock.calls[0][3].copyVersion).toBe(2);
        // Once saved, the cached answers (all-marketplaces view included) go.
        expect(mockClearCaches).toHaveBeenCalledWith('u', 'US', 'NA');
    });

    it('a failed rollup is shown flagged but never saved as current', async () => {
        mockGetForAccount.mockResolvedValue({ ...SAVED, issuesConsidered: 40, copyVersion: 1 });
        mockRollup.mockResolvedValue({ success: false });
        const { data } = await getTopOpportunitiesForMarketplace('u', 'US', 'NA');
        expect(data.headlineStale).toBe(true);
        await flush();
        expect(mockUpsert).not.toHaveBeenCalled();
    });
});
