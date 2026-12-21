/**
 * Release 2: SellerQI's reimbursement tasks come from Refunzo's findings (ESF_REFUNZO_TASKS), one task per kind.
 */
const Refunzo = require('../../Services/Platform/RefunzoReimbursements.js');
const { detectRefunzoReimbursements } = require('../../Services/Calculations/kpi/Wave1Detectors.js');
const { runKpiDetectors, KPI_SOURCES } = require('../../Services/Calculations/kpi/index.js');
const { coverageSourceFor } = require('../../Services/Calculations/TaskReconcilePlanner.js');
const { moneyKindOf, MONEY_KIND } = require('../../Services/Calculations/TaskMoneyKind.js');

const NOW = new Date('2026-12-21T12:00:00Z');
const WINDOW = { startDate: '2025-12-21', endDate: '2026-12-21' };

const kind = (days, items = [], open = [0, 0, 0]) => ({ days, items, open });
const ANSWER = {
    state: 'ready', amazon: 'ok',
    kinds: {
        shipments: kind({ '2026-12-01': [900, 2, 900], '2025-01-01': [50, 1, 50] }, [
            { shipmentId: 'FBA1', discrepancyUnits: 40, expectedAmount: 600 },
            { shipmentId: 'FBA2', discrepancyUnits: 10, expectedAmount: 300 },
            { shipmentId: 'FBA3', discrepancyUnits: 0, expectedAmount: 0 },
        ]),
        lost: kind({}, [{ asin: 'B0LOST', discrepancyUnits: 3, expectedAmount: 45 }], [45, 1, 45]),
        damaged: kind({}),
        disposed: kind({ '2026-06-01': [20, 1, 20] }, [{ asin: 'B0DISP', disposedUnits: 2, expectedAmount: 20 }]),
        missing: kind({}),
        underpaid: kind({ '2026-11-02': [12.345, 3, 12.345] }, [
            { asin: 'U1', reimbursedUnits: 1, expectedAmount: 5 },
            { asin: 'U2', reimbursedUnits: 1, expectedAmount: 4 },
            { asin: 'U3', reimbursedUnits: 1, expectedAmount: 2 },
            { asin: 'U4', reimbursedUnits: 1, expectedAmount: 1 },
        ]),
    },
};

describe('RefunzoReimbursements.kindsForTasks', () => {
    it('gives each kind with money over the window its total, count and biggest claims, in page order', () => {
        const k = Refunzo.kindsForTasks(ANSWER, WINDOW, 3);
        expect(k.map((x) => x.key)).toEqual(['shipment', 'lost', 'disposed', 'underpaid']);
        const ship = k[0];
        // the 2025-01-01 claim is outside the 12 months
        expect(ship).toMatchObject({ label: 'Shipment Discrepancy', amount: 900, count: 2 });
        expect(ship.top.map((c) => c.title)).toEqual(['Shipment FBA1', 'Shipment FBA2']);
        expect(k[1]).toMatchObject({ key: 'lost', amount: 45, count: 1 }); // open balance, no day
        expect(k[3].amount).toBe(12.35);
        expect(k[3].top).toHaveLength(3);
        expect(k[3].top[0]).toMatchObject({ title: 'Underpaid: U1', amount: 5 });
    });

    it('is empty without an answer', () => {
        expect(Refunzo.kindsForTasks(null, WINDOW)).toEqual([]);
    });
});

describe('RefunzoReimbursements.forTasks', () => {
    const deps = (over = {}) => {
        const calls = [];
        return {
            calls,
            d: {
                internalUrl: () => 'https://refunzo.test/internal/v1',
                mintToken: () => 'tok',
                sfIdOf: async () => 'sf-1',
                marketplaceIdOf: (c) => ({ US: 'ATVPDKIKX0DER' }[c] || null),
                redis: () => null,
                now: () => NOW,
                fetch: async (url, init) => { calls.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ data: ANSWER }) }; },
                ...over,
            },
        };
    };

    it('asks Refunzo for the last 12 months with the 3 biggest claims of each kind', async () => {
        const { d, calls } = deps();
        const r = await Refunzo.forTasks('u1', 'US', d);
        expect(calls[0]).toMatchObject({ sfUserId: 'sf-1', marketplaceId: 'ATVPDKIKX0DER', from: '2025-12-21', to: '2026-12-21', itemsFrom: '2025-12-21', maxItems: 3 });
        expect(r.status).toBe('ok');
        expect(r.window).toEqual(WINDOW);
        expect(r.kinds.map((x) => x.key)).toEqual(['shipment', 'lost', 'disposed', 'underpaid']);
    });

    it('has no kinds when Refunzo has no account, or is still loading', async () => {
        const none = await Refunzo.forTasks('u1', 'US', deps({ fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) }).d);
        expect(none).toMatchObject({ status: 'not_connected', kinds: [] });
        const loading = await Refunzo.forTasks('u2', 'US', deps({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ data: { ...ANSWER, state: 'loading' } }) }) }).d);
        expect(loading).toMatchObject({ status: 'loading', kinds: [] });
    });
});

describe('detectRefunzoReimbursements', () => {
    const refunzo = (over = {}) => ({ status: 'ok', window: WINDOW, kinds: Refunzo.kindsForTasks(ANSWER, WINDOW, 3), usesRefunzo: false, ...over });

    it('makes one task per kind with the money, the claims and the biggest ones', () => {
        const r = detectRefunzoReimbursements({ refunzo: refunzo() });
        expect(r.covered).toBe(true);
        expect(r.tasks.map((t) => t.asin)).toEqual(['REFUNZO:shipment', 'REFUNZO:lost', 'REFUNZO:disposed', 'REFUNZO:underpaid']);
        const t = r.tasks[0];
        expect(t).toMatchObject({
            errorCategory: 'inventory', errorType: 'refunzo_reimbursement', productName: 'Shipment Discrepancy',
            amount: 900, amountIsEstimated: true, status: 'pending',
        });
        expect(t.error).toBe('Reimbursement | Shipment Discrepancy: Refunzo found 2 claims Amazon may owe you for in the last 12 months. Biggest: Shipment FBA1 (40 units short); Shipment FBA2 (10 units short).');
        expect(t.solution).toMatch(/commission on money recovered/);
        expect(t.renderData).toMatchObject({ kind: 'shipment', claims: 2, usesRefunzo: false, window: WINDOW });
        expect(t.renderData.top).toEqual([
            { title: 'Shipment FBA1', detail: '40 units short', amount: 600 },
            { title: 'Shipment FBA2', detail: '10 units short', amount: 300 },
        ]);
        expect(r.tasks[1].error).toMatch(/found 1 claim Amazon/);
    });

    it('tells a seller who already uses Refunzo to open it', () => {
        const r = detectRefunzoReimbursements({ refunzo: refunzo({ usesRefunzo: true }) });
        expect(r.tasks[0].solution).toBe('Open Refunzo to see every claim. Refunzo prepares and files them for you.');
        expect(r.tasks[0].renderData.usesRefunzo).toBe(true);
    });

    it('resolves nothing while Refunzo is loading or could not be asked', () => {
        for (const x of [null, refunzo({ status: 'unavailable', kinds: [] }), refunzo({ status: 'loading', kinds: [] })]) {
            expect(detectRefunzoReimbursements({ refunzo: x })).toEqual({ tasks: [], covered: false });
        }
    });

    it('has nothing to claim, but is covered, when the seller has no Refunzo account', () => {
        expect(detectRefunzoReimbursements({ refunzo: refunzo({ status: 'not_connected', kinds: [] }) })).toEqual({ tasks: [], covered: true });
    });

    it('asks the seller to reconnect Amazon when Amazon refused Refunzo access', () => {
        const r = detectRefunzoReimbursements({ refunzo: refunzo({ status: 'reconnect', kinds: [] }) });
        expect(r.covered).toBe(true);
        expect(r.tasks).toHaveLength(1);
        expect(r.tasks[0]).toMatchObject({
            asin: 'REFUNZO:reconnect', errorCategory: 'inventory', errorType: 'refunzo_reconnect', amount: 0, status: 'pending',
            error: 'Reimbursement | Reconnect Amazon: Amazon stopped giving us access, so Refunzo cannot look for money Amazon may owe you.',
        });
    });
});

describe('task pipeline with ESF_REFUNZO_TASKS', () => {
    const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString();
    // SellerQI's own inputs would make a lost/damaged task (B0OWN, 40 days ago) on their own.
    const data = (refunzoInput) => ({
        TotalProducts: [{ asin: 'B0OWN', sku: 'S1', price: '10', status: 'Active' }],
        KpiInputs: {
            waves: [1],
            lostDamaged: { fetchedAt: daysAgo(1), events: [{ asin: 'B0OWN', kind: 'lost', units: 2, at: daysAgo(40) }] },
            inboundShortage: { fetchedAt: daysAgo(1), shipments: [], reimbursedByFnsku: {}, reimbursementsRead: true },
            refundCheck: null,
            ...(refunzoInput === undefined ? {} : { refunzo: refunzoInput }),
        },
    });
    const before = process.env.ESF_REFUNZO_TASKS;
    afterEach(() => { if (before === undefined) delete process.env.ESF_REFUNZO_TASKS; else process.env.ESF_REFUNZO_TASKS = before; });

    it('switch off: SellerQI builds its own reimbursement tasks, as before', () => {
        delete process.env.ESF_REFUNZO_TASKS;
        const r = runKpiDetectors(data(), { country: 'US', now: NOW });
        const types = r.tasks.map((t) => t.errorType);
        expect(types).toContain('lost_damaged_unreimbursed');
        expect(types).not.toContain('refunzo_reimbursement');
        expect(r.coverage['kpi.refunzoReimbursement']).toBeUndefined();
    });

    it('switch on: only Refunzo\'s tasks, and SellerQI\'s old ones resolve once Refunzo answered', () => {
        process.env.ESF_REFUNZO_TASKS = 'true';
        const r = runKpiDetectors(data({ status: 'ok', window: WINDOW, kinds: Refunzo.kindsForTasks(ANSWER, WINDOW, 3), usesRefunzo: false }), { country: 'US', now: NOW });
        const types = r.tasks.map((t) => t.errorType);
        expect(types).not.toContain('lost_damaged_unreimbursed');
        expect(types).not.toContain('inbound_shortage');
        expect(types).not.toContain('refund_not_returned');
        expect(types.filter((t) => t === 'refunzo_reimbursement')).toHaveLength(4);
        for (const key of ['kpi.refunzoReimbursement', 'kpi.lostDamaged', 'kpi.inboundShortage', 'kpi.refundNotReturned']) expect(r.coverage[key]).toBe(true);
    });

    it('switch on, Refunzo not answering: no tasks and nothing resolved', () => {
        process.env.ESF_REFUNZO_TASKS = 'true';
        const r = runKpiDetectors(data(null), { country: 'US', now: NOW });
        expect(r.tasks.map((t) => t.errorType)).not.toContain('lost_damaged_unreimbursed');
        for (const key of ['kpi.refunzoReimbursement', 'kpi.lostDamaged', 'kpi.inboundShortage', 'kpi.refundNotReturned']) expect(r.coverage[key]).toBe(false);
    });

    it('the reconcile planner and the money kinds know the new task', () => {
        expect(KPI_SOURCES['inventory:refunzo_reimbursement']).toBe('kpi.refunzoReimbursement');
        expect(coverageSourceFor('inventory', 'refunzo_reimbursement')).toBe('kpi.refunzoReimbursement');
        expect(KPI_SOURCES['inventory:refunzo_reconnect']).toBe('kpi.refunzoReimbursement');
        expect(coverageSourceFor('inventory', 'refunzo_reconnect')).toBe('kpi.refunzoReimbursement');
        expect(moneyKindOf({ errorType: 'refunzo_reimbursement' })).toBe(MONEY_KIND.ONE_TIME);
    });
});
