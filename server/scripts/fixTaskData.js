/**
 * One-off clean-up of tasks that the fixed task logic would no longer raise, for every PRO account,
 * so the counts are right now instead of after each account's next reconcile.
 *
 * Run it only AFTER the fixed code is deployed: until then the next scheduled run re-creates these
 * tasks (a resolved task reopens when its issue is detected again).
 *
 * It only ever closes `pending` tasks (status -> resolved, exactly what reconcile does for an issue
 * that is no longer detected). It never touches completed or in-progress work, and never deletes.
 * Four rules, each mirroring the fixed logic:
 *   fees      FBA fee-increase tasks that came from comparing different stores' fees. Where a valid
 *             week-over-week comparison exists the detector decides; where it does not yet, a task
 *             is closed only when its "new fee" is not the account's own-store fee.
 *   overlap   a zero-sales search term whose keyword (same campaign / ad group) is already a
 *             wasted-spend keyword task.
 *   feedback  the account-level "negative feedback" task where per-order feedback tasks are checked.
 *   stale     a pending task not seen for 21+ days in a marketplace that is being reconciled and had
 *             tasks seen in the last 2 days (a frozen account is left alone), under the same
 *             80% / 20-task safety limit as reconcile.
 *
 * Dry run by default (reads only). --confirm writes, after saving a JSON backup of every task it
 * closes. Safe to run again.
 *
 * Usage (repo root):
 *   node server/scripts/fixTaskData.js --all-pro [--rules=fees,overlap,feedback,stale] [--backup-dir=<dir>] [--confirm]
 *   node server/scripts/fixTaskData.js --non-pro [--confirm]   (LITE / AGENCY accounts)
 *   node server/scripts/fixTaskData.js --user-id=<id> [--confirm]
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_DAYS = 21;
const LIVE_DAYS = 2;
const RAIL_SHARE = 0.8;
const RAIL_MIN = 20;
const ALL_RULES = ['fees', 'overlap', 'feedback', 'stale'];

const norm = (v) => String(v ?? '').trim().toLowerCase();

/**
 * Pure: which pending tasks of ONE marketplace to close, and why.
 * @param {Object} p
 * @param {Array} p.tasks        all stored tasks of the marketplace (any status), lean
 * @param {Object|null} p.fees   { raisedAsins: Set|null, newestBySku: {sku: fee}|null } - raisedAsins is
 *                               set only when a valid week-over-week comparison exists
 * @param {boolean} p.feedbackCovered  the per-order feedback check ran for this marketplace
 * @param {Date} p.now
 * @param {string[]} [p.rules]
 * @param {Function} p.sourceOf  (category, type) -> coverage source (the planner's coverageSourceFor)
 * @returns {Array<{ task: Object, rule: string, reason: string }>}
 */
function planTaskFixes({ tasks, fees = null, feedbackCovered = false, now, rules = ALL_RULES, sourceOf = () => 'all' }) {
    const out = [];
    const chosen = new Set();
    const pick = (task, rule, reason) => { if (task.status === 'pending' && !chosen.has(String(task._id))) { chosen.add(String(task._id)); out.push({ task, rule, reason }); } };
    const pending = tasks.filter((t) => t.status === 'pending');

    if (rules.includes('fees') && fees) {
        for (const t of pending.filter((x) => x.errorType === 'fba_fee_increase')) {
            if (fees.raisedAsins) {
                if (!fees.raisedAsins.has(t.asin)) pick(t, 'fees', 'the weekly comparison (own store only) no longer shows a fee increase');
            } else if (fees.newestBySku) {
                const own = fees.newestBySku[t.renderData?.sku];
                const newFee = Number(t.renderData?.newFee);
                if (own === undefined || own === null || !(Math.abs(own - newFee) <= 0.005)) pick(t, 'fees', 'its "new fee" is not this account\'s own-store fee');
            }
        }
    }

    if (rules.includes('overlap')) {
        const key = (r, withGroup) => `${norm(r?.keyword)}|${r?.campaignId ?? ''}${withGroup ? `|${r?.adGroupId ?? ''}` : ''}`;
        const wasted = tasks.filter((x) => x.errorType === 'wasted_spend_keyword' && (x.status === 'pending' || x.status === 'in_progress') && x.renderData?.keyword);
        const wastedFull = new Set(wasted.map((x) => key(x.renderData, true)));
        const wastedPair = new Set(wasted.map((x) => key(x.renderData, false)));
        for (const t of pending.filter((x) => x.errorType === 'search_term_zero_sales' && x.renderData?.keyword)) {
            const both = t.renderData.adGroupId != null;
            if (both ? wastedFull.has(key(t.renderData, true)) : wastedPair.has(key(t.renderData, false))) pick(t, 'overlap', 'already reported as a wasted-spend keyword');
        }
    }

    if (rules.includes('feedback') && feedbackCovered) {
        for (const t of pending.filter((x) => x.errorCategory === 'account' && x.errorType === 'negativeFeedbacks')) pick(t, 'feedback', 'per-order negative feedback tasks cover this');
    }

    if (rules.includes('stale')) {
        const nowMs = now.getTime();
        const seen = (t) => (t.lastSeenAt ? new Date(t.lastSeenAt).getTime() : NaN);
        const reconciled = tasks.some((t) => t.status === 'resolved');
        const live = tasks.some((t) => Number.isFinite(seen(t)) && nowMs - seen(t) <= LIVE_DAYS * DAY_MS);
        if (reconciled && live) {
            const open = tasks.filter((t) => (t.status === 'pending' || t.status === 'in_progress') && !chosen.has(String(t._id)));
            const bySource = new Map();
            for (const t of open) { const s = sourceOf(t.errorCategory, t.errorType); (bySource.get(s) || bySource.set(s, []).get(s)).push(t); }
            for (const group of bySource.values()) {
                const stale = group.filter((t) => t.status === 'pending' && Number.isFinite(seen(t)) && nowMs - seen(t) > STALE_DAYS * DAY_MS);
                if (stale.length >= RAIL_MIN && stale.length > RAIL_SHARE * group.length) continue; // looks like a data gap, not fixed issues
                for (const t of stale) pick(t, 'stale', `not seen for ${STALE_DAYS}+ days`);
            }
        }
    }
    return out;
}

async function main() {
    require('dotenv').config();
    const mongoose = require('mongoose');
    const fs = require('fs');
    const path = require('path');
    const dbConsts = require('../config/config.js');
    const User = require('../models/user-auth/userModel.js');
    const TaskItem = require('../models/MCP/TaskItemModel.js');
    const WeeklySignals = require('../models/products/WeeklySignalsModel.js');
    const { coverageSourceFor } = require('../Services/Calculations/TaskReconcilePlanner.js');
    const { loadFbaFeeSnapshots } = require('../Services/Calculations/kpi/KpiInputs.js');
    const { detectFbaFeeIncrease } = require('../Services/Calculations/kpi/Wave3Detectors.js');

    const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
    const confirm = args.confirm === true;
    const rules = args.rules ? String(args.rules).split(',').filter((r) => ALL_RULES.includes(r)) : ALL_RULES;
    const backupDir = path.resolve(args['backup-dir'] || process.cwd());
    if (!args['user-id'] && args['all-pro'] !== true && args['non-pro'] !== true) { console.error('Pass --user-id=<id>, --all-pro or --non-pro.'); process.exit(1); }

    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
    console.log(`DB: ${dbConsts.dbName} | rules: ${rules.join(',')} | ${confirm ? 'WRITING (backups in ' + backupDir + ')' : 'dry run - pass --confirm to write'}`);
    if (confirm) fs.mkdirSync(backupDir, { recursive: true });

    const userFilter = args['user-id'] ? { _id: new mongoose.Types.ObjectId(args['user-id']) }
        : args['non-pro'] === true ? { packageType: { $ne: 'PRO' } } : { packageType: 'PRO' };
    const userIds = (await User.find(userFilter).select('_id').lean()).map((u) => u._id);
    const marketplaces = await TaskItem.aggregate([{ $match: { userId: { $in: userIds } } }, { $group: { _id: { u: '$userId', c: '$country', r: '$region' } } }]);
    console.log(`${userIds.length} account(s), ${marketplaces.length} marketplace(s) with tasks.`);

    const totals = { fees: 0, overlap: 0, feedback: 0, stale: 0 };
    const byType = {};
    const now = new Date();
    let touchedMarketplaces = 0;
    for (const [i, m] of marketplaces.entries()) {
        const { u, c, r } = m._id;
        const tasks = await TaskItem.find({ userId: u, country: c, region: r }).select('status errorCategory errorType asin renderData lastSeenAt').lean();

        let fees = null;
        if (rules.includes('fees') && tasks.some((t) => t.status === 'pending' && t.errorType === 'fba_fee_increase')) {
            const snaps = await loadFbaFeeSnapshots(u, c, r).catch(() => null);
            if (snaps?.newest) {
                const newestBySku = Object.fromEntries(Object.entries(snaps.newest.bySku || {}).map(([sku, v]) => [sku, v.fee]));
                let raisedAsins = null;
                if (snaps.previous) {
                    const res = detectFbaFeeIncrease({ fbaFees: snaps, salesByAsin: {}, productsByAsin: new Map(), now });
                    if (res.covered) raisedAsins = new Set(res.tasks.map((t) => t.asin));
                }
                fees = { raisedAsins, newestBySku };
            }
        }

        let feedbackCovered = false;
        if (rules.includes('feedback') && tasks.some((t) => t.status === 'pending' && t.errorType === 'negativeFeedbacks')) {
            const sig = await WeeklySignals.findOne({ User: u, country: c, region: r, createdAt: { $gte: new Date(now.getTime() - 10 * DAY_MS) } }).sort({ createdAt: -1 }).select('sellerFeedback').lean();
            feedbackCovered = Array.isArray(sig?.sellerFeedback?.negatives);
        }

        const plan = planTaskFixes({ tasks, fees, feedbackCovered, now, rules, sourceOf: coverageSourceFor });
        if (plan.length === 0) continue;
        touchedMarketplaces++;
        const by = plan.reduce((a, p) => { a[p.rule] = (a[p.rule] || 0) + 1; return a; }, {});
        Object.entries(by).forEach(([k, v]) => { totals[k] += v; });
        plan.forEach((p) => { const k = `${p.rule}: ${p.task.errorCategory}/${p.task.errorType}`; byType[k] = (byType[k] || 0) + 1; });
        console.log(`[${i + 1}/${marketplaces.length}] ...${String(u).slice(-6)} ${c}:${r}  ${JSON.stringify(by)}`);
        if (!confirm) continue;
        const ids = plan.map((p) => p.task._id);
        const full = await TaskItem.find({ _id: { $in: ids } }).lean();
        fs.writeFileSync(path.join(backupDir, `fix-tasks-${String(u)}-${c}-${r}-${now.toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ userId: String(u), country: c, region: r, plan: plan.map((p) => ({ id: String(p.task._id), rule: p.rule, reason: p.reason })), tasks: full }, null, 2));
        await TaskItem.bulkWrite(ids.map((id) => ({ updateOne: { filter: { _id: id, status: 'pending' }, update: { $set: { status: 'resolved', resolvedAt: now, stillDetected: false } } } })), { ordered: false });
    }
    const total = Object.values(totals).reduce((a, b) => a + b, 0);
    console.log(`\n${total} task(s) ${confirm ? 'closed' : 'would be closed'} in ${touchedMarketplaces} marketplace(s):`, JSON.stringify(totals));
    console.log('\nBy task type:');
    Object.entries(byType).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${String(v).padStart(5)}  ${k}`));
    await mongoose.disconnect();
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { planTaskFixes, STALE_DAYS };
