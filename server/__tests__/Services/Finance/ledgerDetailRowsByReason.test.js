/**
 * getLedgerDetailRowsByReason: the damaged and disposed reimbursement checks ask MongoDB for only
 * the ledger rows with their reason codes (46 of 21,955 rows on one account), and share one read.
 */

jest.mock('../../../models/finance/LedgerDetailViewItemModel.js', () => ({ findOne: jest.fn(), find: jest.fn() }));
jest.mock('../../../models/finance/LedgerDetailViewModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../utils/Logger.js', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const LedgerItem = require('../../../models/finance/LedgerDetailViewItemModel.js');
const LedgerParent = require('../../../models/finance/LedgerDetailViewModel.js');
const { getLedgerDetailRowsByReason, clearLedgerDetailRowsMemo } =
    require('../../../Services/Finance/LedgerDetailViewService.js');

const USER = '69f1a74ca71f2bd802bd9695';
const CODES = ['6', '7', 'E', 'H', 'K', 'U', 'D'];
const CREATED = new Date('2026-12-12T18:09:37Z');

let latest;
let items;
let legacy;

beforeEach(() => {
    clearLedgerDetailRowsMemo();
    latest = { batchId: 'batch-9', createdAt: CREATED };
    items = [{ asin: 'B0A', reason: 'D', disposition: 'SELLABLE', quantity: '-2', unreconciled_quantity: '0', rowCountry: 'US', store: '' }];
    legacy = null;
    LedgerItem.findOne.mockImplementation(() => ({ sort: () => ({ select: () => ({ lean: async () => latest }) }) }));
    LedgerItem.find.mockImplementation(() => ({ lean: async () => items }));
    LedgerParent.findOne.mockImplementation(() => ({ sort: () => ({ lean: async () => legacy }) }));
});

test('asks only for rows of the newest batch with the given reason codes', async () => {
    const out = await getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES);

    const filter = LedgerItem.find.mock.calls[0][0];
    expect(String(filter.User)).toBe(USER);
    expect(filter).toEqual(expect.objectContaining({ country: 'US', region: 'NA', batchId: 'batch-9' }));
    expect(filter.reason.$in).toEqual(expect.arrayContaining(['6', '7', 'D', 'E', 'H', 'K', 'U', 'e', 'd']));
    expect(out.hasBatch).toBe(true);
    // Same row shape as getLedgerDetailViewData: the report's own country column is mapped back.
    expect(out.rows).toEqual([expect.objectContaining({ asin: 'B0A', reason: 'D', country: 'US', quantity: '-2' })]);
    expect(out.rows[0].rowCountry).toBeUndefined();
});

test('checks started together share one read', async () => {
    const [a, b] = await Promise.all([
        getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES),
        getLedgerDetailRowsByReason(USER, 'US', 'NA', [...CODES].reverse()),
    ]);
    expect(a).toBe(b);
    expect(LedgerItem.findOne).toHaveBeenCalledTimes(1);
    expect(LedgerItem.find).toHaveBeenCalledTimes(1);
});

test('a batch with no matching rows is still a batch', async () => {
    items = [];
    const out = await getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES);
    expect(out).toEqual(expect.objectContaining({ hasBatch: true, rows: [] }));
});

test('falls back to the legacy document and filters its rows by reason', async () => {
    latest = null;
    legacy = { createdAt: CREATED, data: [{ asin: 'B0A', reason: ' e ' }, { asin: 'B0B', reason: '' }, { asin: 'B0C', reason: 'D' }] };
    const out = await getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES);
    expect(out.hasBatch).toBe(true);
    expect(out.rows.map((r) => r.asin)).toEqual(['B0A', 'B0C']);
});

test('no report in either format: hasBatch false, so the checks fall back to the summary', async () => {
    latest = null;
    legacy = { data: [] };
    expect(await getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES)).toEqual(expect.objectContaining({ hasBatch: false, rows: [] }));
});

test('a failed read is not remembered', async () => {
    LedgerItem.findOne.mockImplementationOnce(() => ({ sort: () => ({ select: () => ({ lean: async () => { throw new Error('down'); } }) }) }));
    await expect(getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES)).rejects.toThrow('down');
    await expect(getLedgerDetailRowsByReason(USER, 'US', 'NA', CODES)).resolves.toEqual(expect.objectContaining({ hasBatch: true }));
});
