/**
 * The keyword aggregations of Campaign Audit and the product page (wasted spend, top performing), done in Node over daily
 * keyword rows, exactly as their Mongo pipelines do them: same grouping key, $first / $last in row order, $sum like Mongo's
 * (preciseSum), rates, filters, sort and paging, $round like Mongo's. Used when the rows come from Bid Bison
 * (ESF_SHARED_ADS=owner); the pipelines stay for SellerQI's own data.
 */
const { preciseSum } = require('./preciseSum.js');
const { mongoRound } = require('./mongoRound.js');

const val = (v) => (v === undefined ? null : v);

/** $group by keyword, campaignId and adGroupId (else adGroupName). `settleCutoff`: spend of days before it is settledSpend. */
function groupKeywordRows(rows, { settleCutoff = null } = {}) {
    const groups = new Map();
    for (const r of rows) {
        const adGroupKey = r.adGroupId ?? r.adGroupName ?? null;
        const key = JSON.stringify([val(r.keyword), val(r.campaignId), val(adGroupKey)]);
        let g = groups.get(key);
        if (!g) {
            g = {
                keyword: val(r.keyword), keywordId: val(r.keywordId), campaignName: val(r.campaignName), campaignId: val(r.campaignId),
                adGroupName: val(r.adGroupName), adGroupId: val(r.adGroupId), matchType: val(r.matchType),
                _spend: [], _settled: [], _sales: [], _impressions: [], _clicks: [], status: null,
            };
            groups.set(key, g);
        }
        g.status = val(r.adKeywordStatus);
        g._spend.push(r.cost ?? 0);
        g._settled.push(settleCutoff != null && r.date != null && r.date < settleCutoff ? (r.cost ?? 0) : 0);
        g._sales.push(r.attributedSales30d ?? 0);
        g._impressions.push(r.impressions ?? 0);
        g._clicks.push(r.clicks ?? 0);
    }
    return [...groups.values()].map(({ _spend, _settled, _sales, _impressions, _clicks, ...g }) => {
        const spend = preciseSum(_spend);
        const sales = preciseSum(_sales);
        const impressions = preciseSum(_impressions);
        const clicks = preciseSum(_clicks);
        return {
            ...g, spend, settledSpend: preciseSum(_settled), sales, impressions, clicks,
            acos: sales > 0 ? (spend / sales) * 100 : 0,
            ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
            cpc: clicks > 0 ? spend / clicks : 0,
            roas: spend > 0 ? sales / spend : 0,
        };
    });
}

/** $sort (descending on `field`), $facet count / total spend / one page, $project with $round to 2. */
function pageOfGroups(groups, { sortField, skip, limit, withStatus = false, withAcos = false }) {
    const sorted = [...groups].sort((a, b) => b[sortField] - a[sortField]);
    const r2 = (v) => mongoRound(v, 2);
    const data = sorted.slice(skip, skip + limit).map((g) => ({
        keyword: g.keyword, keywordId: g.keywordId, campaignName: g.campaignName ?? 'Unknown Campaign', campaignId: g.campaignId,
        adGroupName: g.adGroupName, adGroupId: g.adGroupId, matchType: g.matchType,
        ...(withStatus ? { status: g.status } : {}),
        spend: r2(g.spend), sales: r2(g.sales), impressions: g.impressions, clicks: g.clicks,
        ...(withAcos ? { acos: r2(g.acos) } : {}),
        ctr: r2(g.ctr), cpc: r2(g.cpc), roas: r2(g.roas),
    }));
    return { total: sorted.length, totalSpend: preciseSum(sorted.map((g) => g.spend)), data };
}

module.exports = { groupKeywordRows, pageOfGroups };
