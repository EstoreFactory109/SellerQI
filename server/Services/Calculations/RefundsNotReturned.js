/**
 * "Refunds where the item never came back" for the Reimbursement page: the open
 * inventory:refund_not_returned tasks of the marketplace. Read from the tasks themselves, so the page
 * lists exactly the cases and amounts the Dashboard shows (kpi/Wave1Detectors.detectRefundNotReturned
 * decides what is a case: an FBA refund 60-120 days old, no return received, not reimbursed).
 * A task the seller marks done (claim filed) leaves both places together.
 */
const TaskItem = require('../../models/MCP/TaskItemModel.js');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * @returns {Promise<{ data: object[], count: number, totalExpectedAmount: number }>}
 *   data: one row per product, highest amount first
 */
async function loadOpenRefundCases(userId, country, region) {
    const tasks = await TaskItem.find({
        ...TaskItem.scopeFilter(userId, country, region),
        errorCategory: 'inventory',
        errorType: 'refund_not_returned',
        status: { $in: TaskItem.OPEN_STATUSES }
    })
        .select('taskId asin productName amount renderData.orders renderData.refundCount renderData.firstRefund renderData.claimDeadline')
        .lean();

    const data = tasks
        .map((t) => ({
            taskId: t.taskId || String(t._id),
            asin: t.asin || '',
            productName: t.productName || '',
            orders: Array.isArray(t.renderData?.orders) ? t.renderData.orders : [],
            refundCount: Number(t.renderData?.refundCount) || (t.renderData?.orders || []).length || 0,
            firstRefund: t.renderData?.firstRefund || null,
            claimDeadline: t.renderData?.claimDeadline || null,
            expectedAmount: round2(t.amount)
        }))
        .filter((row) => row.expectedAmount > 0)
        .sort((a, b) => b.expectedAmount - a.expectedAmount || String(a.asin).localeCompare(String(b.asin)));

    return { data, count: data.length, totalExpectedAmount: round2(data.reduce((sum, row) => sum + row.expectedAmount, 0)) };
}

module.exports = { loadOpenRefundCases };
