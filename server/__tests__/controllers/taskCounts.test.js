/**
 * The sidebar badges (on every page) read open-task counts instead of downloading the whole task
 * list (12-33 s and 14-26 MB on big accounts). "Open" must mean what the Tasks page means.
 */
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const TaskItem = require('../../models/MCP/TaskItemModel.js');
const { getTaskCounts } = require('../../controllers/analytics/PageWiseDataController.js');

const USER = '6a40e42712ce56d674f734a0';
const call = (req) => new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ code: this.statusCode, body: b }); return this; } };
    getTaskCounts(req, res, (e) => resolve({ code: 500, error: e }));
});

beforeEach(() => {
    jest.spyOn(TaskItem, 'aggregate').mockResolvedValue([
        { _id: 'account', count: 3 }, { _id: 'inventory', count: 25731 }, { _id: null, count: 2 },
    ]);
});

test('total and per-category counts of open tasks, for the marketplace on screen', async () => {
    const { code, body } = await call({ userId: USER, country: 'US', region: 'NA' });
    expect(code).toBe(200);
    expect(body.data).toEqual({ open: 25736, byCategory: { account: 3, inventory: 25731, other: 2 } });
    const [match] = TaskItem.aggregate.mock.calls[0][0];
    expect(String(match.$match.userId)).toBe(USER);
    expect(match.$match).toMatchObject({ country: 'US', region: 'NA', status: { $in: ['pending', 'in_progress'] } });
});

test('needs a marketplace', async () => {
    const { code } = await call({ userId: USER });
    expect(code).toBe(400);
    expect(TaskItem.aggregate).not.toHaveBeenCalled();
});
