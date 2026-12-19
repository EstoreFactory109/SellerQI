/**
 * Central fetch, one-time cleanup of existing accounts (Dec 2026). Run ONCE on the SellerQI server after the deploy,
 * before Refunzo's `esf:pause-inactive` and before ESF_DATA_ONLY_ACCOUNTS=true:
 *
 *   node server/scripts/migrations/existingAccountsCleanup.js            (dry run: counts and lists, nothing sent)
 *   node server/scripts/migrations/existingAccountsCleanup.js --apply    (queues the messages)
 *
 * For every person eStore Factory serves (Services/Platform/ServedAccounts.js: live Pro plan or agency client, with a
 * working connection for the app) who already has their own account in BidBison or Refunzo (moved, or a customer
 * there), it queues `account.served`, so that app keeps fetching it whatever its own plan says. Served people with no
 * account there yet get a background (data-only) account later from the gradual backfill, which is always fetched.
 * Nothing is deleted; Lite users need nothing (SellerQI's daily fetch already skips them, and they get no background
 * accounts). Running it again queues nothing new while the earlier messages are waiting.
 */
const path = require('path');
const mongoose = require('mongoose');

const Served = require('../../Services/Platform/ServedAccounts.js');

/** Pure: who gets a served mark, per app. people: [{ userId, email, user, seller, accounts: [{ app, dataOnly }] }]. */
function planCleanup(people) {
    const plan = {};
    for (const app of Served.APPS) plan[app] = { mark: [], backfill: [], notServed: 0 };
    for (const p of people) {
        const served = Served.servedFor(p.user, p.seller);
        for (const app of Served.APPS) {
            if (!served[app]) { plan[app].notServed++; continue; }
            const own = (p.accounts || []).find((a) => a.app === app && !a.dataOnly);
            const any = (p.accounts || []).find((a) => a.app === app);
            if (own) plan[app].mark.push({ userId: p.userId, email: p.email });
            else if (!any) plan[app].backfill.push({ userId: p.userId, email: p.email });
            // a data-only account is always fetched: nothing to do
        }
    }
    return plan;
}

const SELLER_FIELDS = 'User createdAt sellerAccount.adsRefreshToken sellerAccount.ProfileId sellerAccount.adsAuthRevokedAt sellerAccount.spiRefreshToken sellerAccount.spiAuthRevokedAt sellerAccount.spApiCredentials';

/** Reads the served-plan people (with an eStore Factory id) and their newest seller document and app accounts. */
async function loadPeople() {
    const User = require('../../models/user-auth/userModel.js');
    const Seller = require('../../models/user-auth/sellerCentralModel.js');
    const AppAccount = require('../../models/platform/AppAccountModel.js');
    const users = await User.find({ ...Served.SERVED_PLAN_QUERY, sfUserId: { $nin: [null, ''] } })
        .select('email isVerified packageType subscriptionStatus isInTrialPeriod isAgencyClient sfUserId').lean();
    const ids = users.map((u) => u._id);
    const sellers = await Seller.find({ User: { $in: ids } }).select(SELLER_FIELDS).sort({ createdAt: 1 }).lean();
    const newest = new Map(sellers.map((s) => [String(s.User), s])); // sorted oldest first: the last one wins
    const accounts = await AppAccount.find({ userId: { $in: ids } }).select('userId app dataOnly').lean();
    const byUser = new Map();
    for (const a of accounts) {
        const k = String(a.userId);
        if (!byUser.has(k)) byUser.set(k, []);
        byUser.get(k).push({ app: a.app, dataOnly: Boolean(a.dataOnly) });
    }
    return users.map((u) => ({ userId: String(u._id), email: u.email, user: u, seller: newest.get(String(u._id)) || null, accounts: byUser.get(String(u._id)) || [] }));
}

/** Counts of the plans that stay without downloads, for the report. */
async function liteCounts() {
    const User = require('../../models/user-auth/userModel.js');
    const lite = await User.countDocuments({ packageType: 'LITE', isAgencyClient: { $ne: true } });
    return { lite };
}

async function runCleanup({ apply = false, load = loadPeople, outbox = require('../../Services/Platform/Outbox.js'), log = console.log } = {}) {
    const people = await load();
    const plan = planCleanup(people);
    const queued = { bidbison: 0, refunzo: 0, alreadyWaiting: 0 };
    if (apply) {
        for (const app of Served.APPS) {
            for (const p of plan[app].mark) {
                if (await outbox.hasOpen(p.userId, app, Served.OUTBOX_SERVED)) { queued.alreadyWaiting++; continue; }
                await outbox.add({ app, type: Served.OUTBOX_SERVED, userId: p.userId, data: { served: true } });
                queued[app]++;
            }
        }
        log(`Queued served marks: BidBison ${queued.bidbison}, Refunzo ${queued.refunzo} (${queued.alreadyWaiting} already waiting).`);
    }
    return { checked: people.length, plan, queued };
}

function printReport({ checked, plan }, extra = {}) {
    console.log(`\n=== Existing accounts cleanup ===`);
    console.log(`Served-plan people with an eStore Factory id: ${checked}`);
    if (extra.lite !== undefined) console.log(`Lite people (no daily downloads, no background accounts): ${extra.lite}`);
    for (const app of Served.APPS) {
        const p = plan[app];
        console.log(`\n${app}: served mark for their own account: ${p.mark.length}; background account from the backfill: ${p.backfill.length}; not served (no working connection): ${p.notServed}`);
        for (const x of p.mark) console.log(`  - mark ${x.email} (${x.userId})`);
    }
}

module.exports = { planCleanup, loadPeople, runCleanup, printReport };

if (require.main === module) {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const dbConsts = require('../../config/config.js');
    const MONGODB_URI = dbConsts.dbUri && dbConsts.dbName ? `${dbConsts.dbUri}/${dbConsts.dbName}` : process.env.MONGODB_URI;
    const apply = process.argv.slice(2).includes('--apply');

    (async () => {
        if (!MONGODB_URI) {
            console.error('Need DB_URI/DB_NAME (or MONGODB_URI).');
            process.exit(1);
        }
        await mongoose.connect(MONGODB_URI);
        try {
            const report = await runCleanup({ apply });
            printReport(report, await liteCounts());
            if (!apply) console.log('\nDry run: nothing was sent. Run again with --apply to queue the served marks.');
        } finally {
            await mongoose.disconnect();
        }
    })().catch((error) => {
        console.error(`Cleanup stopped: ${error.message}`);
        process.exit(1);
    });
}
