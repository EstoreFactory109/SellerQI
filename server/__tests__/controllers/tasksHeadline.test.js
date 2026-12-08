/**
 * The Tasks page headline reads the Top Products resolver (saved copy, or live for a small
 * account) instead of rebuilding the rollup live on every load and every tick (12-24 s on big
 * accounts), and is read alongside the task list, not after it.
 */
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const mockResolver = jest.fn();
jest.mock('../../Services/Calculations/TopProductsResolver.js', () => ({
    getTopProductsForMarketplace: (...a) => mockResolver(...a),
}));
const mockRollup = jest.fn();
jest.mock('../../Services/Calculations/TaskOpportunityGroupsService.js', () => ({
    getTopProductsToFix: (...a) => mockRollup(...a),
}));
const mockMark = jest.fn();
jest.mock('../../Services/Calculations/TaskViewsFreshness.js', () => ({
    markTaskViewsChanged: (...a) => mockMark(...a),
    noteTaskViewsChanged: () => {},
}));
jest.mock('../../models/seller-performance/V2_Seller_Performance_ReportModel.js', () => ({
    findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }),
}));

const CreateTaskService = require('../../Services/Calculations/CreateTasksService.js');
const { getTasksData, updateTaskStatus } = require('../../controllers/analytics/PageWiseDataController.js');

const run = (fn, req) => new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ code: this.statusCode, body: b }); return this; } };
    fn(req, res, (e) => resolve({ code: 500, error: e }));
});
const req = { userId: 'u1', country: 'US', region: 'NA', body: {}, query: {} };
const SAVED = { potentialProfitImpact: 600, lostSalesAtRisk: 40, oneTimeRecoverable: 25, capitalTiedUp: 900, unattributedAmount: 3 };

beforeEach(() => {
    mockResolver.mockReset().mockResolvedValue({ data: SAVED });
    mockRollup.mockReset();
    mockMark.mockReset().mockResolvedValue();
    jest.spyOn(CreateTaskService, 'getUserTasks').mockResolvedValue({ tasks: [{ taskId: 't1' }], groups: [], texts: [] });
});

test('the headline comes from the Top Products resolver, not a live rollup', async () => {
    const { code, body } = await run(getTasksData, req);
    expect(code).toBe(200);
    expect(body.data.financialSummary).toEqual({ ...SAVED, pendingRefresh: false });
    expect(mockResolver).toHaveBeenCalledWith('u1', 'US', 'NA');
    expect(mockRollup).not.toHaveBeenCalled();
});

test('the list and the headline are read together', async () => {
    let listStarted = false;
    let headlineStartedBeforeListDone = false;
    CreateTaskService.getUserTasks.mockImplementation(async () => {
        listStarted = true;
        await new Promise((r) => setImmediate(r));
        return { tasks: [], groups: [], texts: [] };
    });
    mockResolver.mockImplementation(async () => {
        headlineStartedBeforeListDone = listStarted;
        return { data: SAVED };
    });
    await run(getTasksData, req);
    expect(headlineStartedBeforeListDone).toBe(true);
});

test('a big account still being prepared: no headline (the page uses its own sum)', async () => {
    mockResolver.mockResolvedValue({ data: { preparing: true, awaitingRefresh: true, products: [] } });
    const { body } = await run(getTasksData, req);
    expect(body.data.financialSummary).toBeNull();
});

test('a saved figure being refreshed is flagged', async () => {
    mockResolver.mockResolvedValue({ data: { ...SAVED, awaitingRefresh: true } });
    const { body } = await run(getTasksData, req);
    expect(body.data.financialSummary.pendingRefresh).toBe(true);
});

test('a tick stamps the saved copies changed BEFORE reading the headline', async () => {
    jest.spyOn(CreateTaskService, 'updateTaskStatus').mockResolvedValue({ taskId: 't1', country: 'UK', region: 'EU' });
    const order = [];
    mockMark.mockImplementation(async () => { order.push('mark'); });
    mockResolver.mockImplementation(async () => { order.push('read'); return { data: SAVED }; });
    const { code, body } = await run(updateTaskStatus, { ...req, body: { taskId: 't1', status: 'completed' } });
    expect(code).toBe(200);
    expect(order).toEqual(['mark', 'read']);
    expect(mockMark).toHaveBeenCalledWith('u1', 'UK', 'EU');
    expect(mockResolver).toHaveBeenCalledWith('u1', 'UK', 'EU');
    expect(body.data.financialSummary.potentialProfitImpact).toBe(600);
});
