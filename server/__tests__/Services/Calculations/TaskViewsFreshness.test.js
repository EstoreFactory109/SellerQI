/**
 * Saved task views go out of date when a task changes between daily runs (the seller ticks one
 * done, an Amazon fix goes through, the team closes one). Those changes stamp the saved copies;
 * a copy generated before the stamp is rebuilt.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const TopOpportunities = require('../../../models/system/TopOpportunitiesModel.js');
const TopProducts = require('../../../models/system/TopProductsModel.js');
const TaskItem = require('../../../models/MCP/TaskItemModel.js');
const {
    markTaskViewsChanged, isSavedCopyFresh, refreshInBackground, resetBackgroundState,
} = require('../../../Services/Calculations/TaskViewsFreshness.js');

const USER = '6a40e42712ce56d674f734a0';
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
    resetBackgroundState();
    jest.spyOn(TopOpportunities, 'updateOne').mockResolvedValue({});
    jest.spyOn(TopProducts, 'updateOne').mockResolvedValue({});
});

describe('isSavedCopyFresh', () => {
    const at = (iso) => new Date(iso);
    it('fresh when no task changed, or every change came before the copy was generated', () => {
        expect(isSavedCopyFresh({ generatedAt: at('2026-12-08T02:00:00Z') })).toBe(true);
        expect(isSavedCopyFresh({ generatedAt: at('2026-12-08T02:00:00Z'), tasksChangedAt: at('2026-12-08T01:00:00Z') })).toBe(true);
    });
    it('out of date when a task changed after it was generated', () => {
        expect(isSavedCopyFresh({ generatedAt: at('2026-12-08T02:00:00Z'), tasksChangedAt: at('2026-12-08T09:00:00Z') })).toBe(false);
        expect(isSavedCopyFresh({ tasksChangedAt: at('2026-12-08T09:00:00Z') })).toBe(false);
        expect(isSavedCopyFresh(null)).toBe(false);
    });
});

describe('markTaskViewsChanged', () => {
    it('stamps both saved views of that marketplace only, never creating one', async () => {
        await markTaskViewsChanged(USER, 'US', 'NA');
        for (const model of [TopOpportunities, TopProducts]) {
            const [filter, update, options] = model.updateOne.mock.calls[0];
            expect(String(filter.userId)).toBe(USER);
            expect(filter).toMatchObject({ country: 'US', region: 'NA' });
            expect(update.$set.tasksChangedAt).toBeInstanceOf(Date);
            expect(options?.upsert).toBeFalsy();
        }
    });
    it('never throws (a task update must not fail over it)', async () => {
        TopProducts.updateOne.mockRejectedValue(new Error('mongo down'));
        await expect(markTaskViewsChanged(USER, 'US', 'NA')).resolves.toBeUndefined();
    });
    it('does nothing without a marketplace', async () => {
        await markTaskViewsChanged(USER, null, 'NA');
        expect(TopOpportunities.updateOne).not.toHaveBeenCalled();
    });
});

describe('refreshInBackground', () => {
    it('runs once per key at a time and not again within a minute', async () => {
        const fn = jest.fn().mockResolvedValue();
        expect(refreshInBackground('k', fn)).toBe(true);
        expect(refreshInBackground('k', fn)).toBe(false);
        expect(refreshInBackground('other', fn)).toBe(true);
        await flush();
        expect(fn).toHaveBeenCalledTimes(2);
        expect(refreshInBackground('k', fn)).toBe(false);
    });
    it('a failing rebuild is logged, not thrown', async () => {
        refreshInBackground('bad', () => Promise.reject(new Error('boom')));
        await flush();
    });
});

describe('a seller ticking a task done marks the views changed', () => {
    it('updateTaskStatus stamps the task\'s marketplace', async () => {
        jest.spyOn(TaskItem, 'findOneAndUpdate').mockReturnValue({ lean: async () => ({ taskId: 't1', country: 'UK', region: 'EU' }) });
        jest.mock('../../../Services/Stripe/FixItZohoSync.js', () => ({ syncInBackground: () => {}, syncForTask: () => {} }));
        const CreateTasksService = require('../../../Services/Calculations/CreateTasksService.js');
        const service = CreateTasksService.updateTaskStatus ? CreateTasksService : new CreateTasksService();
        await service.updateTaskStatus(USER, 't1', 'completed');
        await flush();
        const [filter] = TopOpportunities.updateOne.mock.calls[0];
        expect(filter).toMatchObject({ country: 'UK', region: 'EU' });
    });
});
