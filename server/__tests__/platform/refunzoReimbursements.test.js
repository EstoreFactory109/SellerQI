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

    test('read: asks Refunzo once, then answers from the cache', async () => {
        const { d, calls } = deps();
        const first = await Refunzo.read('u1', 'US', { withItems: true }, d);
        expect(first.status).toBe('ok');
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('https://refunzo.test/internal/v1/data/reimbursements');
        expect(calls[0].body).toEqual({ sfUserId: 'sf-1', marketplaceId: 'ATVPDKIKX0DER', kinds: Refunzo.KINDS, maxItems: Refunzo.MAX_ITEMS });
        const again = await Refunzo.read('u1', 'US', { withItems: true }, d);
        expect(again.answer.region).toBe('USA');
        expect(calls).toHaveLength(1);
        await Refunzo.read('u1', 'US', { withItems: false }, d);
        expect(calls[1].body.maxItems).toBe(0);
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

    test('builds the page blocks from Refunzo, with days and no refunds-not-returned', async () => {
        jest.spyOn(Refunzo, 'read').mockResolvedValue({ status: 'ok', answer: ANSWER });
        const { summaryFromRefunzo } = require('../../controllers/finance/ReimbursementController.js');
        const out = await summaryFromRefunzo('u1', 'US', 1, 1, false, null);
        expect(out.source).toBe('refunzo');
        expect(out.refunzo).toMatchObject({ status: 'ok', state: 'ready', amazon: 'ok' });
        expect(out.refundsNotReturned).toBeUndefined();
        expect(out.backendLostInventory).toMatchObject({ itemCount: 2, totalExpectedAmount: 35, days: ANSWER.kinds.lost.days });
        expect(out.backendLostInventory.data.map((i) => i.id)).toEqual(['l1']);
        expect(out.backendLostInventory.pagination).toMatchObject({ totalItems: 2, totalPages: 2, hasMore: true });
        expect(out.feeProtector.backendShipmentItems.totalExpectedAmount).toBe(100);
        expect(out.backendMissingInventory.totalExpectedAmount).toBe(12);
        expect(out.backendUnderpaid.totalExpectedAmount).toBe(3);
        expect(out.totalRecoverable).toBe(157);
        expect(out.discrepanciesFound).toBe(7);
    });

    test('summary only and one category: no claims listed but that category', async () => {
        jest.spyOn(Refunzo, 'read').mockResolvedValue({ status: 'ok', answer: ANSWER });
        const { summaryFromRefunzo } = require('../../controllers/finance/ReimbursementController.js');
        const summary = await summaryFromRefunzo('u1', 'US', 1, 20, true, null);
        expect(summary.backendLostInventory.data).toEqual([]);
        expect(summary.pagination.summaryOnly).toBe(true);
        const lostOnly = await summaryFromRefunzo('u1', 'US', 1, 20, false, 'lost');
        expect(lostOnly.backendLostInventory.data).toHaveLength(2);
        expect(lostOnly.feeProtector.backendShipmentItems.data).toEqual([]);
    });

    test('nothing to show: zeros with the status for the page to explain', async () => {
        jest.spyOn(Refunzo, 'read').mockResolvedValue({ status: 'reconnect', answer: null });
        const { summaryFromRefunzo } = require('../../controllers/finance/ReimbursementController.js');
        const out = await summaryFromRefunzo('u1', 'US', 1, 20, false, null);
        expect(out.refunzo.status).toBe('reconnect');
        expect(out.totalRecoverable).toBe(0);
        expect(out.backendUnderpaid).toMatchObject({ data: [], itemCount: 0, totalExpectedAmount: 0 });
    });
});
