/**
 * Starts SellerQI's own data fetch, quietly, for BidBison and Refunzo customers whose data the apps will read from SellerQI
 * once data sharing is on (BidBison's paid and trial customers, Refunzo's active ones).
 *
 * They were moved here from BidBison or Refunzo (scripts/migrations/linkBidBisonAccounts.js, linkRefunzoAccounts.js) with
 * their Amazon connection copied into MovedConnection, but SellerQI fetches nothing until they say yes to the dashboard.
 * For each person given, this:
 *   1. sets User.noSellerQiEmails (no analysis-ready, weekly, alerts or reminder email; they did not ask for SellerQI);
 *   2. does what their "yes" does (MovedDashboardAccess.accept): writes the copied connection where SellerQI reads it,
 *      starts the first fetch and marks them served for BidBison and Refunzo.
 * Nothing is deleted. A person who already has SellerQI (their own connection, or a yes already given) is left alone.
 *
 * Run on the SellerQI server (starting a fetch uses the live job queue), from the repo root:
 *   node server/scripts/migrations/startQuietFetches.js <userId> [<userId> ...]          # preview: writes nothing
 *   node server/scripts/migrations/startQuietFetches.js --apply <userId> ...             # does it
 *   --file ids.txt       read the ids from a file (spaces or new lines)
 *   --batch 25           people per batch (default 25)
 *   --pause-min 30       minutes between batches (default 30), so SellerQI's first fetches do not use up the Amazon
 *                        allowance the sellers' BidBison and Refunzo fetches share
 */
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const ID = /^[0-9a-f]{24}$/i;

/** Pure: what to do for one person. */
function planFor({ user, moved, hasOwn }) {
    if (!user) return { action: 'skip', reason: 'no such user' };
    if (moved?.status === 'accepted') return { action: 'skip', reason: 'dashboard already on' };
    if (hasOwn) return { action: 'skip', reason: 'already connected to SellerQI' };
    if (!moved) return { action: 'skip', reason: 'no copied connection' };
    if (moved.status === 'activating') return { action: 'skip', reason: 'being turned on right now' };
    if (moved.status !== 'offered') return { action: 'skip', reason: `copied connection is ${moved.status}` };
    return { action: 'start' };
}

/** Pure: the ids from the command line (and --file text), deduplicated, with the options. */
function parseArgs(argv, fileText = '') {
    const opts = { apply: false, batch: 25, pauseMin: 30, file: null, ids: [], bad: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--apply') opts.apply = true;
        else if (a === '--batch') opts.batch = Math.max(1, parseInt(argv[++i], 10) || 25);
        else if (a === '--pause-min') opts.pauseMin = Math.max(0, Number(argv[++i]) || 0);
        else if (a === '--file') opts.file = argv[++i];
        else opts.ids.push(a);
    }
    opts.ids.push(...String(fileText).split(/\s+/).filter(Boolean));
    const seen = new Set();
    opts.ids = opts.ids.filter((id) => {
        if (!ID.test(id)) { opts.bad.push(id); return false; }
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    return opts;
}

async function lookUp(id) {
    const User = require('../../models/user-auth/userModel.js');
    const MovedConnection = require('../../models/platform/MovedConnectionModel.js');
    const { hasOwnConnection } = require('../../Services/Platform/MovedDashboardAccess.js');
    const [user, moved] = await Promise.all([
        User.findById(id).select('movedFrom noSellerQiEmails packageType').lean(),
        MovedConnection.findOne({ userId: id }).select('status summary').lean(),
    ]);
    const hasOwn = user ? await hasOwnConnection(id) : false;
    return { user, moved, hasOwn };
}

const where = (moved) => (moved?.summary || []).map((m) => `${m.country}${m.ads ? '+ads' : ''}`).join(',') || '-';

async function run(opts, log = console.log) {
    const User = require('../../models/user-auth/userModel.js');
    const { accept } = require('../../Services/Platform/MovedDashboardAccess.js');
    const counts = { start: 0, started: 0, failed: 0, skip: 0 };
    const toStart = [];
    for (const id of opts.ids) {
        const found = await lookUp(id);
        const plan = planFor(found);
        counts[plan.action === 'start' ? 'start' : 'skip'] += 1;
        log(`${id}  ${plan.action === 'start' ? 'START' : `skip (${plan.reason})`}  moved from ${found.user?.movedFrom || '-'}  ${where(found.moved)}`);
        if (plan.action === 'start') toStart.push(id);
    }
    log(`\n${counts.start} to start, ${counts.skip} skipped${opts.bad.length ? `, ${opts.bad.length} not an id: ${opts.bad.join(' ')}` : ''}.`);
    if (!opts.apply) {
        log('Preview: nothing was changed. Run again with --apply to start them.');
        return counts;
    }

    for (let i = 0; i < toStart.length; i += opts.batch) {
        if (i > 0 && opts.pauseMin > 0) {
            log(`\nWaiting ${opts.pauseMin} min before the next batch...`);
            await new Promise((r) => setTimeout(r, opts.pauseMin * 60 * 1000));
        }
        for (const id of toStart.slice(i, i + opts.batch)) {
            try {
                // Emails off first, so not even the first fetch's analysis-ready email can go out.
                await User.updateOne({ _id: id }, { $set: { noSellerQiEmails: true } });
                const r = await accept(id);
                counts.started += 1;
                log(`${new Date().toISOString()}  ${id}  started: ${r.connected.join(',') || '-'}  fetches queued: ${r.started.length}${r.skipped.length ? `  left out: ${JSON.stringify(r.skipped)}` : ''}`);
            } catch (error) {
                counts.failed += 1;
                log(`${new Date().toISOString()}  ${id}  FAILED ${error.statusCode || ''} ${error.message}`);
            }
        }
    }
    log(`\nDone: ${counts.started} started, ${counts.failed} failed, ${counts.skip} skipped.`);
    return counts;
}

module.exports = { planFor, parseArgs, run };

if (require.main === module) {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const dbConsts = require('../../config/config.js');
    const MONGODB_URI = dbConsts.dbUri && dbConsts.dbName ? `${dbConsts.dbUri}/${dbConsts.dbName}` : process.env.MONGODB_URI;
    const argv = process.argv.slice(2);
    const fileAt = argv.indexOf('--file');
    const fileText = fileAt >= 0 && argv[fileAt + 1] ? fs.readFileSync(argv[fileAt + 1], 'utf8') : '';
    const opts = parseArgs(argv, fileText);

    (async () => {
        if (!MONGODB_URI) throw new Error('Need DB_URI/DB_NAME (or MONGODB_URI).');
        if (!opts.ids.length) throw new Error('Give the SellerQI user ids to start (or --file).');
        await mongoose.connect(MONGODB_URI);
        await run(opts);
        await mongoose.disconnect();
        // The job queue keeps connections open: leave once its last writes are out.
        setTimeout(() => process.exit(0), 3000);
    })().catch((error) => {
        console.error(`Stopped: ${error.message}`);
        process.exit(1);
    });
}
