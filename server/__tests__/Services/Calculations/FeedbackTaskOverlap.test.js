/**
 * "New negative feedback" is raised once. The account-level task and the per-order tasks describe
 * the same thing, so where the per-order check ran only it is raised.
 */
jest.mock('../../../models/MCP/TaskModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/MCP/TaskItemModel.js', () => ({ OPEN_STATUSES: ['pending', 'in_progress'] }));
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const CreateTaskService = require('../../../Services/Calculations/CreateTasksService.js');

const ACCOUNT = { negativeFeedbacks: { status: 'Error', Message: 'You received new negative seller feedback this week.' } };
const perOrder = { asin: 'ORDER:111-1', errorCategory: 'account', errorType: 'negative_feedback_order', error: 'x', solution: 'y' };
const types = (tasks) => tasks.map(t => t.errorType);

describe('negative feedback tasks', () => {
    it('keeps only the per-order task when that check ran', () => {
        const tasks = CreateTaskService.generateAllTasks({ AccountErrors: ACCOUNT, kpiTasks: [perOrder], coverage: { 'kpi.sellerFeedback': true } });
        expect(types(tasks)).toEqual(['negative_feedback_order']);
    });
    it('drops the account-level task even when the per-order check found no feedback', () => {
        const tasks = CreateTaskService.generateAllTasks({ AccountErrors: ACCOUNT, kpiTasks: [], coverage: { 'kpi.sellerFeedback': true } });
        expect(types(tasks)).toEqual([]);
    });
    it('keeps the account-level task when the per-order check did not run', () => {
        expect(types(CreateTaskService.generateAllTasks({ AccountErrors: ACCOUNT, coverage: {} }))).toEqual(['negativeFeedbacks']);
        expect(types(CreateTaskService.generateAllTasks({ AccountErrors: ACCOUNT }))).toEqual(['negativeFeedbacks']);
    });
    it('does not touch other account tasks', () => {
        const tasks = CreateTaskService.generateAllTasks({
            AccountErrors: { ...ACCOUNT, PolicyViolations: { status: 'Error', Message: 'm' } }, coverage: { 'kpi.sellerFeedback': true },
        });
        expect(types(tasks)).toEqual(['PolicyViolations']);
    });
});
