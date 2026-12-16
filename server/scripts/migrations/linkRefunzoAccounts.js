/**
 * One-time move of Refunzo's customers onto the one eStore Factory sign-in.
 *
 * Refunzo's sign-in now sends everyone to eStore Factory (access.estorefactory.com), which only knows SellerQI's
 * accounts. This gives every active Refunzo customer a SellerQI account with the SAME password, linked to their Refunzo account:
 *   - SellerQI already has the email: that account is kept as it is (its password or Google sign-in) and only linked;
 *     staff accounts are skipped and listed.
 *   - Otherwise an account is created directly with the model: no emails, no schedules, no admin notice. The password
 *     is Refunzo's argon2id hash as it is (utils/HashPassword.js checks it, and saves it as bcrypt at the first sign-in);
 *     the phone is a placeholder the dashboard asks them to replace. Refunzo makes that hash in memory for people who
 *     still have only its old encrypted password (their Refunzo row is not changed); anyone left without one is listed.
 *   - Refunzo is told the link (POST <Refunzo internal>/accounts/link: sets only its SfUserId and SfLinkedAt), and an
 *     AppAccount row (refunzo, ready, data in) makes Open tool work at once.
 *   - Their Seller Central connections are copied from Refunzo (POST .../accounts/connections) into MovedConnection for
 *     the dashboard offer, unless SellerQI already has a Seller Central connection for them or they already have an
 *     offer (moved from BidBison too, with Ads: that one is kept). Nothing is fetched until they say yes.
 * Billing moves to eStore Factory: Refunzo sends commission only for reports made after the link, and eStore Factory
 * charges it to a card saved on eStore Factory (until they add one, it waits: Services/Billing/RefunzoCommissionService.js).
 *
 * Safe to run again: an account already linked on both sides is left alone. A failure on one account is listed and the
 * run carries on. Prints counts and email lists only (never a password or token).
 *
 * Usage:
 *   node server/scripts/migrations/linkRefunzoAccounts.js            # preview: what would happen, writes nothing
 *   node server/scripts/migrations/linkRefunzoAccounts.js --apply    # writes
 *
 * Env: DB_URI, DB_NAME (or MONGODB_URI), APP_REFUNZO_INTERNAL_URL, and the platform signing key (JWT_SIGNING_KEY).
 */

const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const User = require('../../models/user-auth/userModel.js');
const AppAccount = require('../../models/platform/AppAccountModel.js');
const MovedConnection = require('../../models/platform/MovedConnectionModel.js');
const movedDashboard = require('../../Services/Platform/MovedDashboardAccess.js');
const { namesOf, placeholderPhones, appMoveClient, markAppAccount, printList, firstLine } = require('./lib/appMove.js');

const APP = 'refunzo';
const ARGON2ID = /^\$argon2id\$/;

const refunzoMoveClient = (options) => appMoveClient(APP, { name: 'Refunzo', ...options });

const emptyReport = (apply) => ({
    applied: apply,
    seen: 0,
    created: [],
    linkedExisting: [],
    already: [],
    skippedStaff: [],
    clashes: [],
    noPassword: [],
    failed: [],
    // Seller Central connections (with --apply): copied for the dashboard offer, none to copy, already connected in
    // SellerQI, an offer already there (kept), failed.
    connectionsCopied: [],
    connectionsNone: [],
    connectionsOwn: [],
    connectionsKept: [],
    connectionsFailed: [],
});

/**
 * Moves every active Refunzo customer. deps: { client: refunzoMoveClient(...), apply, log? }.
 * Returns the report (email lists per outcome). Exported for the tests.
 */
async function moveRefunzoAccounts({ client, apply = false, log = () => {} }) {
    const report = emptyReport(apply);
    let afterId = '';
    for (;;) {
        const page = await client.exportPage(afterId);
        const accounts = Array.isArray(page?.accounts) ? page.accounts : [];
        for (const account of accounts) {
            report.seen += 1;
            try {
                const outcome = await moveOne(account, { client, apply });
                report[outcome.list].push(outcome.note ? `${account.email} (${outcome.note})` : account.email);
                const moved = ['created', 'linkedExisting', 'already'].includes(outcome.list);
                if (apply && moved && outcome.userId) await copyConnections(account, outcome, { client, report });
            } catch (error) {
                report.failed.push(`${account.email} (${firstLine(error)})`);
            }
        }
        log(`page after ${afterId || 'start'}: ${accounts.length} accounts`);
        if (!page?.nextAfterId) break;
        afterId = page.nextAfterId;
    }
    return report;
}

/** Copies one moved person's Seller Central connections for the dashboard offer. A failure is listed; the move itself stands. */
async function copyConnections(account, outcome, { client, report }) {
    try {
        // Moved from BidBison too: that offer has their Ads as well, so it is kept.
        if (await MovedConnection.exists({ userId: outcome.userId })) { report.connectionsKept.push(account.email); return; }
        const connections = await client.connections({ appUserRef: String(account.id), sfUserId: outcome.sfUserId });
        const result = await movedDashboard.storeConnections({ userId: outcome.userId, appUserRef: account.id, connections });
        if (result === 'stored') report.connectionsCopied.push(account.email);
        else if (result === 'has_own') report.connectionsOwn.push(account.email);
        else if (result === 'none') report.connectionsNone.push(account.email);
        else report.connectionsKept.push(account.email);
    } catch (error) {
        report.connectionsFailed.push(`${account.email} (${firstLine(error)})`);
    }
}

/** One account: which list it lands in, and (with apply) the writes. */
async function moveOne(account, { client, apply }) {
    const email = String(account.email).trim().toLowerCase();
    const ref = String(account.id);

    // Already linked in Refunzo: it must point at a SellerQI account.
    if (account.sfUserId) {
        const person = await User.findOne({ sfUserId: account.sfUserId }).select('_id').lean();
        if (!person) return { list: 'clashes', note: 'linked in Refunzo to an eStore Factory id SellerQI does not have' };
        const app = await AppAccount.findOne({ userId: person._id, app: APP }).lean();
        if (app && app.appUserRef && app.appUserRef.toLowerCase() !== ref.toLowerCase()) return { list: 'clashes', note: 'SellerQI account already has another Refunzo account' };
        if (apply && (!app || app.status !== 'ready' || !app.dataReadyAt)) await markAppAccount(person._id, APP, ref);
        return { list: 'already', userId: person._id, sfUserId: account.sfUserId };
    }

    const existing = await User.findOne({ email }).select('_id accessType sfUserId').lean();
    if (existing) {
        if (existing.accessType !== 'user') return { list: 'skippedStaff', note: existing.accessType };
        const app = await AppAccount.findOne({ userId: existing._id, app: APP }).lean();
        if (app && app.appUserRef && app.appUserRef.toLowerCase() !== ref.toLowerCase()) return { list: 'clashes', note: 'SellerQI account already has another Refunzo account' };
        if (!apply) return { list: 'linkedExisting' };
        let sfUserId = existing.sfUserId;
        if (!sfUserId) {
            sfUserId = crypto.randomUUID();
            const set = await User.updateOne({ _id: existing._id, sfUserId: null }, { $set: { sfUserId } });
            if (!set.modifiedCount) sfUserId = (await User.findById(existing._id).select('sfUserId').lean()).sfUserId;
        }
        const linked = await client.link({ appUserRef: ref, email, sfUserId });
        if (!linked.ok) return { list: linked.status === 409 ? 'clashes' : 'failed', note: linked.message };
        await markAppAccount(existing._id, APP, ref);
        return { list: 'linkedExisting', userId: existing._id, sfUserId };
    }

    if (!account.passwordHash || !ARGON2ID.test(account.passwordHash)) {
        return { list: 'noPassword', note: 'Refunzo could not read their password: they can use Forgot password after the move' };
    }
    if (!apply) return { list: 'created' };

    // SellerQI first, then the link: a link to a person who does not exist would lock them out of both.
    const sfUserId = crypto.randomUUID();
    const created = await User.create({
        ...namesOf({ ...account, email }),
        ...placeholderPhones(ref, APP),
        email,
        password: account.passwordHash,
        authProvider: 'password',
        isVerified: true,
        allTermsAndConditionsAgreed: true,
        OTP: null,
        needsPhoneUpdate: true,
        phoneUpdateReason: 'missing',
        adminSignupEmailPending: false,
        sfUserId,
        movedFrom: APP,
    });
    const linked = await client.link({ appUserRef: ref, email, sfUserId });
    if (!linked.ok) {
        await User.deleteOne({ _id: created._id });
        return { list: linked.status === 409 ? 'clashes' : 'failed', note: linked.message };
    }
    await markAppAccount(created._id, APP, ref);
    return { list: 'created', userId: created._id, sfUserId };
}

function printReport(report) {
    console.log(report.applied ? '\n=== Refunzo move: APPLIED ===' : '\n=== Refunzo move: PREVIEW (nothing written; run with --apply) ===');
    console.log(`Refunzo customers seen: ${report.seen}`);
    printList('New SellerQI account (same password)', report.created);
    printList('Linked to an existing SellerQI account', report.linkedExisting);
    printList('Already moved', report.already);
    printList('Skipped: staff account in SellerQI', report.skippedStaff);
    printList('Clashes (need a person)', report.clashes);
    printList('Not moved: Refunzo could not read their password', report.noPassword);
    printList('Failed', report.failed);
    if (report.applied) {
        printList('Seller Central connections copied (asked about the dashboard on the services page)', report.connectionsCopied);
        printList('No Seller Central connection in Refunzo to copy', report.connectionsNone);
        printList('Already connected in SellerQI (nothing copied)', report.connectionsOwn);
        printList('Already offered the dashboard (moved from BidBison; kept)', report.connectionsKept);
        printList('Connections not copied (try the move again)', report.connectionsFailed);
    } else {
        console.log('Seller Central connections are copied with --apply, after each account is linked (nothing is fetched until the customer says yes).');
    }
    console.log('Their Refunzo commission is charged by eStore Factory from now on, to a card saved there.');
}

if (require.main === module) {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const dbConsts = require('../../config/config.js');
    const MONGODB_URI = dbConsts.dbUri && dbConsts.dbName ? `${dbConsts.dbUri}/${dbConsts.dbName}` : process.env.MONGODB_URI;
    const apply = process.argv.slice(2).includes('--apply');

    (async () => {
        const { estorefactory } = require('../../config/estorefactory.js');
        const { serviceTokens } = require('../../Services/Platform/ServiceTokens.js');
        const internalUrl = estorefactory().apps?.refunzo?.internalUrl;
        if (!MONGODB_URI || !internalUrl) {
            console.error('Need DB_URI/DB_NAME (or MONGODB_URI) and APP_REFUNZO_INTERNAL_URL.');
            process.exit(1);
        }
        await mongoose.connect(MONGODB_URI);
        try {
            const client = refunzoMoveClient({ internalUrl, mintToken: (app, scopes) => serviceTokens().mintAppToken(app, scopes) });
            const report = await moveRefunzoAccounts({ client, apply, log: (m) => console.log(m) });
            printReport(report);
        } finally {
            await mongoose.disconnect();
        }
    })().catch((error) => {
        console.error(`Refunzo move stopped: ${error.message}`);
        process.exit(1);
    });
}

module.exports = { moveRefunzoAccounts, refunzoMoveClient };
