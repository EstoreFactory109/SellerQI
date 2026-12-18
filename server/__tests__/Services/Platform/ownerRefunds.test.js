/**
 * Central fetch step 3: SellerQI reads Refunzo's kept ledger / reimbursement lines (ESF_SHARED_REFUNDS=owner).
 * The promise: the items are exactly what SellerQI's own fetch + save + read would give for the same Amazon file.
 */
const zlib = require('zlib');
const mongoose = require('mongoose');

const OwnerRefunds = require('../../../Services/Platform/OwnerRefunds.js');
const ledgerDetail = require('../../../Services/Sp_API/GET_LEDGER_DETAIL_VIEW_DATA.js');
const ledgerSummary = require('../../../Services/Sp_API/GET_LEDGER_SUMMARY_VIEW_DATA.js');
const reimbursements = require('../../../Services/Sp_API/GET_FBA_REIMBURSEMENTS_DATA.js');
const { buildLedgerDetailItems, ledgerDetailRowsOf } = require('../../../Services/Finance/LedgerDetailViewService.js');
const { buildLedgerSummaryItems, ledgerSummaryRowsOf } = require('../../../Services/Finance/LedgerSummaryViewService.js');
const { buildReimbursementItems, reimbursementRowsOf } = require('../../../Services/Finance/FBAReimbursementsService.js');
const LedgerDetailItem = require('../../../models/finance/LedgerDetailViewItemModel.js');
const LedgerSummaryItem = require('../../../models/finance/LedgerSummaryViewItemModel.js');
const ReimbItem = require('../../../models/finance/FBAReimbursementsItemModel.js');

const USER = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const SET = '0190aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee';

const BOM = '﻿';
const FILES = {
    ledger_detail: BOM + [
        '"Date and Time"\t"FNSKU"\t"ASIN"\t"MSKU"\t"Title"\t"Event Type"\t"Reference ID"\t"Quantity"\t"Fulfillment Center"\t"Disposition"\t"Reason"\t"Country"\t"Reconciled Quantity"\t"Unreconciled Quantity"',
        '"2026-11-02T03:04:05-07:00"\t"X001"\t"B001"\t"s-1"\t"A widget, blue"\t"Adjustments"\t"ref1"\t"-4"\t"ABC1"\t"SELLABLE"\t"M"\t"US"\t"0"\t"-4"',
        '"2026-11-05T10:00:00-07:00"\t"X002"\t"B002"\t"s-2"\t"Gadget ""Pro"""\t"Adjustments"\t"ref2"\t"2"\t"ABC1"\t"DEFECTIVE"\t"E"\t"US"\t"2"\t""',
        '"2026-11-06T10:00:00-07:00"\t"X003"\t"B003"\t"s-3"\t"Thing"\t"Receipts"\t"ref3"\t"10"\t"ABC2"\t"SELLABLE"\t""\t"US"\t""\t"0"',
    ].join('\r\n') + '\r\n\r\n',
    ledger_summary: [
        'Date\tFNSKU\tASIN\tMSKU\tTitle\tDisposition\tStarting Warehouse Balance\tIn Transit Between Warehouses\tReceipts\tCustomer Shipments\tCustomer Returns\tVendor Returns\tWarehouse Transfer In/Out\tFound\tLost\tDamaged\tDisposed\tOther Events\tEnding Warehouse Balance\tUnknown Events\tLocation',
        '11/2026\tX001\tB001\ts-1\tA widget\tSELLABLE\t10\t0\t5\t-3\t1\t0\t0\t1\t-2\t0\t0\t0\t12\t0\tUS',
        '11/2026\tX002\tB002\ts-2\tGadget\tSELLABLE\t\t\t\t\t\t\t\t\t\t\t\t\t\t\tUS',
    ].join('\n'),
    reimbursements: [
        'approval-date\treimbursement-id\tcase-id\tamazon-order-id\treason\tsku\tfnsku\tasin\tproduct-name\tcondition\tcurrency-unit\tamount-per-unit\tamount-total\tquantity-reimbursed-cash\tquantity-reimbursed-inventory\tquantity-reimbursed-total\toriginal-reimbursement-id\toriginal-reimbursement-type',
        '2026-11-03T10:00:00+00:00\tr1\t\t\tLost_Warehouse\ts-1\tX001\tB001\tA widget\tSellable\tUSD\t2.50\t5.00\t2\t0\t2\t\t',
        '2026-11-04T10:00:00+00:00\tr2\tC9\t111-222\tCustomerReturn\ts-2\tX002\tB002\tGadget\tSellable\tUSD\t1\t1\t1\t0\t1\t\t',
    ].join('\n'),
};
const PIPE = {
    ledger_detail: { parse: ledgerDetail.rowsFromBuffer, build: buildLedgerDetailItems, rowsOf: ledgerDetailRowsOf, Model: LedgerDetailItem },
    ledger_summary: { parse: ledgerSummary.rowsFromBuffer, build: buildLedgerSummaryItems, rowsOf: ledgerSummaryRowsOf, Model: LedgerSummaryItem },
    reimbursements: { parse: reimbursements.rowsFromBuffer, build: buildReimbursementItems, rowsOf: reimbursementRowsOf, Model: ReimbItem },
};

/** What Refunzo keeps of a file: header once, then each line with its line end removed, blank lines left out. */
function keptOf(text) {
    const all = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
    return { header: all[0], lines: all.slice(1).filter((l) => l.trim() !== '') };
}

/** A fake Refunzo answering POST /data/report-rows from `files` (type -> text), paged. */
function refunzo(files, { finishedAt = '2026-12-18T01:00:00.000Z', fail = null } = {}) {
    const calls = [];
    const fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push(body);
        if (fail) return { ok: false, status: fail, json: async () => ({}) };
        const text = files[body.type];
        if (text === undefined) return { ok: true, status: 200, json: async () => ({ data: { set: null, lines: [], next: null } }) };
        const kept = keptOf(text);
        const after = body.after || 0;
        const limit = body.limit || 5000;
        const page = kept.lines.slice(after, after + limit);
        const next = after + page.length < kept.lines.length ? after + page.length : null;
        return {
            ok: true, status: 200,
            json: async () => ({ data: { set: { id: SET, header: kept.header, rowCount: kept.lines.length, finishedAt, rangeFrom: null, rangeTo: null }, lines: page, next } }),
        };
    };
    return { fetch, calls };
}

function memRedis() {
    const m = new Map();
    return { m, client: { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); return 'OK'; } } };
}

const deps = (over = {}) => {
    const r = memRedis();
    return {
        internalUrl: () => 'https://refunzo.internal/internal/v1',
        mintToken: () => 'tok',
        sfIdOf: async () => SF,
        redis: () => r.client,
        windowRows: (rows) => rows,
        windowDay: () => '2026-03-18',
        localNewest: async () => null,
        __redis: r,
        ...over,
    };
};

/** SellerQI's own path today: parse the downloaded file, build the stored items, read them back (cast by the model). */
async function ownItems(type, text, gzip) {
    const p = PIPE[type];
    const buf = gzip ? zlib.gzipSync(Buffer.from(text)) : Buffer.from(text);
    const rows = await p.parse(buf);
    return p.build(USER, 'US', 'NA', new mongoose.Types.ObjectId(), rows).map((d) => new p.Model(d).toObject());
}
const withoutIds = (items) => items.map(({ _id, batchId, ...rest }) => rest);

describe('OwnerRefunds (ESF_SHARED_REFUNDS=owner)', () => {
    const before = process.env.ESF_SHARED_REFUNDS;
    beforeEach(() => { process.env.ESF_SHARED_REFUNDS = 'owner'; OwnerRefunds.clearMemo(); });
    afterAll(() => { if (before === undefined) delete process.env.ESF_SHARED_REFUNDS; else process.env.ESF_SHARED_REFUNDS = before; });

    for (const type of Object.keys(FILES)) {
        it(`${type}: the items equal SellerQI's own fetch + save + read of the same Amazon file (gzip and plain)`, async () => {
            const { fetch } = refunzo(FILES);
            const got = await OwnerRefunds.latestItems(USER, 'US', 'NA', type, deps({ fetch }));
            expect(got).not.toBeNull();
            expect(got.createdAt).toEqual(new Date('2026-12-18T01:00:00.000Z'));
            for (const gzip of [true, false]) {
                const own = await ownItems(type, FILES[type], gzip);
                expect(withoutIds(got.items)).toEqual(withoutIds(own));
                expect(PIPE[type].rowsOf(got.items)).toEqual(PIPE[type].rowsOf(own));
            }
            expect(got.items.length).toBeGreaterThan(0);
        });
    }

    it('reads every page and asks again only after the pointer expires; the rows come from the cache', async () => {
        const many = [FILES.reimbursements.split('\n')[0], ...Array.from({ length: 45_000 }, (_, i) => `2026-11-03T10:00:00+00:00\tr${i}\t\t\tLost\ts\tX\tB\tP\tSellable\tUSD\t1\t1\t1\t0\t1\t\t`)].join('\n');
        const { fetch, calls } = refunzo({ reimbursements: many });
        const d = deps({ fetch });
        const a = await OwnerRefunds.latestItems(USER, 'US', 'NA', 'reimbursements', d);
        expect(a.items).toHaveLength(45_000);
        expect(calls.filter((c) => c.limit === 20_000)).toHaveLength(3); // 20k + 20k + 5k
        OwnerRefunds.clearMemo();
        const callsBefore = calls.length;
        const b = await OwnerRefunds.latestItems(USER, 'US', 'NA', 'reimbursements', d);
        expect(b.items).toHaveLength(45_000);
        expect(calls.length).toBe(callsBefore); // pointer and rows from Redis
    });

    it('Refunzo down: the last good copy is used; without one, null (SellerQI reads its own stored data)', async () => {
        const ok = refunzo(FILES);
        const d = deps({ fetch: ok.fetch });
        await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', d);
        // pointer expired, Refunzo now failing
        for (const k of [...d.__redis.m.keys()]) if (k.includes(':ptr:')) d.__redis.m.delete(k);
        OwnerRefunds.clearMemo();
        const down = refunzo(FILES, { fail: 503 });
        const last = await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', { ...d, fetch: down.fetch });
        expect(last.items).toHaveLength(2);
        OwnerRefunds.clearMemo();
        expect(await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', deps({ fetch: down.fetch }))).toBeNull();
    });

    it('null (SellerQI\'s own data) when: not owner mode, not linked, nothing kept, SellerQI has a newer copy, or no rows', async () => {
        const { fetch } = refunzo(FILES);
        process.env.ESF_SHARED_REFUNDS = 'shared';
        expect(await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', deps({ fetch }))).toBeNull();
        process.env.ESF_SHARED_REFUNDS = 'owner';
        OwnerRefunds.clearMemo();
        expect(await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', deps({ fetch, sfIdOf: async () => null }))).toBeNull();
        OwnerRefunds.clearMemo();
        expect(await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', deps({ fetch: refunzo({}).fetch }))).toBeNull();
        OwnerRefunds.clearMemo();
        expect(await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', deps({ fetch, localNewest: async () => new Date('2026-12-18T02:00:00Z') }))).toBeNull();
        OwnerRefunds.clearMemo();
        expect(await OwnerRefunds.latestItems(USER, 'US', 'NA', 'ledger_summary', deps({ fetch, windowRows: () => [] }))).toBeNull();
    });

    it('SellerQI\'s own window is applied to Refunzo\'s 12 months', async () => {
        const { fetch } = refunzo(FILES);
        const got = await OwnerRefunds.latestItems(USER, 'US', 'NA', 'reimbursements', deps({ fetch, windowRows: (rows) => rows.slice(1) }));
        expect(got.items.map((i) => i.reimbursement_id)).toEqual(['r2']);
    });

    it('ownerHasFresh: skip SellerQI\'s fetch only for a set finished in the last 36 hours; any doubt = fetch', async () => {
        const now = () => new Date('2026-12-18T12:00:00Z');
        expect(await OwnerRefunds.ownerHasFresh(USER, 'US', 'NA', 'ledger_detail', deps({ fetch: refunzo(FILES).fetch, now }))).toBe(true);
        expect(await OwnerRefunds.ownerHasFresh(USER, 'US', 'NA', 'ledger_detail', deps({ fetch: refunzo(FILES, { finishedAt: '2026-12-16T00:00:00Z' }).fetch, now }))).toBe(false);
        expect(await OwnerRefunds.ownerHasFresh(USER, 'US', 'NA', 'ledger_detail', deps({ fetch: refunzo(FILES, { fail: 500 }).fetch, now }))).toBe(false);
        expect(await OwnerRefunds.ownerHasFresh(USER, 'US', 'NA', 'ledger_detail', deps({ fetch: refunzo({}).fetch, now }))).toBe(false);
        process.env.ESF_SHARED_REFUNDS = 'shared';
        expect(await OwnerRefunds.ownerHasFresh(USER, 'US', 'NA', 'ledger_detail', deps({ fetch: refunzo(FILES).fetch, now }))).toBe(false);
    });
});
