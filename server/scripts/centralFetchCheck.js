#!/usr/bin/env node
/**
 * centralFetchCheck.js — the "same data" check of the central fetch (plan: Same data guarantee).
 *
 * READ ONLY. Saves, for chosen accounts, the numbers SellerQI shows per marketplace and
 * date range, and SellerQI's task list, so a save taken before a switch (own -> shared)
 * can be compared with one taken after it. Any difference stops the switch.
 *
 *   Save:    node server/scripts/centralFetchCheck.js --emails=a@x.com,b@y.com --out=/path/before.json
 *            (or --user-ids=<id>,<id>; optional --today=YYYY-MM-DD so before and after use the same days)
 *   Compare: node server/scripts/centralFetchCheck.js --diff --before=before.json --after=after.json
 *
 * Ranges: last 7, 30 and 90 days before --today, and the last full calendar month.
 * Per range: sales, units, orders (DailySkuFinance), ad spend and ad sales (PPCMetrics),
 * reimbursements (FBAReimbursements, by approval date). Tasks: type, identity key, amount.
 * Readers (--readers, default on): the output of the same read functions SellerQI's pages,
 * tasks and emails call for Ads (KPI summary, keywords, search terms, campaigns, per-product
 * Ads) and refunds (reimbursements, ledger summary, ledger detail, shipments), kept as a
 * signature: rows per list and the sum of every number field. When the direct read from
 * BidBison / Refunzo replaces a stored copy, these must not move.
 * Build (--build, default on): the dashboard analysis and the task list computed from the data as read now, in preview
 * mode (analyseData persistTasks false), so a switch shows at once, not after the next daily run.
 * Nothing is written to any database.
 */
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

function arg(name, def = undefined) {
    const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
    if (hit) return hit.split('=').slice(1).join('=');
    return process.argv.includes(`--${name}`) ? true : def;
}

const DAY = 86400000;
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The fixed ranges, as inclusive YYYY-MM-DD pairs, ending the day before `today`. */
function rangesFor(today) {
    const t = Date.parse(`${today}T00:00:00Z`);
    const end = ymd(t - DAY);
    const out = {};
    for (const n of [7, 30, 90]) out[`last${n}`] = { from: ymd(t - n * DAY), to: end };
    const d = new Date(t);
    const firstThis = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const lastPrev = firstThis - DAY;
    const p = new Date(lastPrev);
    out.lastMonth = { from: ymd(Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), 1)), to: ymd(lastPrev) };
    return out;
}

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Pure: a reader's answer reduced to what a page or a task uses: for every list (by path,
 * array indexes folded) its row count, and for every number field the sum. Dates, ids and
 * text are left out (a fetch time changes on every run); `[n]` marks a list.
 */
function signature(value) {
    const out = {};
    const add = (key, n) => { out[key] = (out[key] || 0) + n; };
    const parents = new Set(); // objects on the current path: a reference back to one of them is a loop, not data
    const walk = (v, p, depth) => {
        if (depth > 8 || v === null || v === undefined) return;
        // a database record (mongoose document) is walked as its plain values, never its internal state ($__, schema),
        // whose objects point at one another (the walk never ended on a large account's dashboard)
        if (typeof v === 'object' && (v.$__ || v._doc) && typeof v.toObject === 'function') v = v.toObject({ getters: false, virtuals: false });
        if (v instanceof Map) v = Object.fromEntries(v);
        if (typeof v === 'object' && parents.has(v)) return;
        if (Array.isArray(v)) {
            add(`${p || '$'}[n]`, v.length);
            parents.add(v); for (const x of v) walk(x, `${p}[]`, depth + 1); parents.delete(v);
            return;
        }
        if (v instanceof Date) return;
        if (typeof v === 'number') { if (Number.isFinite(v)) add(p || '$', v); return; }
        // refunds rows keep amounts and quantities as text ('12.50'): sum those too, never ids, dates or codes
        if (typeof v === 'string') {
            const leaf = p.split('.').pop();
            if (/^-?\d+(\.\d+)?$/.test(v.trim()) && !/(id|date|time|sku|asin|code|zip|number|name)$/i.test(leaf)) add(`${p}#`, Number(v));
            return;
        }
        if (typeof v === 'object') {
            if (v._bsontype || Buffer.isBuffer(v)) return; // ObjectId and friends
            parents.add(v);
            for (const [k, x] of Object.entries(v)) {
                if (k.startsWith('$') || /^(_id|__v|createdAt|updatedAt|fetchedAt|batchId|generatedAt|cachedAt)$/i.test(k)) continue;
                walk(x, p ? `${p}.${k}` : k, depth + 1);
            }
            parents.delete(v);
        }
    };
    walk(value, '', 0);
    for (const k of Object.keys(out)) out[k] = round(out[k]);
    return out;
}

const BIG = 100000; // page size: one page holds every row, so the signature covers them all

/** The read functions to compare, by name. Each gets (userId, country, region, range). */
function readers() {
    const ppc = require('../Services/Calculations/PPCCampaignAnalysisService.js');
    const pwa = require('../Services/amazon-ads/ProductWiseSponsoredAdsService.js');
    const { getFBAReimbursementsData } = require('../Services/Finance/FBAReimbursementsService.js');
    const { getLedgerSummaryViewData } = require('../Services/Finance/LedgerSummaryViewService.js');
    const { getLedgerDetailViewData } = require('../Services/Finance/LedgerDetailViewService.js');
    const ShipmentModel = require('../models/inventory/ShipmentModel.js');
    const PPCMetrics = require('../models/amazon-ads/PPCMetricsModel.js');
    const Keywords = require('../models/amazon-ads/adsKeywordsPerformanceModel.js');
    const SearchTerms = require('../models/amazon-ads/SearchTermsModel.js');
    const DateWise = require('../models/amazon-ads/GetDateWisePPCspendModel.js');
    return {
        'ads.ppcRollup30': (u, c, g) => PPCMetrics.rollupLastDays(u, c, g, 30),
        'ads.ppcRange': (u, c, g, r) => PPCMetrics.calculateMetricsForDateRange(u, c, g, r.from, r.to),
        'ads.keywords30': (u, c, g) => Keywords.findMergedKeywordsData(u, c, g, { lookbackDays: 30 }),
        'ads.searchTerms30': (u, c, g) => SearchTerms.findMergedSearchTermData(u, c, g, { lookbackDays: 30 }),
        'ads.dateWise30': (u, c, g) => DateWise.findMergedDateWiseSpends(u, c, g, { lookbackDays: 30 }),
        'ads.kpiSummary': (u, c, g, r) => ppc.getPPCKPISummary(u, c, g, r.from, r.to),
        'ads.tabCounts': (u, c, g, r) => ppc.getTabCounts(u, c, g, r.from, r.to),
        'ads.totalWastedSpend': (u, c, g, r) => ppc.getTotalWastedSpend(u, c, g, r.from, r.to),
        'ads.wastedCampaignSpend': (u, c, g, r) => ppc.getWastedCampaignSpend(u, c, g, r.from, r.to),
        'ads.campaignSpendSales': (u, c, g) => ppc.getCampaignSpendSales(u, c, g),
        'ads.highAcosCampaigns': (u, c, g, r) => ppc.getHighAcosCampaigns(u, c, g, 1, BIG, r.from, r.to),
        'ads.wastedSpendKeywords': (u, c, g, r) => ppc.getWastedSpendKeywords(u, c, g, 1, BIG, r.from, r.to),
        'ads.topKeywords': (u, c, g, r) => ppc.getTopPerformingKeywords(u, c, g, 1, BIG, r.from, r.to),
        'ads.searchTermsZeroSales': (u, c, g, r) => ppc.getSearchTermsZeroSales(u, c, g, 1, BIG, r.from, r.to),
        'ads.autoCampaignInsights': (u, c, g, r) => ppc.getAutoCampaignInsights(u, c, g, 1, BIG, r.from, r.to),
        'ads.campaignsWithoutNegatives': (u, c, g) => ppc.getCampaignsWithoutNegatives(u, c, g, 1, BIG),
        'ads.productWise': (u, c, g) => pwa.getProductWiseSponsoredAdsData(u, c, g),
        'ads.spendByAsin': (u, c, g) => pwa.getAdsSpendByAsin(u, c, g),
        'refunds.reimbursements': (u, c, g) => getFBAReimbursementsData(u, c, g),
        'refunds.ledgerSummary': (u, c, g) => getLedgerSummaryViewData(u, c, g),
        'refunds.ledgerDetail': (u, c, g) => getLedgerDetailViewData(u, c, g),
        'refunds.shipments': (u, c, g) => ShipmentModel.findOne({ User: u, country: c, region: g }).sort({ createdAt: -1 }).lean(),
    };
}

/** Every reader's signature for one marketplace; a reader that throws is recorded as its error, never as zero. */
async function readersFor(user, country, region, range) {
    const out = {};
    for (const [name, fn] of Object.entries(readers())) {
        try {
            const v = await fn(String(user._id), country, region, range);
            out[name] = v instanceof Map ? signature(Object.fromEntries(v)) : signature(v);
        } catch (err) {
            out[name] = { error: String(err && err.message || err).slice(0, 200) };
        }
    }
    return out;
}

/**
 * The dashboard analysis and the task list built from the data as it is read now (Analyse + analyseData in preview mode:
 * persistTasks false, nothing written), so a switch is seen at once instead of after the next daily run. Kept as the
 * dashboard's signature and the task list (type, key, amount).
 */
async function buildFor(user, country, region) {
    const { AnalyseService } = require('../Services/main/Analyse.js');
    const { analyseData } = require('../Services/Calculations/DashboardCalculation.js');
    try {
        const analysed = await AnalyseService.Analyse(String(user._id), country, region);
        if (!analysed || analysed.status !== 200 || !analysed.message) return { error: `Analyse returned status ${analysed && analysed.status}` };
        const result = await analyseData(analysed.message, String(user._id), { persistTasks: false });
        const tasks = (result?.previewTasks || [])
            .map((t) => ({ key: t.identityKey || `${t.errorCategory}|${t.errorType}|${t.asin || ''}|${t.campaignId || ''}|${t.keyword || t.searchTerm || ''}`, type: `${t.errorCategory}|${t.errorType}`, amount: round(t.amount) }))
            .sort((a, b) => a.key.localeCompare(b.key) || a.amount - b.amount);
        return { dashboard: signature(result?.dashboardData || {}), kpiInputs: signature(analysed.message.KpiInputs || {}), tasks };
    } catch (err) {
        return { error: String(err && err.message || err).slice(0, 200) };
    }
}

async function totalsFor(models, user, country, region, r) {
    const { DailySkuFinance, PPCMetrics, FBAReimbursements } = models;
    const [fin] = await DailySkuFinance.aggregate([
        { $match: { User: user._id, country, region, date: { $gte: r.from, $lte: r.to } } }, // DailySkuFinance.date is text, YYYY-MM-DD
        { $group: { _id: null, sales: { $sum: '$productSales' }, units: { $sum: '$units' }, orders: { $sum: '$orderCount' } } },
    ]).allowDiskUse(true);
    const [ads] = await PPCMetrics.aggregate([
        { $match: { userId: String(user._id), country, region, metricDate: { $gte: r.from, $lte: r.to } } },
        { $group: { _id: null, spend: { $sum: '$summary.totalSpend' }, adSales: { $sum: '$summary.totalSales' }, days: { $sum: 1 } } },
    ]);
    const [reimb] = await FBAReimbursements.aggregate([
        { $match: { User: user._id, country, region } },
        { $unwind: '$data' },
        { $match: { 'data.approval_date': { $gte: r.from, $lte: `${r.to}￿` } } },
        { $group: { _id: null, amount: { $sum: { $toDouble: { $ifNull: ['$data.amount_total', 0] } } }, rows: { $sum: 1 } } },
    ]).allowDiskUse(true);
    return {
        sales: round(fin?.sales), units: fin?.units || 0, orders: fin?.orders || 0,
        adSpend: round(ads?.spend), adSales: round(ads?.adSales), adDays: ads?.days || 0,
        reimbursements: round(reimb?.amount), reimbursementRows: reimb?.rows || 0,
    };
}

async function tasksFor(TaskItem, user, country, region) {
    const rows = await TaskItem.find({ userId: user._id, country, region })
        .select('taskId errorCategory errorType identityKey amount status asin').lean();
    return rows
        .map((t) => ({ key: t.identityKey || `${t.errorCategory}|${t.errorType}|${t.asin || ''}`, type: `${t.errorCategory}|${t.errorType}`, amount: round(t.amount), status: t.status || '' }))
        .sort((a, b) => a.key.localeCompare(b.key));
}

async function snapshot() {
    const out = arg('out');
    if (!out) throw new Error('--out=<file> is required');
    const today = arg('today', ymd(Date.now()));
    const ranges = rangesFor(today);
    const cfg = require('../config/config.js');
    const uri = cfg.dbUri && cfg.dbName ? `${cfg.dbUri}/${cfg.dbName}` : (process.env.MONGODB_URI || process.env.MONGO_URI);
    if (!uri) throw new Error('No Mongo URI resolved');
    await mongoose.connect(uri, { connectTimeoutMS: 60000, socketTimeoutMS: 120000 });
    const models = {
        User: require('../models/user-auth/userModel.js'),
        Seller: require('../models/user-auth/sellerCentralModel.js'),
        DailySkuFinance: require('../models/finance/DailySkuFinanceModel.js'),
        PPCMetrics: require('../models/amazon-ads/PPCMetricsModel.js'),
        FBAReimbursements: require('../models/finance/FBAReimbursementsModel.js'),
        TaskItem: require('../models/MCP/TaskItemModel.js'),
    };
    const emails = String(arg('emails', '')).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const ids = String(arg('user-ids', '')).split(',').map((s) => s.trim()).filter(Boolean);
    const users = await models.User.find({ $or: [{ email: { $in: emails } }, { _id: { $in: ids.filter(mongoose.isValidObjectId) } }] })
        .select('_id email').lean();
    const result = { takenAt: new Date().toISOString(), today, ranges, accounts: {} };
    for (const user of users) {
        const seller = await models.Seller.findOne({ User: user._id }).select('sellerAccount.country sellerAccount.region').lean();
        const markets = [...new Map((seller?.sellerAccount || []).filter((a) => a.country && a.region)
            .map((a) => [`${a.country}|${a.region}`, a])).values()];
        const acct = { email: user.email, marketplaces: {} };
        for (const { country, region } of markets) {
            const m = { ranges: {}, tasks: await tasksFor(models.TaskItem, user, country, region) };
            for (const [name, r] of Object.entries(ranges)) m.ranges[name] = await totalsFor(models, user, country, region, r);
            if (arg('readers', 'on') !== 'off') m.readers = await readersFor(user, country, region, ranges.last30);
            if (arg('build', 'on') !== 'off') m.build = await buildFor(user, country, region);
            acct.marketplaces[`${country}|${region}`] = m;
        }
        result.accounts[String(user._id)] = acct;
        console.log(`saved ${user.email}: ${markets.length} marketplace(s)`);
    }
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    console.log(`written ${out}`);
    await mongoose.disconnect();
}

/** Pure: every difference between two saves, as plain lines. */
function compare(before, after) {
    const lines = [];
    if (before.today !== after.today) lines.push(`ranges differ: before used ${before.today}, after ${after.today} (pass the same --today)`);
    for (const [id, b] of Object.entries(before.accounts)) {
        const a = after.accounts[id];
        if (!a) { lines.push(`${b.email}: missing in the after save`); continue; }
        for (const [mk, bm] of Object.entries(b.marketplaces)) {
            const am = a.marketplaces[mk];
            if (!am) { lines.push(`${b.email} ${mk}: missing in the after save`); continue; }
            for (const [rn, br] of Object.entries(bm.ranges)) {
                const ar = am.ranges[rn] || {};
                for (const k of Object.keys(br)) {
                    if (br[k] !== ar[k]) lines.push(`${b.email} ${mk} ${rn} ${k}: ${br[k]} -> ${ar[k]}`);
                }
            }
            const bt = new Map(bm.tasks.map((t) => [t.key, t]));
            const at = new Map(am.tasks.map((t) => [t.key, t]));
            for (const [k, t] of bt) {
                const x = at.get(k);
                if (!x) lines.push(`${b.email} ${mk} task gone: ${t.type} (${k})`);
                else if (x.amount !== t.amount) lines.push(`${b.email} ${mk} task amount ${t.type} (${k}): ${t.amount} -> ${x.amount}`);
            }
            for (const [k, t] of at) if (!bt.has(k)) lines.push(`${b.email} ${mk} task new: ${t.type} (${k})`);
            if (bm.build || am.build) {
                const bb = bm.build || {}, ab = am.build || {};
                if (bb.error || ab.error) lines.push(`${b.email} ${mk} build: ${bb.error || 'ok'} -> ${ab.error || 'ok'}`);
                for (const part of ['dashboard', 'kpiInputs']) {
                    const x = bb[part] || {}, y = ab[part] || {};
                    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (x[k] !== y[k]) lines.push(`${b.email} ${mk} build ${part} ${k}: ${x[k]} -> ${y[k]}`);
                }
                const key = (t) => `${t.type}|${t.key}`;
                const count = (list) => list.reduce((m, t) => m.set(key(t), [...(m.get(key(t)) || []), t.amount]), new Map());
                const bt2 = count(bb.tasks || []), at2 = count(ab.tasks || []);
                for (const [k, amts] of bt2) {
                    const other = at2.get(k);
                    if (!other) lines.push(`${b.email} ${mk} built task gone: ${k}`);
                    else if (JSON.stringify(amts) !== JSON.stringify(other)) lines.push(`${b.email} ${mk} built task amount ${k}: ${amts.join(',')} -> ${other.join(',')}`);
                }
                for (const k of at2.keys()) if (!bt2.has(k)) lines.push(`${b.email} ${mk} built task new: ${k}`);
            }
            for (const [rn, bs] of Object.entries(bm.readers || {})) {
                const as = (am.readers || {})[rn];
                if (!as) { lines.push(`${b.email} ${mk} reader ${rn}: missing in the after save`); continue; }
                for (const k of new Set([...Object.keys(bs), ...Object.keys(as)])) {
                    if (bs[k] !== as[k]) lines.push(`${b.email} ${mk} reader ${rn} ${k}: ${bs[k]} -> ${as[k]}`);
                }
            }
        }
    }
    return lines;
}

function diff() {
    const before = JSON.parse(fs.readFileSync(arg('before'), 'utf8'));
    const after = JSON.parse(fs.readFileSync(arg('after'), 'utf8'));
    const lines = compare(before, after);
    if (!lines.length) { console.log('RESULT: same numbers and the same tasks.'); return; }
    lines.forEach((l) => console.log(`- ${l}`));
    console.log(`RESULT: ${lines.length} difference(s). Do not switch until each is explained.`);
    process.exit(2);
}

if (require.main === module) {
    (async () => {
        try { if (arg('diff', false)) diff(); else await snapshot(); }
        catch (err) { console.error('[central-fetch-check]', err.message); process.exit(1); }
    })();
}

module.exports = { rangesFor, compare, signature, snapshot, diff };
