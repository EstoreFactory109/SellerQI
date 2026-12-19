/**
 * Wasted-spend keywords: a keyword can sit twice in one ad group (e.g. under two match types). The group shows the keyword id,
 * match type and status of its first row by day, then keyword id, so the same rows always show the same id.
 */
const { byDateThenKeywordId, compareIds, groupKeywordRows } = require('../../utils/keywordGroups.js');

describe('keyword rows in a set order', () => {
    const rows = [
        { date: '2026-12-02', keyword: 'jeep top', campaignId: 1, adGroupId: 5, keywordId: 900, matchType: 'BROAD', cost: 2, adKeywordStatus: 'ENABLED' },
        { date: '2026-12-01', keyword: 'jeep top', campaignId: 1, adGroupId: 5, keywordId: 700, matchType: 'PHRASE', cost: 3, adKeywordStatus: 'ENABLED' },
        { date: '2026-12-01', keyword: 'jeep top', campaignId: 1, adGroupId: 5, keywordId: 300, matchType: 'EXACT', cost: 1, adKeywordStatus: 'ENABLED' },
    ];
    it('sorts by day, then keyword id, as the Mongo $sort does', () => {
        expect([...rows].sort(byDateThenKeywordId).map((r) => r.keywordId)).toEqual([300, 700, 900]);
    });
    it('picks the same keyword id and match type whatever order the rows come in', () => {
        const a = groupKeywordRows([...rows].sort(byDateThenKeywordId));
        const b = groupKeywordRows([...rows].reverse().sort(byDateThenKeywordId));
        expect(a).toEqual(b);
        expect(a[0]).toMatchObject({ keywordId: 300, matchType: 'EXACT', spend: 6 });
    });
    it('orders mixed id types as Mongo does: missing, then numbers, then text', () => {
        expect([7, 'x', null, 3].sort(compareIds)).toEqual([null, 3, 7, 'x']);
    });
});
