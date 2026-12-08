/**
 * The Tasks page served a page at a time (TaskPageService) on keys stored on each task
 * (TaskSortFields). The MongoDB side (buckets, groups, totals, paging) is checked for parity with
 * the client's own functions on a real mongod; these tests pin the pure parts and the write paths.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const { taskSortFields, groupKeyOf, TASK_PAGE_SORT, SORT_FIELDS_VERSION } = require('../../../Services/Calculations/TaskSortFields.js');
const { getTaskPriorityMeta, IMPACT_WEIGHT } = require('../../../Services/Calculations/TaskPrioritizationService.js');
const { buildGroupsFromTasks } = require('../../../Services/Calculations/TaskOpportunityGroupsService.js');
const { planReconcile } = require('../../../Services/Calculations/TaskReconcilePlanner.js');
const TaskPage = require('../../../Services/Calculations/TaskPageService.js');

const RANK = { P1: 0, P2: 1, P3: 2, P4: 3 };

describe('taskSortFields', () => {
    const keys = Object.keys(IMPACT_WEIGHT);

    it.each(keys)('%s: the stored keys are the priority meta the page sorts on', (key) => {
        const [errorCategory, errorType] = key.split(':');
        for (const renderData of [undefined, { topSeller: true }]) {
            const task = { taskId: 't', errorCategory, errorType, renderData, amount: 12.5, productName: 'Blue Mug', asin: 'B0ABC', error: 'Low stock' };
            const meta = getTaskPriorityMeta(task);
            const f = taskSortFields(task);
            expect(f.priorityRank).toBe(RANK[meta.priorityLevel] ?? RANK.P3);
            expect(f.impactWeight).toBe(meta.impactWeight);
            expect(f.effortMinutes).toBe(meta.effortMinutes);
            expect(f.isQuickWin).toBe(!!meta.isQuickWin);
            expect(f.groupKey).toBe(key);
        }
    });

    it('groups replenishment_needed_<SKU> under one type, like the page', () => {
        expect(groupKeyOf({ errorCategory: 'inventory', errorType: 'replenishment_needed_SKU-9' })).toBe('inventory:replenishment_needed');
    });

    it('sorts a missing or negative amount as no money', () => {
        expect(taskSortFields({ errorCategory: 'profitability', errorType: 'low_margin', amount: -4 }).sortAmount).toBe(0);
        expect(taskSortFields({ errorCategory: 'profitability', errorType: 'low_margin' }).sortAmount).toBe(0);
        expect(taskSortFields({ errorCategory: 'profitability', errorType: 'low_margin', amount: 7.25 }).sortAmount).toBe(7.25);
    });

    it('search text is product, ASIN, issue and category, lowercased', () => {
        const f = taskSortFields({ errorCategory: 'inventory', errorType: 'out_of_stock', productName: 'Blue Mug', asin: 'B0ABC', error: 'Out Of Stock' });
        expect(f.searchText).toBe('blue mug b0abc out of stock inventory');
    });

    it('renders the issue text for a task stored without it', () => {
        const f = taskSortFields({ errorCategory: 'profitability', errorType: 'negative_profit', renderData: { netProfit: -10, sales: 100, profitMargin: -10 }, asin: 'B0X' });
        expect(f.searchText.length).toBeGreaterThan('b0x profitability'.length);
    });

    it('carries the version and the money kind', () => {
        const f = taskSortFields({ errorCategory: 'inventory', errorType: 'out_of_stock', amount: 3 });
        expect(f.sortFieldsVersion).toBe(SORT_FIELDS_VERSION);
        expect(f.moneyKind).toBe('revenue');
    });

    it('the MongoDB sort is level, money, weight, effort, id', () => {
        expect(Object.keys(TASK_PAGE_SORT)).toEqual(['priorityRank', 'sortAmount', 'impactWeight', 'effortMinutes', 'taskId']);
    });
});

describe('the reconcile planner writes the keys', () => {
    const NOW = new Date('2026-10-14T12:00:00Z');
    const SCOPE = { userId: 'u1', country: 'US', region: 'NA' };
    const COVERAGE = { profitability: true };
    const base = { productName: 'Widget', asin: 'B000000001', errorCategory: 'profitability', errorType: 'negative_profit', renderData: { netProfit: -10, sales: 100, profitMargin: -10 }, amount: 10, status: 'pending' };

    it('on a new task', () => {
        const { ops } = planReconcile({ existing: [], desired: [{ taskId: 'n1', ...base }], coverage: COVERAGE, scope: SCOPE, now: NOW });
        const doc = ops.find((o) => o.insertOne).insertOne.document;
        expect(doc).toMatchObject({ groupKey: 'profitability:negative_profit', sortAmount: 10, sortFieldsVersion: SORT_FIELDS_VERSION });
    });

    it('when a task\'s content changes', () => {
        const stored = { _id: 'id1', taskId: 'n1', ...base, amountIsEstimated: false, capitalAmount: 0, firstSeenAt: NOW, lastSeenAt: NOW };
        const { ops } = planReconcile({ existing: [stored], desired: [{ taskId: 'n1', ...base, amount: 55 }], coverage: COVERAGE, scope: SCOPE, now: NOW });
        const $set = ops.find((o) => o.updateOne).updateOne.update.$set;
        expect($set).toMatchObject({ amount: 55, sortAmount: 55, groupKey: 'profitability:negative_profit', sortFieldsVersion: SORT_FIELDS_VERSION });
    });
});

describe('parseFilters', () => {
    it('normalises the page filters', () => {
        expect(TaskPage.parseFilters({ status: 'pending', category: 'SPONSOREDADS', type: ' high_acos ', q: '  Blue ', highlight: 'fees' }))
            .toEqual({ status: 'pending', category: 'sponsoredAds', type: 'high_acos', asin: null, q: 'blue', highlightFees: true, strict: false });
    });
    it('ignores unknown values', () => {
        expect(TaskPage.parseFilters({ status: 'bogus', category: 'nope' })).toMatchObject({ status: 'all', category: null, q: null, highlightFees: false });
    });
});

describe('pickWithDiversity', () => {
    const row = (taskId, groupKey) => ({ taskId, groupKey });
    it('takes up to 6, at most 2 of one issue type, skipping excluded rows', () => {
        const rows = [row('a', 'x'), row('b', 'x'), row('c', 'x'), row('d', 'y'), row('e', 'z'), row('f', 'w'), row('g', 'v'), row('h', 'u')];
        expect(TaskPage.pickWithDiversity(rows).map((r) => r.taskId)).toEqual(['a', 'b', 'd', 'e', 'f', 'g']);
        expect(TaskPage.pickWithDiversity(rows, 6, new Set(['a'])).map((r) => r.taskId)).toEqual(['b', 'c', 'd', 'e', 'f', 'g']);
    });
});

describe('groupsFromAggregate', () => {
    it('gives the shape and order buildGroupsFromTasks gives', () => {
        const tasks = [
            { taskId: '1', errorCategory: 'sponsoredAds', errorType: 'high_acos', amount: 40, productName: 'A' },
            { taskId: '2', errorCategory: 'sponsoredAds', errorType: 'high_acos', amount: 10, amountIsEstimated: true, productName: 'B' },
            { taskId: '3', errorCategory: 'account', errorType: 'accountStatus', amount: 0, asin: 'B0Z' },
        ];
        const rows = [
            { _id: 'sponsoredAds:high_acos', count: 2, totalAmount: 50, anyEstimated: true, impactWeight: 1, examples: [{ label: 'A', amount: 40 }, { label: 'B', amount: 10 }] },
            { _id: 'account:accountStatus', count: 1, totalAmount: 0, anyEstimated: false, impactWeight: 1, examples: [{ label: 'B0Z', amount: 0 }] },
        ];
        expect(TaskPage.groupsFromAggregate(rows)).toEqual(buildGroupsFromTasks(tasks, { maxGroups: Infinity }).groups);
    });
});

describe('summariseFeeMatches', () => {
    const fees = { agedSurcharge: { amount: 30, items: [{ asin: 'b0a', amount: 20 }] }, storageUtilization: { amount: 5 }, lowInventoryFee: { asins: ['B0L'] } };
    it('matches the Fees at Risk tasks and reports what has no task', () => {
        const out = TaskPage.summariseFeeMatches([
            { taskId: 'a', errorType: 'long_term_storage_fees', asin: 'B0A' },
            { taskId: 's', errorType: 'storage_utilization_risk' },
            { taskId: 'l', errorType: 'low_inventory_fee_risk', asin: 'B0L' },
            { taskId: 'x', errorType: 'long_term_storage_fees', asin: 'B0OTHER' },
        ], fees);
        expect(out.matches).toEqual({ a: { kind: 'aged', amount: 20 }, s: { kind: 'storage', amount: 5 }, l: { kind: 'lowFee', amount: 0 } });
        expect(out).toMatchObject({ matchedCount: 3, taskAmount: 25, noTaskAmount: 10, total: 35 });
    });
});

describe('statusLabel', () => {
    it('uses the page\'s labels', () => {
        expect(TaskPage.statusLabel({ status: 'resolved' })).toBe('Resolved automatically');
        expect(TaskPage.statusLabel({ status: 'completed' })).toBe('Completed');
        expect(TaskPage.statusLabel({ status: 'pending', stillDetected: true })).toBe('Still detected');
        expect(TaskPage.statusLabel({ status: 'in_progress' })).toBe('Pending');
    });
});
