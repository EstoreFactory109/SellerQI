const Refunzo = require('../../Services/Platform/RefunzoReimbursements.js');

const kind = (days, items = [], extra = {}) => {
    let claimTotal = 0;
    let count = 0;
    for (const [, n, p] of Object.values(days)) { count += n; claimTotal += p; }
    return { days, items, count, claimTotal, total: claimTotal, truncated: false, ...extra };
};

const ANSWER = {
    marketplaceId: 'ATVPDKIKX0DER', region: 'USA', from: '2025-12-21', to: '2026-12-21', state: 'ready', amazon: 'ok',
    kinds: {
        shipments: kind({ '2026-12-01': [100, 1, 100] }, [{ id: 's1', date: '2026-12-01', expectedAmount: 100 }]),
        lost: kind({ '2026-11-01': [5, 1, 5], '2026-12-10': [-20, 1, 30] }, [{ id: 'l1', date: '2026-12-10', expectedAmount: 30 }, { id: 'l2', date: '2026-11-01', expectedAmount: 5 }]),
        damaged: kind({}),
        disposed: kind({ '2026-12-20': [7, 1, 7] }),
        missing: kind({ '2026-12-15': [12, 2, 12] }),
        underpaid: kind({ '2026-12-02': [3, 1, 3] }),
    },
};

function deps(over = {}) {
    const store = new Map();
    const calls = [];
    const d = {
        internalUrl: () => 'https://refunzo.test/internal/v1',
        mintToken: () => 'tok',
        sfIdOf: async () => 'sf-1',
        marketplaceIdOf: (c) => ({ US: 'ATVPDKIKX0DER' }[c] || null),
        redis: () => ({ get: async (k) => store.get(k) || null, set: async (k, v) => { store.set(k, v); } }),
        fetch: async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body) });
            return { ok: true, status: 200, json: async () => ({ data: ANSWER }) };
        },
        ...over,
    };
    return { d, calls, store };
}

describe('RefunzoReimbursements', () => {
    const OLD = process.env.ESF_REFUNZO_REIMBURSEMENTS;
    afterAll(() => { if (OLD === undefined) delete process.env.ESF_REFUNZO_REIMBURSEMENTS; else process.env.ESF_REFUNZO_REIMBURSEMENTS = OLD; });

    test('is off unless the setting is true', () => {
        delete process.env.ESF_REFUNZO_REIMBURSEMENTS;
        expect(Refunzo.enabled()).toBe(false);
        process.env.ESF_REFUNZO_REIMBURSEMENTS = 'true';
        expect(Refunzo.enabled()).toBe(true);
    });

    test('statusOf: what SellerQI shows', () => {
        expect(Refunzo.statusOf(null)).toBe('unavailable');
        expect(Refunzo.statusOf({ amazon: 'none', state: 'ready' })).toBe('not_connected');
        expect(Refunzo.statusOf({ amazon: 'reconnect', state: 'ready' })).toBe('reconnect');
        expect(Refunzo.statusOf({ amazon: 'ok', state: 'delayed' })).toBe('loading');
        expect(Refunzo.statusOf({ amazon: 'ok', state: 'ready' })).toBe('ok');
    });

    test('windowOf: a range as is, else the last 30 days', () => {
        expect(Refunzo.windowOf({ startDate: '2026-12-01T00:00:00Z', endDate: '2026-12-14' })).toEqual({ startDate: '2026-12-01', endDate: '2026-12-14' });
        expect(Refunzo.windowOf(null, new Date('2026-12-21T10:00:00Z'))).toEqual({ startDate: '2026-11-21', endDate: '2026-12-21' });
    });

    test('windowTotals: open balances (no day) count in every window', () => {
        const k = { days: { '2026-12-01': [10, 1, 10] }, open: [3, 2, 4] };
        expect(Refunzo.windowTotals(k, '2026-12-01', '2026-12-31')).toEqual({ amount: 14, count: 3 });
        expect(Refunzo.windowTotals(k, '2026-01-01', '2026-01-31')).toEqual({ amount: 4, count: 2 });
    });

    test('categoryTotals: claims money only (no negative rows), inside the window', () => {
        const t = Refunzo.categoryTotals(ANSWER, { startDate: '2026-12-01', endDate: '2026-12-15' });
        expect(t).toMatchObject({ shipment: 100, lost: 30, damaged: 0, disposed: 0, missing: 12, underpaid: 3, total: 145, count: 5 });
        expect(Refunzo.categoryTotals(null, { startDate: '2026-12-01', endDate: '2026-12-15' })).toMatchObject({ total: 0, count: 0 });
    });

    test('read: money only, asks Refunzo once, then answers from the cache', async () => {
        const { d, calls } = deps();
        const first = await Refunzo.read('u1', 'US', {}, d);
        expect(first.status).toBe('ok');
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://refunzo.test/internal/v1/data/reimbursements');
        expect(calls[0].body).toEqual({ sfUserId: 'sf-1', marketplaceId: 'ATVPDKIKX0DER', kinds: Refunzo.KINDS, maxItems: 0 });
        const again = await Refunzo.read('u1', 'US', {}, d);
        expect(again.answer.region).toBe('USA');
        expect(calls).toHaveLength(1);
    });

    test('read withItems: asks for the claims too (the page tables), cached apart from the money-only answer', async () => {
        const { d, calls } = deps();
        await Refunzo.read('u1', 'US', {}, d);
        await Refunzo.read('u1', 'US', { withItems: true }, d);
        expect(calls).toHaveLength(2);
        expect(calls[1].body).toEqual({ sfUserId: 'sf-1', marketplaceId: 'ATVPDKIKX0DER', kinds: Refunzo.KINDS, maxItems: Refunzo.MAX_ITEMS });
        await Refunzo.read('u1', 'US', { withItems: true }, d);
        expect(calls).toHaveLength(2);
    });

    test('claimOf: each kind as the summary shows it', () => {
        const [ship, lost, , , missing, underpaid] = Refunzo.CATEGORIES;
        expect(Refunzo.claimOf(ship, { shipmentId: 'FBA19DR12P84', discrepancyUnits: 2446, expectedAmount: 20315.384, date: '2026-12-01' }))
            .toEqual({ kind: 'shipment', label: 'Shipment Discrepancy', title: 'Shipment FBA19DR12P84', detail: '2,446 units short', amount: 20315.38, date: '2026-12-01' });
        expect(Refunzo.claimOf(lost, { asin: 'B0X', discrepancyUnits: 1, expectedAmount: 9 })).toMatchObject({ title: 'Lost: B0X', detail: '1 unit lost and not reimbursed', date: null });
        expect(Refunzo.claimOf(missing, { fnsku: 'X00F', missingUnits: 3, expectedAmount: 4 })).toMatchObject({ title: 'Missing: X00F', detail: '3 units missing' });
        expect(Refunzo.claimOf(underpaid, { asin: 'B0Y', reimbursedUnits: 2, expectedAmount: 6 })).toMatchObject({ title: 'Underpaid: B0Y', detail: '2 units reimbursed below their value' });
    });

    test('biggestClaims: across every kind, biggest first, nothing at zero', () => {
        const answer = { kinds: {
            shipments: { items: [{ shipmentId: 'S1', discrepancyUnits: 4, expectedAmount: 50 }] },
            lost: { items: [{ asin: 'L1', expectedAmount: 80 }, { asin: 'L2', expectedAmount: 0 }] },
            damaged: { items: [{ asin: 'D1', damagedUnits: 1, expectedAmount: 20 }] },
            underpaid: { items: [{ asin: 'U1', expectedAmount: 60 }] },
        } };
        expect(Refunzo.biggestClaims(answer, 3).map((c) => [c.kind, c.amount])).toEqual([['lost', 80], ['underpaid', 60], ['shipment', 50]]);
        expect(Refunzo.biggestClaims(null, 3)).toEqual([]);
    });

    test('topClaims: asks for the window and n per kind, cached per window', async () => {
        const { d, calls } = deps();
        const out = await Refunzo.topClaims('u1', 'US', { startDate: '2026-11-21', endDate: '2026-12-21' }, 2, d);
        expect(calls[0].body).toEqual({ sfUserId: 'sf-1', marketplaceId: 'ATVPDKIKX0DER', kinds: Refunzo.KINDS, from: '2026-11-21', to: '2026-12-21', itemsFrom: '2026-11-21', maxItems: 2 });
        expect(out.status).toBe('ok');
        expect(out.claims.map((c) => c.amount)).toEqual([100, 30]);
        await Refunzo.topClaims('u1', 'US', { startDate: '2026-11-21', endDate: '2026-12-21' }, 2, d);
        expect(calls).toHaveLength(1);
        await Refunzo.topClaims('u1', 'US', { startDate: '2026-12-01', endDate: '2026-12-21' }, 2, d);
        expect(calls).toHaveLength(2);
        const none = deps({ fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
        expect(await Refunzo.topClaims('u9', 'US', { startDate: '2026-11-21', endDate: '2026-12-21' }, 3, none.d)).toEqual({ status: 'not_connected', claims: [] });
    });

    test('usesRefunzo: a Refunzo account the seller opened, not a background one', async () => {
        const seen = [];
        const AppAccount = { exists: async (q) => { seen.push(q); return q.userId === 'yes' ? { _id: 1 } : null; } };
        expect(await Refunzo.usesRefunzo('yes', { AppAccount })).toBe(true);
        expect(await Refunzo.usesRefunzo('no', { AppAccount })).toBe(false);
        expect(seen[0]).toEqual({ userId: 'yes', app: 'refunzo', dataOnly: { $ne: true }, status: { $ne: 'failed' } });
    });

    test('read: no account, unknown marketplace, no eStore Factory id', async () => {
        const notFound = deps({ fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
        expect(await Refunzo.read('u1', 'US', {}, notFound.d)).toEqual({ status: 'not_connected', answer: null });
        expect(await Refunzo.read('u1', 'ZZ', {}, deps().d)).toEqual({ status: 'unavailable', answer: null });
        expect(await Refunzo.read('u1', 'US', {}, deps({ sfIdOf: async () => null }).d)).toEqual({ status: 'not_connected', answer: null });
    });

    test('read: Refunzo down = the last good copy, else unavailable', async () => {
        const { d, store } = deps();
        await Refunzo.read('u2', 'US', {}, d);
        for (const k of [...store.keys()]) if (k.endsWith(':fresh')) store.delete(k);
        const down = { ...d, fetch: async () => { throw new Error('ECONNREFUSED'); } };
        expect((await Refunzo.read('u2', 'US', {}, down)).status).toBe('ok');
        expect(await Refunzo.read('u3', 'US', {}, down)).toEqual({ status: 'unavailable', answer: null });
    });
});

describe('ReimbursementController.summaryFromRefunzo', () => {
    afterEach(() => jest.restoreAllMocks());

    test('the page: Refunzo claims for the tables (highest first, paged), days, open balances, no refunds-not-returned', async () => {
        const items = [{ asin: 'A1', expectedAmount: 5 }, { asin: 'A2', expectedAmount: 30 }];
        const answer = { ...ANSWER, kinds: { ...ANSWER.kinds, lost: { ...ANSWER.kinds.lost, items } } };
        const read = jest.spyOn(Refunzo, 'read').mockResolvedValue({ status: 'ok', answer });
        jest.spyOn(Refunzo, 'usesRefunzo').mockResolvedValue(true);
        const { summaryFromRefunzo } = require('../../controllers/finance/ReimbursementController.js');
        const out = await summaryFromRefunzo('u1', 'US', 1, 20, false);
        expect(read).toHaveBeenCalledWith('u1', 'US', { withItems: true });
        expect(out.source).toBe('refunzo');
        expect(out.refunzo).toMatchObject({ status: 'ok', state: 'ready', amazon: 'ok', usesRefunzo: true });
        expect(out.refundsNotReturned).toBeUndefined();
        expect(out.backendLostInventory).toMatchObject({ count: 2, itemCount: 2, totalExpectedAmount: 35, days: ANSWER.kinds.lost.days, open: [0, 0, 0] });
        expect(out.backendLostInventory.data.map((x) => x.asin)).toEqual(['A2', 'A1']);
        expect(out.backendLostInventory.pagination).toMatchObject({ totalItems: 2, totalPages: 1, hasMore: false });
        // one table asked for: the others carry money only
        const one = await summaryFromRefunzo('u1', 'US', 1, 20, false, 'damaged');
        expect(one.backendLostInventory.data).toEqual([]);
        expect(out.feeProtector.backendShipmentItems.totalExpectedAmount).toBe(100);
        expect(out.backendMissingInventory.totalExpectedAmount).toBe(12);
        expect(out.backendUnderpaid.totalExpectedAmount).toBe(3);
        expect(out.totalRecoverable).toBe(157);
        expect(out.discrepanciesFound).toBe(7);
    });

    test('nothing to show: zeros with the status for the page to explain; usesRefunzo failing = false', async () => {
        jest.spyOn(Refunzo, 'read').mockResolvedValue({ status: 'reconnect', answer: null });
        jest.spyOn(Refunzo, 'usesRefunzo').mockRejectedValue(new Error('db down'));
        const { summaryFromRefunzo } = require('../../controllers/finance/ReimbursementController.js');
        const out = await summaryFromRefunzo('u1', 'US', 1, 20, true);
        expect(Refunzo.read).toHaveBeenCalledWith('u1', 'US', { withItems: false });
        expect(out.refunzo).toMatchObject({ status: 'reconnect', usesRefunzo: false });
        expect(out.totalRecoverable).toBe(0);
        expect(out.pagination.summaryOnly).toBe(true);
        expect(out.backendUnderpaid).toMatchObject({ data: [], itemCount: 0, totalExpectedAmount: 0 });
    });
});

describe('ReimbursementController.getTopReimbursementClaims', () => {
    const OLD = process.env.ESF_REFUNZO_REIMBURSEMENTS;
    afterEach(() => { jest.restoreAllMocks(); if (OLD === undefined) delete process.env.ESF_REFUNZO_REIMBURSEMENTS; else process.env.ESF_REFUNZO_REIMBURSEMENTS = OLD; });
    const call = async (query) => {
        const { getTopReimbursementClaims } = require('../../controllers/finance/ReimbursementController.js');
        let body;
        const res = { status: () => res, json: (b) => { body = b; return res; } };
        await getTopReimbursementClaims({ userId: 'u1', country: 'US', query }, res, () => {});
        return body;
    };

    test('switch off: an empty list, Refunzo not asked', async () => {
        delete process.env.ESF_REFUNZO_REIMBURSEMENTS;
        const spy = jest.spyOn(Refunzo, 'topClaims');
        const body = await call({ startDate: '2026-12-01', endDate: '2026-12-21' });
        expect(body.data).toEqual({ status: 'off', claims: [] });
        expect(spy).not.toHaveBeenCalled();
    });

    test('switch on: the window asked for, top 3; a bad window = the last 30 days', async () => {
        process.env.ESF_REFUNZO_REIMBURSEMENTS = 'true';
        const claim = { kind: 'shipment', title: 'Shipment S1', amount: 9 };
        const spy = jest.spyOn(Refunzo, 'topClaims').mockResolvedValue({ status: 'ok', claims: [claim] });
        const body = await call({ startDate: '2026-12-01', endDate: '2026-12-21' });
        expect(spy).toHaveBeenCalledWith('u1', 'US', { startDate: '2026-12-01', endDate: '2026-12-21' }, 3);
        expect(body.data).toEqual({ status: 'ok', claims: [claim], startDate: '2026-12-01', endDate: '2026-12-21' });
        await call({ startDate: '2026-12-21', endDate: '2026-12-01' });
        const w = spy.mock.calls[1][2];
        expect(w.endDate).toBe(new Date().toISOString().slice(0, 10));
        await call({ startDate: 'x; drop', endDate: '2026-12-21' });
        expect(spy.mock.calls[2][2].endDate).toBe(w.endDate);
    });
});

describe('QMate in Refunzo mode', () => {
    afterEach(() => jest.restoreAllMocks());

    test('12-month estimates, the five biggest claims, and the Refunzo pitch', async () => {
        jest.spyOn(Refunzo, 'read').mockResolvedValue({ status: 'ok', answer: { ...ANSWER, kinds: { ...ANSWER.kinds, lost: { ...ANSWER.kinds.lost, open: [4, 1, 4] } } } });
        const top = jest.spyOn(Refunzo, 'topClaims').mockResolvedValue({ status: 'ok', claims: [
            { kind: 'shipment', label: 'Shipment Discrepancy', title: 'Shipment S1', detail: '4 units short', amount: 100, date: '2026-12-01' },
        ] });
        const Q = require('../../Services/AI/QMateReimbursementService.js');
        const out = await Q.getRecoverableFromRefunzo('u1', 'US', 15);
        expect(top.mock.calls[0][3]).toBe(5);
        const { startDate, endDate } = top.mock.calls[0][2];
        expect((new Date(endDate) - new Date(startDate)) / 86400000).toBe(365);
        expect(out.data).toMatchObject({ source: 'refunzo', period: 'last 12 months', estimated: true, recoverWith: Q.REFUNZO_PITCH });
        expect(out.data.biggestClaims).toEqual([{ category: 'Shipment Discrepancy', claim: 'Shipment S1', detail: '4 units short', date: '2026-12-01', expectedAmount: 100 }]);
        expect(out.data.shipmentDiscrepancy.items).toHaveLength(1);
        expect(out.data.lostInventory).toMatchObject({ totalAmount: 39, items: [] });
        expect(Q.REFUNZO_PITCH).toMatch(/commission on money recovered/);
    });
});
