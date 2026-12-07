/**
 * The Dashboard's "Top things to fix" money is today's, not the scheduled record's.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
const { refreshStoredOpportunities } = require('../../../Services/Calculations/TopOpportunitiesResolver.js');
const { buildDeterministicSelections } = require('../../../Services/AI/TopOpportunitiesService.js');

const group = (id, totalAmount, count = 1, over = {}) => ({ id, category: 'inventory', issueType: id, title: `Title ${id}`, totalAmount, count, confidence: 'measured', action: `Fix ${id}`, ...over });
const card = (id, amount, over = {}) => ({ candidateId: id, rank: 1, category: 'inventory', issueType: id, title: `Old ${id}`, amount, count: 1, why: 'AI prose about the issue.', action: `Fix ${id}`, ...over });
const run = (args) => refreshStoredOpportunities({ country: 'US', buildDeterministic: buildDeterministicSelections, ...args });

const STORED = { potentialProfitImpact: 155.12, capitalTiedUp: 100, totalEstimatedRecovery: 155.12, opportunities: [card('a', 25), card('b', 59.96), card('c', 35.36), card('d', 34.8), card('e', 0), card('f', 0)] };
// live ranking order: biggest first
const ALL_LIVE = [group('g', 457.35, 46), group('b', 59.96), group('c', 35.36), group('a', 25), group('e', 0), group('f', 0)];

describe('refreshStoredOpportunities', () => {
    it('the headline is the live per-product rollup, not the sum of the cards', () => {
        const r = run({ stored: STORED, liveGroups: ALL_LIVE, rollup: { success: true, potentialProfitImpact: 1754.96, capitalTiedUp: 36455.37 } });
        expect(r.potentialProfitImpact).toBe(1754.96);
        expect(r.capitalTiedUp).toBe(36455.37);
        expect(r.headlineStale).toBe(false);
    });

    it('adds the live Tasks-page total separately from the internal rollup', () => {
        const r = run({
            stored: STORED,
            liveGroups: ALL_LIVE,
            liveTotalRecoverableAmount: 1994.95,
            rollup: { success: true, potentialProfitImpact: 1754.96, capitalTiedUp: 36455.37 }
        });
        expect(r.totalRecoverableAmount).toBe(1994.95);
        expect(r.potentialProfitImpact).toBe(1754.96);
    });

    it('drops a card whose group has no open task left and tops the list up from the live ranking', () => {
        const r = run({ stored: STORED, liveGroups: ALL_LIVE, rollup: { success: true, potentialProfitImpact: 1, capitalTiedUp: 0 } });
        const ids = r.opportunities.map((o) => o.candidateId);
        expect(ids).not.toContain('d'); // the closed fee-increase card
        expect(ids).toContain('g');     // the ads waste found later
        expect(r.opportunities.length).toBe(6);
        expect(ids[0]).toBe('g'); // the live ranking puts the biggest first once the set changed
        expect(r.opportunities.map((o) => o.rank)).toEqual(r.opportunities.map((_, i) => i + 1));
    });

    it('every card gets the plain "N item(s) affected" line, changed or not', () => {
        const live = [group('a', 25), group('b', 80), group('c', 35.36), group('e', 0), group('f', 0)];
        const r = run({ stored: STORED, liveGroups: live, rollup: { success: true, potentialProfitImpact: 1, capitalTiedUp: 0 } });
        const a = r.opportunities.find((o) => o.candidateId === 'a');
        const b = r.opportunities.find((o) => o.candidateId === 'b');
        expect(a.why).toMatch(/^1 item\(s\) affected, with about .*25\.00 recoverable\.$/);
        expect(b.amount).toBe(80);
        expect(b.why).toMatch(/80/);
        expect(r.opportunities.some((o) => o.why === 'AI prose about the issue.')).toBe(false);
    });

    it('an unchanged set in the wrong stored order is shown biggest first (Buoy Up, 7 Dec)', () => {
        const ids = ['oos', 'nosales', 'kw', 'acos', 'refund', 'pacos'];
        const amounts = [700.99, 512.61, 255.05, 379.53, 49.6, 113.86];
        const stored = { opportunities: ids.map((id, i) => card(id, amounts[i], { rank: i + 1 })) };
        const live = ids.map((id, i) => group(id, amounts[i])).sort((a, b) => b.totalAmount - a.totalAmount);
        const r = run({ stored, liveGroups: live, rollup: { success: true, potentialProfitImpact: 1, capitalTiedUp: 0 } });
        expect(r.opportunities.map((o) => o.amount)).toEqual([700.99, 512.61, 379.53, 255.05, 113.86, 49.6]);
        expect(r.opportunities.map((o) => o.rank)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(r.totalEstimatedRecovery).toBe(2011.64);
    });

    it('a failed rollup keeps the stored figure and says it may be old', () => {
        const r = run({ stored: STORED, liveGroups: ALL_LIVE, rollup: { success: false } });
        expect(r.potentialProfitImpact).toBe(155.12);
        expect(r.headlineStale).toBe(true);
    });

    it('without live groups the stored cards are left as they are', () => {
        const r = run({ stored: STORED, liveGroups: null, rollup: { success: true, potentialProfitImpact: 5, capitalTiedUp: 0 } });
        expect(r.opportunities).toEqual(STORED.opportunities);
        expect(r.potentialProfitImpact).toBe(5);
    });
});
