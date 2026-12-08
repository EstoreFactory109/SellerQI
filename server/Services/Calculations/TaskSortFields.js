/**
 * The Tasks page's ordering and filter keys, stored on each TaskItem so MongoDB can sort, filter
 * and page the list instead of the browser downloading every task (92k tasks, 43 MB, 34 s on the
 * biggest account).
 *
 * Every value is a pure function of the task document (category, type, renderData, amount,
 * product, text), so it is computed when a task is written (bulkInsertTasks, the reconcile
 * planner) and backfilled for existing tasks (scripts/backfillTaskSortFields.js, or the page's
 * own one-off fill for a marketplace that has none yet: TaskPageService.ensureSortFields).
 *
 * The order the page shows (client/src/utils/taskBuckets.js compareByPriority) maps onto
 * a MongoDB sort as TASK_PAGE_SORT:
 *   priority level (P1 first) → real money first, biggest first → impact weight → effort → taskId.
 */
const { getTaskPriorityMeta, normalizeErrorType } = require('./TaskPrioritizationService.js');
const { moneyKindOf } = require('./TaskMoneyKind.js');

const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2, P4: 3 };
const DEFAULT_RANK = PRIORITY_RANK.P3;

/** The sort the Tasks page uses (same order as the client's compareByPriority). */
const TASK_PAGE_SORT = { priorityRank: 1, sortAmount: -1, impactWeight: -1, effortMinutes: 1, taskId: 1 };

/** Bump when the fields' meaning changes; the page refills any task with an older version. */
const SORT_FIELDS_VERSION = 1;

const groupKeyOf = (task) => `${task?.errorCategory}:${normalizeErrorType(task?.errorType)}`;

/** The text a seller can search for: product, ASIN, the issue text and the category. */
function searchTextOf(task) {
    let error = task?.error;
    if (error == null) {
        try {
            const CreateTasksService = require('./CreateTasksService.js');
            error = CreateTasksService.renderTaskIfNeeded(task)?.error;
        } catch (_) {
            error = '';
        }
    }
    return [task?.productName, task?.asin, error, task?.errorCategory]
        .filter((part) => typeof part === 'string' && part)
        .join(' ')
        .toLowerCase();
}

/**
 * @param {Object} task - a TaskItem document (or the object about to be inserted)
 * @returns {{priorityRank, sortAmount, impactWeight, effortMinutes, isQuickWin, groupKey, moneyKind, searchText, sortFieldsVersion}}
 */
function taskSortFields(task) {
    const meta = getTaskPriorityMeta(task);
    const amount = Number(task?.amount) || 0;
    return {
        priorityRank: PRIORITY_RANK[meta.priorityLevel] ?? DEFAULT_RANK,
        // The client puts tasks with money first and orders them by it; tasks without money
        // are equal on this key. A negative or missing amount therefore sorts as 0.
        sortAmount: amount > 0 ? amount : 0,
        impactWeight: meta.impactWeight,
        effortMinutes: meta.effortMinutes,
        isQuickWin: !!meta.isQuickWin,
        groupKey: groupKeyOf(task),
        moneyKind: moneyKindOf(task),
        searchText: searchTextOf(task),
        sortFieldsVersion: SORT_FIELDS_VERSION,
    };
}

/** The fields whose change means the sort fields must be recomputed. */
const SORT_INPUT_FIELDS = ['errorCategory', 'errorType', 'renderData', 'amount', 'productName', 'asin', 'error'];

module.exports = {
    taskSortFields,
    groupKeyOf,
    searchTextOf,
    TASK_PAGE_SORT,
    PRIORITY_RANK,
    SORT_FIELDS_VERSION,
    SORT_INPUT_FIELDS,
};
