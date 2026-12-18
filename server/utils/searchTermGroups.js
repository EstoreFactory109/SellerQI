/**
 * The search-term aggregations of Campaign Audit (zero sales, auto campaign insights) and the product page (zero sales), done
 * in Node over daily search-term rows exactly as their Mongo pipelines do them: same grouping key, $first in row order, $sum like
 * Mongo's (preciseSum), rates, filters, sort and paging, $round like Mongo's. Used when the rows come from Bid Bison
 * (ESF_SHARED_ADS=owner); the pipelines stay for SellerQI's own data.
 */
const { preciseSum } = require('./preciseSum.js');
const { mongoRound } = require('./mongoRound.js');

const val = (v) => (v === undefined ? null : v);
const r2 = (v) => mongoRound(v, 2);

/** Mongo's $toLower: ASCII letters only. */
const mongoLower = (s) => String(s).replace(/[A-Z]/g, (c) => c.toLowerCase());

// Mongo's $trim default characters.
const TRIM_CHARS = '\u0000 \u0009\u000A\u000B\u000C\u000D                 　';
const TRIM_RE = new RegExp(`^[${TRIM_CHARS}]+|[${TRIM_CHARS}]+$`, 'g');
const mongoTrim = (s) => String(s).replace(TRIM_RE, '');

/** Rows in the order the pipeline unwinds them: by day, keeping each day's own order. */
function rowsByDay(docs) {
    return docs.flatMap((d) => d.searchTermData || [])
        .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
}

/** $group by searchTerm, campaignId and adGroupId (else adGroupName), with the rates the pipelines add. */
function groupSearchTermRows(rows) {
    const groups = new Map();
    for (const r of rows) {
        const adGroupKey = r.adGroupId ?? r.adGroupName ?? null;
        const key = JSON.stringify([val(r.searchTerm), val(r.campaignId), val(adGroupKey)]);
        let g = groups.get(key);
        if (!g) {
            g = {
                searchTerm: val(r.searchTerm), keyword: val(r.keyword), campaignName: val(r.campaignName), campaignId: val(r.campaignId),
                adGroupName: val(r.adGroupName), adGroupId: val(r.adGroupId),
                _sales: [], _spend: [], _clicks: [], _impressions: [],
            };
            groups.set(key, g);
        }
        g._sales.push(r.sales ?? 0);
        g._spend.push(r.spend ?? 0);
        g._clicks.push(r.clicks ?? 0);
        g._impressions.push(r.impressions ?? 0);
    }
    return [...groups.values()].map(({ _sales, _spend, _clicks, _impressions, ...g }) => {
        const sales = preciseSum(_sales);
        const spend = preciseSum(_spend);
        const clicks = preciseSum(_clicks);
        const impressions = preciseSum(_impressions);
        return {
            ...g, sales, spend, clicks, impressions,
            acos: sales > 0 ? (spend / sales) * 100 : 0,
            ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
            cpc: clicks > 0 ? spend / clicks : 0,
            roas: spend > 0 ? sales / spend : 0,
        };
    });
}

/** The negative-keyword keys of a group, as the zero-sales pipeline builds them (`campaign|adGroup|term`, `campaign||term`). */
function negatedKeysOf(g) {
    const term = mongoLower(mongoTrim(g.searchTerm ?? ''));
    const cid = String(g.campaignId ?? '');
    return [`${cid}|${String(g.adGroupId ?? '')}|${term}`, `${cid}||${term}`];
}

const sortDesc = (groups, field) => [...groups].sort((a, b) => b[field] - a[field]);

/** One page of zero-sales groups, projected as the zero-sales pipelines project them. */
function zeroSalesPage(groups, { skip, limit }) {
    const sorted = sortDesc(groups, 'spend');
    return {
        total: sorted.length,
        totalSpend: preciseSum(sorted.map((g) => g.spend)),
        data: sorted.slice(skip, skip + limit).map((g) => ({
            searchTerm: g.searchTerm, keyword: g.keyword, campaignName: g.campaignName ?? 'Unknown Campaign', campaignId: g.campaignId,
            adGroupName: g.adGroupName, adGroupId: g.adGroupId, clicks: g.clicks,
            spend: r2(g.spend), sales: r2(g.sales), impressions: g.impressions, ctr: r2(g.ctr), cpc: r2(g.cpc),
        })),
    };
}

/** One page of auto campaign insight groups, projected as that pipeline projects them. */
function autoInsightsPage(groups, { skip, limit }) {
    const sorted = sortDesc(groups, 'sales');
    return {
        total: sorted.length,
        data: sorted.slice(skip, skip + limit).map((g) => ({
            searchTerm: g.searchTerm, keyword: g.keyword ?? '', campaignName: g.campaignName ?? 'Unknown Campaign', campaignId: g.campaignId,
            adGroupName: g.adGroupName, adGroupId: g.adGroupId,
            sales: r2(g.sales), spend: r2(g.spend), clicks: g.clicks, impressions: g.impressions,
            acos: r2(g.acos), ctr: r2(g.ctr), cpc: r2(g.cpc), roas: r2(g.roas),
            action: 'Migrate to Manual Campaign',
        })),
    };
}

module.exports = { rowsByDay, groupSearchTermRows, negatedKeysOf, zeroSalesPage, autoInsightsPage, mongoLower, mongoTrim };
