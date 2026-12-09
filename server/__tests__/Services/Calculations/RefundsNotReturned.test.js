jest.mock('../../../models/MCP/TaskItemModel.js', () => ({
    find: jest.fn(),
    scopeFilter: (userId, country, region) => ({ userId, country, region }),
    OPEN_STATUSES: ['pending', 'in_progress'],
}));
const TaskItem = require('../../../models/MCP/TaskItemModel.js');
const { loadOpenRefundCases } = require('../../../Services/Calculations/RefundsNotReturned.js');

describe('refund cases for the Reimbursement page', () => {
    test('the open refund_not_returned tasks of the marketplace, highest amount first, same amounts', async () => {
        TaskItem.find.mockReturnValue({ select: () => ({ lean: async () => ([
            { taskId: 't1', asin: 'A1', productName: 'Game', amount: 35, renderData: { orders: ['111-1'], refundCount: 1, firstRefund: '2026-09-01', claimDeadline: '2026-12-30' } },
            { taskId: 't2', asin: 'A2', productName: 'Puzzle', amount: 49.6, renderData: { orders: ['111-2', '111-3'], refundCount: 2 } },
            { taskId: 't3', asin: 'A3', amount: 0, renderData: {} },
        ]) }) });

        const r = await loadOpenRefundCases('u1', 'US', 'NA');

        expect(TaskItem.find).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'u1', country: 'US', region: 'NA', errorType: 'refund_not_returned', status: { $in: ['pending', 'in_progress'] },
        }));
        expect(r.data.map((x) => [x.asin, x.expectedAmount, x.refundCount])).toEqual([['A2', 49.6, 2], ['A1', 35, 1]]);
        expect(r.data[1]).toMatchObject({ orders: ['111-1'], claimDeadline: '2026-12-30' });
        expect(r).toMatchObject({ count: 2, totalExpectedAmount: 84.6 });
    });
});
