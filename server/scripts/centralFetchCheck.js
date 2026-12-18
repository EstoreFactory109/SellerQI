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

async function totalsFor(models, user, country, region, r) {
    const { DailySkuFinance, PPCMetrics, FBAReimbursements } = models;
    const [fin] = await DailySkuFinance.aggregate([
        { $match: { User: user._id, country, region, date: { $gte: new Date(`${r.from}T00:00:00Z`), $lte: new Date(`${r.to}T23:59:59.999Z`) } } },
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

module.exports = { rangesFor, compare };
