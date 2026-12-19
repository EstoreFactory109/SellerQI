/**
 * The search-term aggregations of Campaign Audit (zero sales, auto campaign insights) and the product page (zero sales), done
 * in Node over daily search-term rows exactly as their Mongo pipelines do them: same grouping key, labels from the earliest row
 * (FIRST_ROW_ACC), $sum like Mongo's (preciseSum) rounded to cents before the rates (AFTER_GROUP_STAGES), filters, sort and paging,
 * $round like Mongo's. Used when the rows come from Bid Bison (ESF_SHARED_ADS=owner); the pipelines stay for SellerQI's own data.
 * The pipelines use FIRST_ROW_ACC and AFTER_GROUP_STAGES too, so both ways give the same answer whatever order the rows come in
 * (Mongo unwinds in storage order: $first and an uncut $sum could differ at an exact half cent, e.g. CPC 0.81 vs 0.82).
 */
const { preciseSum } = require('./preciseSum.js');
const { mongoRound } = require('./mongoRound.js');

const val = (v) => (v === undefined ? null : v);
const r2 = (v) => mongoRound(v, 2);

const orNull = (field) => ({ $ifNull: [`$searchTermData.${field}`, null] });

/**
 * $group accumulator: the label fields of the earliest row (by day, then keyword, campaign name, ad group name), the same on
 * every build. Replaces $first, whose row depends on Mongo's storage order.
 */
const FIRST_ROW_ACC = { $min: { d: orNull('date'), k: orNull('keyword'), c: orNull('campaignName'), a: orNull('adGroupName') } };

/** Right after that $group: the labels from `_firstRow`, and sales and spend rounded to cents before any filter or rate. */
const AFTER_GROUP_STAGES = [
    {
        $addFields: {
            keyword: '$_firstRow.k', campaignName: '$_firstRow.c', adGroupName: '$_firstRow.a',
            sales: { $round: ['$sales', 2] }, spend: { $round: ['$spend', 2] },
        },
    },
    { $unset: '_firstRow' },
];

// BSON order of the values these rows hold: null, then numbers, then strings (by UTF-8 bytes, as Mongo's simple collation).
const rank = (v) => (v === null || v === undefined ? 0 : typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3);
function bsonCompare(a, b) {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return 0;
    if (ra === 1) return a - b;
    return Buffer.compare(Buffer.from(String(a), 'utf8'), Buffer.from(String(b), 'utf8'));
}

/** FIRST_ROW_ACC's order: day, keyword, campaign name, ad group name. */
function earlierRow(a, b) {
    for (const f of ['date', 'keyword', 'campaignName', 'adGroupName']) {
        const c = bsonCompare(val(a[f]), val(b[f]));
        if (c) return c;
    }
    return 0;
}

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
                searchTerm: val(r.searchTerm), campaignId: val(r.campaignId), adGroupId: val(r.adGroupId), _first: r,
                _sales: [], _spend: [], _clicks: [], _impressions: [],
            };
            groups.set(key, g);
        } else if (earlierRow(r, g._first) < 0) {
            g._first = r;
        }
        g._sales.push(r.sales ?? 0);
        g._spend.push(r.spend ?? 0);
        g._clicks.push(r.clicks ?? 0);
        g._impressions.push(r.impressions ?? 0);
    }
    return [...groups.values()].map(({ _first, _sales, _spend, _clicks, _impressions, ...g }) => {
        const sales = r2(preciseSum(_sales));
        const spend = r2(preciseSum(_spend));
        const clicks = preciseSum(_clicks);
        const impressions = preciseSum(_impressions);
        return {
            searchTerm: g.searchTerm, keyword: val(_first.keyword), campaignName: val(_first.campaignName), campaignId: g.campaignId,
            adGroupName: val(_first.adGroupName), adGroupId: g.adGroupId, sales, spend, clicks, impressions,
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

/** Ties on the sorted figure are put in the order of SEARCH_TERM_TIE_BREAK (the group key), so pages never swap rows. */
const TIE_BREAK = { searchTerm: 1, campaignId: 1, adGroupId: 1, adGroupName: 1 };
const sortDesc = (groups, field) => [...groups].sort((a, b) => (b[field] - a[field])
    || bsonCompare(val(a.searchTerm), val(b.searchTerm)) || bsonCompare(val(a.campaignId), val(b.campaignId))
    || bsonCompare(val(a.adGroupId), val(b.adGroupId)) || bsonCompare(val(a.adGroupName), val(b.adGroupName)));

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

module.exports = { FIRST_ROW_ACC, AFTER_GROUP_STAGES, TIE_BREAK, bsonCompare, rowsByDay, groupSearchTermRows, negatedKeysOf, zeroSalesPage, autoInsightsPage, mongoLower, mongoTrim };
