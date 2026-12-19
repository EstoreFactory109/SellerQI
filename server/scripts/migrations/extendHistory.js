/**
 * One-time top-up of existing customers' history to the central-fetch window (12 months by default).
 *
 * New customers get the full window from their first fetch (ESF_HISTORY_DAYS lengthens the first window only when
 * an account has no history yet). Customers who already have history keep their old, shorter start date. This finds
 * every account + marketplace whose OLDEST stored finance day (DailySkuFinance) is newer than the window start and
 * queues ONE finance catch-up job for it (phase sched_finance_catchup, the same path the finance sweeper uses):
 * the catch-up re-fetches [window start .. marketplace yesterday], finance and the orders report, and rewrites those
 * days with the same calculation as today, so already-stored days come back the same.
 *
 * Resumable: holes of GAP_DAYS+ days inside the window (a top-up that stopped half way) are found too, and the catch-up
 * starts again from the first one.
 *
 * Paced: jobs are queued with a delay so about --per-hour accounts (default 20) start each hour, at the catch-up
 * priority (below the daily pipeline). Skips accounts with no Seller Central token, accounts whose last finance
 * attempt was refused by Amazon (they must reconnect first), inactive accounts, and accounts with no finance at all
 * (their first fetch already uses the full window). Safe to run again: the job id names the account and window, so a
 * job already waiting or running is not queued twice, and an account that already reaches the window start is skipped.
 *
 * Usage:
 *   node server/scripts/migrations/extendHistory.js                      # preview: lists what would be queued
 *   node server/scripts/migrations/extendHistory.js --apply              # queues the jobs
 *   options: --days=365  --per-hour=20  --user-id=<id>  --limit=<n>
 *
 * Env: DB_URI, DB_NAME (or MONGODB_URI) and the queue Redis settings (QUEUE_REDIS_*). Prints counts and ids only.
 */
const path = require('path');

const MAX_DAYS = 731;
const DEFAULT_DAYS = 365;
const DEFAULT_PER_HOUR = 20;

const addDays = (day, n) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

function parseArgs(argv) {
    const get = (name) => {
        const a = argv.find((x) => x.startsWith(`--${name}=`));
        return a ? a.slice(name.length + 3).trim() : null;
    };
    const num = (v, fallback) => {
        const n = parseInt(v, 10);
        return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    return {
        apply: argv.includes('--apply'),
        days: Math.min(num(get('days'), DEFAULT_DAYS), MAX_DAYS),
        perHour: num(get('per-hour'), DEFAULT_PER_HOUR),
        userId: get('user-id'),
        limit: num(get('limit'), null),
    };
}

/** The first day of a window of `days` days ending on `yesterday` (both included). */
const windowStart = (yesterday, days) => addDays(yesterday, -(days - 1));

/** A run of at least this many days with no stored finance inside the window is taken as a hole (a stopped top-up), not quiet days. */
const GAP_DAYS = 14;

/**
 * Pure: the first day of the longest-ago hole in the stored days of the window, or null. storedDays: the window's stored days,
 * sorted. A hole is the run before the oldest stored day, or a run of GAP_DAYS+ days between two stored days (a top-up that
 * stopped half way leaves one; re-running this script then fetches again from there, so it resumes).
 */
function firstHole(storedDays, start) {
    if (!storedDays.length) return null;
    if (storedDays[0] > start) return start;
    for (let i = 1; i < storedDays.length; i++) {
        const gap = Math.round((Date.parse(storedDays[i]) - Date.parse(storedDays[i - 1])) / 86400000) - 1;
        if (gap >= GAP_DAYS) return addDays(storedDays[i - 1], 1);
    }
    return null;
}

/**
 * Pure: what to do for one account + marketplace.
 * oldest = oldest stored finance day (null = none), yesterday = marketplace yesterday, storedDays = the stored days inside the
 * window (sorted; when given, holes inside the window are found too).
 */
function planAccount({ oldest, yesterday, days, authDenied, storedDays = null }) {
    if (!yesterday) return { action: 'skip', reason: 'unknown_marketplace' };
    if (!oldest) return { action: 'skip', reason: 'no_history' };
    const start = windowStart(yesterday, days);
    const from = storedDays ? firstHole(storedDays, start) : (oldest > start ? start : null);
    if (!from) return { action: 'skip', reason: 'already_full' };
    if (authDenied) return { action: 'skip', reason: 'auth_denied' };
    const to = oldest > start ? oldest : storedDays.find((d) => d > from) || yesterday;
    return { action: 'queue', start: from, missingDays: Math.round((Date.parse(to) - Date.parse(from)) / 86400000) };
}

const jobIdOf = (userId, country, region, start, end) => `history-extend-${userId}-${country}-${region}-${start}_${end}`;

/** Delay so that about `perHour` jobs start each hour: the n-th queued job (0-based) waits n * 3600 / perHour seconds. */
const delayFor = (index, perHour) => Math.floor((index * 3600 * 1000) / perHour);

/**
 * deps: { Seller, DailySkuFinance, activeUserIds (Set|null), isAuthDenied(user, country, region),
 *         yesterdayOf(country), queue (only with apply), shouldSkip(queue, jobId), jobOpts, phase, log }
 */
async function extendHistory(options, deps) {
    const { apply, days, perHour, userId, limit } = options;
    const report = { applied: apply, days, accounts: 0, queued: [], skipped: {}, failed: [] };
    const skip = (reason) => { report.skipped[reason] = (report.skipped[reason] || 0) + 1; };

    const filter = { 'sellerAccount.0': { $exists: true } };
    if (userId) filter.User = userId;
    const sellers = await deps.Seller.find(filter, { User: 1, 'sellerAccount.country': 1, 'sellerAccount.region': 1, 'sellerAccount.spiRefreshToken': 1 }).lean();

    for (const seller of sellers) {
        if (!seller.User || !Array.isArray(seller.sellerAccount)) continue;
        const uid = seller.User.toString();
        if (deps.activeUserIds && !deps.activeUserIds.has(uid)) { skip('inactive'); continue; }
        for (const acct of seller.sellerAccount) {
            if (!acct || !acct.country || !acct.region) continue;
            if (limit && report.queued.length >= limit) { skip('over_limit'); continue; }
            report.accounts++;
            if (!acct.spiRefreshToken) { skip('no_token'); continue; }
            const country = acct.country.toUpperCase();
            const region = acct.region.toUpperCase();
            try {
                const first = await deps.DailySkuFinance.findOne({ User: seller.User, country, region }, { date: 1, _id: 0 }).sort({ date: 1 }).lean();
                const yesterday = deps.yesterdayOf(country);
                const storedDays = first && yesterday && deps.DailySkuFinance.distinct
                    ? (await deps.DailySkuFinance.distinct('date', { User: seller.User, country, region, date: { $gte: windowStart(yesterday, days), $lte: yesterday } })).sort()
                    : null;
                let authDenied = false;
                if (first && yesterday && firstHole(storedDays || [first.date], windowStart(yesterday, days))) {
                    try { authDenied = await deps.isAuthDenied(seller.User, country, region); } catch (_) { authDenied = false; }
                }
                const plan = planAccount({ oldest: first ? first.date : null, yesterday, days, authDenied, storedDays });
                if (plan.action === 'skip') { skip(plan.reason); continue; }

                const jobId = jobIdOf(uid, country, region, plan.start, yesterday);
                const item = { userId: uid, country, region, from: plan.start, oldest: first.date, missingDays: plan.missingDays, jobId };
                if (apply) {
                    if (await deps.shouldSkip(deps.queue, jobId)) { skip('already_queued'); continue; }
                    const delay = delayFor(report.queued.length, perHour);
                    await deps.queue.add('process-user-data', {
                        userId: uid,
                        country,
                        region,
                        phase: deps.phase,
                        parentJobId: jobId,
                        enqueuedAt: new Date().toISOString(),
                        enqueuedBy: 'history-extend',
                        phaseData: { catchupDates: [plan.start] },
                    }, { jobId, delay, ...deps.jobOpts });
                    item.startsInMinutes = Math.round(delay / 60000);
                }
                report.queued.push(item);
            } catch (err) {
                report.failed.push({ userId: uid, country, region, error: String(err && err.message || err).split('\n')[0] });
            }
        }
    }
    return report;
}

async function main() {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const mongoose = require('mongoose');
    const dbConsts = require('../../config/config.js');
    const uri = dbConsts.dbUri && dbConsts.dbName ? `${dbConsts.dbUri}/${dbConsts.dbName}` : process.env.MONGODB_URI || process.env.MONGO_URI;
    const options = parseArgs(process.argv.slice(2));

    const Seller = require('../../models/user-auth/sellerCentralModel.js');
    const User = require('../../models/user-auth/userModel.js');
    const DailySkuFinance = require('../../models/finance/DailySkuFinanceModel.js');
    const scheduledPhases = require('../../Services/BackgroundJobs/scheduledPhases.js');
    const { CATCHUP_JOB_OPTS, isAccountFinanceAuthDenied } = require('../../Services/BackgroundJobs/freshnessSweeper.js');
    const { marketplaceYesterdayStr } = require('../../utils/marketplaceTimezone.js');

    await mongoose.connect(uri);
    let queue = null;
    try {
        const users = await User.find({ isVerified: true, $or: [{ packageType: 'PRO' }, { isAgencyClient: true }] }, { _id: 1 }).lean();
        const activeUserIds = users.length ? new Set(users.map((u) => u._id.toString())) : null;
        if (options.apply) queue = require('../../Services/BackgroundJobs/queue.js').getQueue();

        const report = await extendHistory(options, {
            Seller,
            DailySkuFinance,
            activeUserIds,
            yesterdayOf: (country) => marketplaceYesterdayStr(country),
            // Same rule as the finance sweeper: the newest finance attempt was refused by Amazon.
            isAuthDenied: isAccountFinanceAuthDenied,
            queue,
            shouldSkip: async (q, jobId) => {
                const job = await q.getJob(jobId);
                if (!job) return false;
                const state = await job.getState();
                return ['waiting', 'delayed', 'active', 'prioritized', 'waiting-children'].includes(state);
            },
            jobOpts: CATCHUP_JOB_OPTS,
            phase: scheduledPhases.PHASES.FINANCE_CATCHUP,
        });

        console.log(`\n=== History top-up to ${report.days} days (${report.applied ? 'APPLIED' : 'PREVIEW, nothing queued'}) ===`);
        console.log(`Accounts + marketplaces looked at: ${report.accounts}`);
        console.log(`${report.applied ? 'Queued' : 'Would queue'}: ${report.queued.length}`);
        for (const q of report.queued) {
            console.log(`  - ${q.userId} ${q.country}-${q.region}: ${q.oldest} -> ${q.from} (+${q.missingDays} days)${q.startsInMinutes != null ? `, starts in ~${q.startsInMinutes} min` : ''}`);
        }
        console.log('Skipped:', JSON.stringify(report.skipped));
        if (report.failed.length) {
            console.log(`Failed: ${report.failed.length}`);
            for (const f of report.failed) console.log(`  - ${f.userId} ${f.country}-${f.region}: ${f.error}`);
        }
    } finally {
        if (queue) await queue.close().catch(() => {});
        await mongoose.disconnect().catch(() => {});
    }
}

if (require.main === module) {
    main().then(() => process.exit(0), (err) => {
        console.error('extendHistory failed:', err && err.message);
        process.exit(1);
    });
}

module.exports = { extendHistory, planAccount, firstHole, GAP_DAYS, parseArgs, windowStart, delayFor, jobIdOf };
