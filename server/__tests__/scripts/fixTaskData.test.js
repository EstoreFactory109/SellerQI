const { planTaskFixes, STALE_DAYS } = require('../../scripts/fixTaskData.js');

const NOW = new Date('2026-12-03T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 864e5);
let n = 0;
const task = (o = {}) => ({ _id: `t${++n}`, status: 'pending', errorCategory: 'inventory', errorType: 'weeks_of_cover', asin: `B0${n}`, lastSeenAt: daysAgo(0.1), renderData: {}, ...o });
const fee = (o = {}) => task({ errorType: 'fba_fee_increase', asin: 'A1', renderData: { sku: 'S1', oldFee: 4.9, newFee: 152.06 }, ...o });
const ids = (plan) => plan.map((p) => p.task._id);
const run = (args) => planTaskFixes({ now: NOW, ...args });

describe('fees rule', () => {
    it('with a valid comparison, closes fee tasks the detector no longer raises and keeps real ones', () => {
        const bad = fee({ asin: 'A1' }); const real = fee({ asin: 'A2', renderData: { sku: 'S2', oldFee: 2.7, newFee: 3.6 } });
        const plan = run({ tasks: [bad, real], fees: { raisedAsins: new Set(['A2']), newestBySku: { S1: 2.77, S2: 3.6 } } });
        expect(ids(plan)).toEqual([bad._id]);
    });
    it('without a comparison yet, closes only a task whose new fee is not the own-store fee', () => {
        const crossStore = fee({}); const ownStore = fee({ asin: 'A2', renderData: { sku: 'S2', oldFee: 2.7, newFee: 3.6 } });
        const plan = run({ tasks: [crossStore, ownStore], fees: { raisedAsins: null, newestBySku: { S1: 2.77, S2: 3.6 } } });
        expect(ids(plan)).toEqual([crossStore._id]);
    });
    it('does nothing when there are no snapshots to judge by', () => {
        expect(run({ tasks: [fee()], fees: null })).toEqual([]);
    });
    it('never closes completed or in-progress work', () => {
        const plan = run({ tasks: [fee({ status: 'completed' }), fee({ status: 'in_progress' })], fees: { raisedAsins: new Set(), newestBySku: {} } });
        expect(plan).toEqual([]);
    });
});

describe('overlap rule', () => {
    const kw = (o = {}) => task({ errorCategory: 'sponsoredAds', errorType: 'wasted_spend_keyword', renderData: { keyword: 'Black Games', campaignId: 'c1', adGroupId: 'g1' }, ...o });
    const term = (o = {}) => task({ errorCategory: 'sponsoredAds', errorType: 'search_term_zero_sales', renderData: { keyword: 'black games', campaignId: 'c1', adGroupId: 'g1' }, ...o });
    it('closes a zero-sales term under a wasted keyword of the same campaign and ad group', () => {
        const t = term();
        expect(ids(run({ tasks: [kw(), t] }))).toEqual([t._id]);
    });
    it('keeps it under another campaign or ad group, or when the keyword is not flagged', () => {
        expect(run({ tasks: [kw(), term({ renderData: { keyword: 'black games', campaignId: 'c2', adGroupId: 'g1' } })] })).toEqual([]);
        expect(run({ tasks: [kw(), term({ renderData: { keyword: 'black games', campaignId: 'c1', adGroupId: 'g9' } })] })).toEqual([]);
        expect(run({ tasks: [term()] })).toEqual([]);
    });
});

describe('feedback rule', () => {
    const acct = () => task({ errorCategory: 'account', errorType: 'negativeFeedbacks', asin: 'ACCOUNT' });
    it('closes the account-level task only when per-order feedback is checked', () => {
        const a = acct();
        expect(ids(run({ tasks: [a], feedbackCovered: true }))).toEqual([a._id]);
        expect(run({ tasks: [acct()], feedbackCovered: false })).toEqual([]);
    });
});

describe('stale rule', () => {
    const old = (o = {}) => task({ lastSeenAt: daysAgo(STALE_DAYS + 5), ...o });
    const liveMarketplace = () => [task({ status: 'resolved' }), task({ lastSeenAt: daysAgo(0.2) })];
    it('closes pending tasks not seen for 21+ days in a marketplace that is being reconciled', () => {
        const t = old();
        expect(ids(run({ tasks: [...liveMarketplace(), t], rules: ['stale'] }))).toEqual([t._id]);
    });
    it('leaves a frozen marketplace alone (nothing seen recently, or never reconciled)', () => {
        expect(run({ tasks: [task({ status: 'resolved', lastSeenAt: daysAgo(40) }), old()], rules: ['stale'] })).toEqual([]);
        expect(run({ tasks: [task({ lastSeenAt: daysAgo(0.2) }), old()], rules: ['stale'] })).toEqual([]);
    });
    it('keeps in-progress work and fresh tasks', () => {
        expect(run({ tasks: [...liveMarketplace(), old({ status: 'in_progress' }), task({ lastSeenAt: daysAgo(5) })], rules: ['stale'] })).toEqual([]);
    });
    it('holds back a group that is almost entirely stale (looks like a data gap)', () => {
        const many = Array.from({ length: 20 }, () => old());
        expect(run({ tasks: [...liveMarketplace(), ...many], rules: ['stale'], sourceOf: () => 'inventory' })).toEqual([]);
    });
});

it('closes each task once even when two rules match', () => {
    const t = fee({ lastSeenAt: daysAgo(40) });
    const plan = run({ tasks: [task({ status: 'resolved' }), task({ lastSeenAt: daysAgo(0.1) }), t], fees: { raisedAsins: new Set(), newestBySku: {} } });
    expect(plan.filter((p) => p.task._id === t._id)).toHaveLength(1);
});
