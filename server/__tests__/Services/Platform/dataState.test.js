/**
 * Central fetch: one window per data type and one "data up to" date for all three apps (Services/Platform/DataState.js).
 */
const assert = require('assert/strict');
const DataState = require('../../../Services/Platform/DataState.js');

const q = (doc) => ({ sort: () => ({ select: () => ({ lean: async () => doc }) }) });
const lean = (v) => ({ lean: async () => v, select: () => ({ lean: async () => v }) });

describe('DataState', () => {
    it('has the decided windows, each can be overridden', () => {
        assert.deepEqual(DataState.windows({}), { orders: 365, finance: 365, fees: 365, ads: 60, ledger: 365, reimbursements: 365, shipments: 365 });
        assert.equal(DataState.windows({ ESF_WINDOW_ADS_DAYS: '90' }).ads, 90);
        assert.equal(DataState.windows({ ESF_WINDOW_ADS_DAYS: 'x' }).ads, 60);
    });

    it('takes the oldest complete day of the kinds the seller has', () => {
        const y = '2026-12-17';
        assert.equal(DataState.throughOf({ finance: '2026-12-17', ads: '2026-12-16', refunds: '2026-12-17' }, y), '2026-12-16');
        assert.equal(DataState.throughOf({ finance: '2026-12-17', ads: null, refunds: null }, y), '2026-12-17');
        assert.equal(DataState.throughOf({ finance: '2026-12-18', ads: null, refunds: null }, y), '2026-12-17', 'never past yesterday');
        assert.equal(DataState.throughOf({ finance: '2026-12-17', ads: '2026-11-01', refunds: null }, y), '2026-12-17', 'a broken kind does not hold everyone back');
        assert.equal(DataState.throughOf({ finance: null, ads: '2026-12-17' }, y), null, 'no SellerQI data yet');
    });

    it('sends data.state to each ready app account only when the date changed', async () => {
        const saved = process.env.ESF_DATA_STATE;
        process.env.ESF_DATA_STATE = 'true';
        try {
            const user = '64b000000000000000000001';
            const sent = [];
            const states = new Map();
            const deps = {
                AppAccount: { find: () => lean([{ userId: user, app: 'bidbison' }, { userId: user, app: 'refunzo' }]) },
                Seller: { findOne: () => lean({ sellerAccount: [{ country: 'US', region: 'NA' }, { country: 'US', region: 'NA' }] }) },
                State: {
                    findOne: (w) => lean(states.get(w.country) || null),
                    updateOne: async (w, u) => { states.set(w.country, { ...(states.get(w.country) || {}), ...u.$set }); },
                },
                Outbox: { add: async (m) => { sent.push(m); } },
                DailySkuFinance: { findOne: () => q({ date: '2026-12-01' }) },
                PPCMetrics: { findOne: () => q(null) },
                LedgerSummaryViewItem: { findOne: () => q(null) },
                LedgerSummaryView: { findOne: () => q(null) },
            };
            const first = await DataState.sweep(deps);
            assert.deepEqual(first, { checked: 1, sent: 1 });
            assert.deepEqual(sent.map((m) => [m.app, m.type, m.data.country]), [['bidbison', 'data.state', 'US'], ['refunzo', 'data.state', 'US']]);
            assert.equal(states.get('US').through, '2026-12-01');
            const again = await DataState.sweep(deps);
            assert.deepEqual(again, { checked: 1, sent: 0 });
        } finally {
            if (saved === undefined) delete process.env.ESF_DATA_STATE; else process.env.ESF_DATA_STATE = saved;
        }
    });

    it('holds tasks only while a kind is half-arrived', () => {
        assert.equal(DataState.kindsInStep({ finance: '2026-12-17', ads: '2026-12-16', refunds: '2026-12-17' }), true);
        assert.equal(DataState.kindsInStep({ finance: '2026-12-17', ads: '2026-12-14', refunds: null }), false);
        assert.equal(DataState.kindsInStep({ finance: '2026-12-17', ads: '2026-11-01', refunds: null }), true, 'broken, not late');
        assert.equal(DataState.kindsInStep({ finance: '2026-12-17', ads: null, refunds: null }), true);
    });

    it('reads the refunds date from the newest ledger rows, the old single document only when there are none', async () => {
        const base = { DailySkuFinance: { findOne: () => q({ date: '2026-12-17' }) }, PPCMetrics: { findOne: () => q(null) } };
        const fromItems = await DataState.kindsFor('u', 'US', 'NA', { ...base,
            LedgerSummaryViewItem: { findOne: () => q({ createdAt: new Date('2026-12-17T20:00:00Z') }) },
            LedgerSummaryView: { findOne: () => { throw new Error('not read'); } } });
        assert.equal(fromItems.refunds, '2026-12-16');
        const fromOld = await DataState.kindsFor('u', 'US', 'NA', { ...base,
            LedgerSummaryViewItem: { findOne: () => q(null) },
            LedgerSummaryView: { findOne: () => q({ updatedAt: new Date('2026-12-10T20:00:00Z') }) } });
        assert.equal(fromOld.refunds, '2026-12-09');
    });

    describe('holdTasks', () => {
        const late = { DailySkuFinance: { findOne: () => q({ date: '2026-12-17' }) }, PPCMetrics: { findOne: () => q({ metricDate: '2026-12-13' }) },
            LedgerSummaryViewItem: { findOne: () => q(null) }, LedgerSummaryView: { findOne: () => q(null) } };
        const stateStore = () => {
            let doc = null;
            return { get: () => doc, findOne: () => lean(doc), updateOne: async (w, u) => { doc = { ...(doc || {}), ...u.$set }; } };
        };
        const T0 = Date.parse('2026-12-18T00:00:00Z');

        it('holds while a kind is late, at most 48 hours, then builds', async () => {
            const State = stateStore();
            const deps = { ...late, force: true, State, Task: { exists: async () => true }, now: () => T0 };
            assert.equal((await DataState.holdTasks('u', 'US', 'NA', deps)).hold, true);
            assert.equal(new Date(State.get().tasksHeldSince).getTime(), T0);
            assert.equal((await DataState.holdTasks('u', 'US', 'NA', { ...deps, now: () => T0 + 47 * 3600000 })).hold, true);
            const after = await DataState.holdTasks('u', 'US', 'NA', { ...deps, now: () => T0 + 48 * 3600000 });
            assert.deepEqual([after.hold, after.reason], [false, 'waited_too_long']);
        });

        it('never holds an account with no tasks yet, and clears the hold once the data is in step', async () => {
            const State = stateStore();
            const first = await DataState.holdTasks('u', 'US', 'NA', { ...late, force: true, State, Task: { exists: async () => false } });
            assert.deepEqual([first.hold, first.reason], [false, 'no_tasks_yet']);
            await State.updateOne({}, { $set: { tasksHeldSince: new Date(T0) } });
            const inStep = { ...late, PPCMetrics: { findOne: () => q({ metricDate: '2026-12-17' }) } };
            const ok = await DataState.holdTasks('u', 'US', 'NA', { ...inStep, force: true, State, Task: { exists: async () => true } });
            assert.equal(ok.hold, false);
            assert.equal(State.get().tasksHeldSince, null);
        });

        it('is off unless ESF_TASKS_WAIT_FOR_DATA is on', async () => {
            delete process.env.ESF_TASKS_WAIT_FOR_DATA;
            assert.deepEqual(await DataState.holdTasks('u', 'US', 'NA', {}), { hold: false, reason: 'off' });
        });
    });

    it('is off by default', async () => {
        delete process.env.ESF_DATA_STATE;
        assert.deepEqual(await DataState.sweep({}), { checked: 0, sent: 0 });
    });
});
