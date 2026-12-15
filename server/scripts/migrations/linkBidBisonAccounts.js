/**
 * One-time move of BidBison's customers onto the one eStore Factory sign-in.
 *
 * BidBison's sign-in now sends everyone to eStore Factory (access.estorefactory.com), which only knows SellerQI's
 * accounts. This gives every BidBison customer (seller, organization, agency; not an agency's clients, whom the agency
 * works for inside BidBison) a SellerQI account with the SAME password, linked to their BidBison account:
 *   - SellerQI already has the email: that account is kept as it is (its password or Google sign-in) and only linked;
 *     staff accounts are skipped and listed.
 *   - Otherwise an account is created directly with the model: no emails, no schedules, no admin notice. The password
 *     is BidBison's bcrypt hash as it is; the phone is a placeholder the dashboard asks them to replace.
 *   - BidBison is told the link (POST <BidBison internal>/accounts/link: sets only its sf_user_id, never billing), and
 *     an AppAccount row (bidbison, ready) makes Open tool work at once.
 *   - Their Amazon connections (Seller Central + Ads) are copied from BidBison (POST .../accounts/connections) into
 *     MovedConnection, unless SellerQI already has a Seller Central connection for them. Nothing is fetched: the
 *     services page asks if they want the dashboard, and only on yes is it switched on
 *     (Services/Platform/MovedDashboardAccess.js). Needs BIDBISON_SPAPI_CLIENT_ID / _SECRET before anyone says yes.
 * Billing does not move: whoever pays BidBison directly keeps paying it there.
 *
 * Safe to run again: an account already linked on both sides is left alone. A failure on one account is listed and the
 * run carries on. Prints counts and email lists only (never a password or token).
 *
 * Usage:
 *   node server/scripts/migrations/linkBidBisonAccounts.js            # preview: what would happen, writes nothing
 *   node server/scripts/migrations/linkBidBisonAccounts.js --apply    # writes
 *
 * Env: DB_URI, DB_NAME (or MONGODB_URI), APP_BIDBISON_INTERNAL_URL, and the platform signing key (JWT_SIGNING_KEY).
 */

const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const User = require('../../models/user-auth/userModel.js');
const AppAccount = require('../../models/platform/AppAccountModel.js');
const movedDashboard = require('../../Services/Platform/MovedDashboardAccess.js');

const PAGE = 100;

/** A name part that fits the model (2 to 50 characters), else the fallback. */
const fit = (value, fallback) => {
    const v = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 50).trim();
    return v.length >= 2 ? v : fallback;
};

/** First and last name from BidBison's first/last name, else its one `name`, else the email. */
function namesOf(account) {
    const words = String(account.name ?? '').trim().split(/\s+/).filter(Boolean);
    const local = String(account.email).split('@')[0].replace(/[^a-zA-Z0-9]+/g, ' ').trim();
    const first = fit(account.firstName || words[0] || local, 'Customer');
    const last = fit(account.lastName || words.slice(1).join(' '), '--');
    return { firstName: first, lastName: last };
}

/** Unique placeholder numbers (the phone index is unique); needsPhoneUpdate makes the dashboard ask for the real one. */
const placeholderPhones = (appUserRef) => {
    const ref = String(appUserRef).padStart(7, '0');
    return { phone: `000${ref}`, whatsapp: `001${ref}` };
};

/** Talks to BidBison's internal API with a signed, short-lived service token. */
function bidbisonMoveClient({ internalUrl, mintToken, fetchImpl = fetch, timeoutMs = 20000 }) {
    const post = async (route, scope, body) => {
        const response = await fetchImpl(`${internalUrl}${route}`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${mintToken('bidbison', [scope])}` },
            body: JSON.stringify(body),
        });
        const json = await response.json().catch(() => ({}));
        return { status: response.status, ok: response.ok, data: json.data, message: json.message };
    };
    return {
        async exportPage(afterId) {
            const r = await post('/accounts/export', 'accounts:export', { afterId, limit: PAGE });
            if (!r.ok) throw new Error(`BidBison export refused: HTTP ${r.status} ${r.message ?? ''}`.trim());
            return r.data;
        },
        async link({ appUserRef, email, sfUserId }) {
            const r = await post('/accounts/link', 'accounts:write', { appUserRef, email, sfUserId });
            if (r.ok) return { ok: true };
            return { ok: false, status: r.status, message: r.message ?? `HTTP ${r.status}` };
        },
        /** The linked person's Amazon connections (refresh tokens: never printed). */
        async connections({ appUserRef, sfUserId }) {
            const r = await post('/accounts/connections', 'accounts:export', { appUserRef, sfUserId });
            if (!r.ok) throw new Error(`BidBison connections refused: HTTP ${r.status} ${r.message ?? ''}`.trim());
            return r.data;
        },
    };
}

const emptyReport = (apply) => ({
    applied: apply,
    seen: 0,
    created: [],
    linkedExisting: [],
    already: [],
    skippedStaff: [],
    clashes: [],
    failed: [],
    paysBidBison: [],
    // Amazon connections (with --apply): copied for the dashboard offer, none to copy, already connected in SellerQI, failed.
    connectionsCopied: [],
    connectionsNone: [],
    connectionsOwn: [],
    connectionsFailed: [],
});

/**
 * Moves every BidBison account. deps: { client: bidbisonMoveClient(...), apply, log? }.
 * Returns the report (email lists per outcome). Exported for the tests.
 */
async function moveBidBisonAccounts({ client, apply = false, log = () => {} }) {
    const report = emptyReport(apply);
    let afterId = 0;
    for (;;) {
        const page = await client.exportPage(afterId);
        const accounts = Array.isArray(page?.accounts) ? page.accounts : [];
        for (const account of accounts) {
            report.seen += 1;
            try {
                const outcome = await moveOne(account, { client, apply });
                report[outcome.list].push(outcome.note ? `${account.email} (${outcome.note})` : account.email);
                const moved = ['created', 'linkedExisting', 'already'].includes(outcome.list);
                if (account.paysBidBison && moved) report.paysBidBison.push(account.email);
                if (apply && moved && outcome.userId) await copyConnections(account, outcome, { client, report });
            } catch (error) {
                report.failed.push(`${account.email} (${String(error.message).split('\n')[0].slice(0, 160)})`);
            }
        }
        log(`page after ${afterId}: ${accounts.length} accounts`);
        if (!page?.nextAfterId) break;
        afterId = page.nextAfterId;
    }
    return report;
}

/** Copies one moved person's Amazon connections for the dashboard offer. A failure is listed; the move itself stands. */
async function copyConnections(account, outcome, { client, report }) {
    try {
        const connections = await client.connections({ appUserRef: String(account.appUserRef), sfUserId: outcome.sfUserId });
        const result = await movedDashboard.storeConnections({ userId: outcome.userId, appUserRef: account.appUserRef, connections });
        if (result === 'stored') report.connectionsCopied.push(account.email);
        else if (result === 'has_own') report.connectionsOwn.push(account.email);
        else if (result === 'none') report.connectionsNone.push(account.email);
    } catch (error) {
        report.connectionsFailed.push(`${account.email} (${String(error.message).split('\n')[0].slice(0, 160)})`);
    }
}

async function markAppAccount(userId, appUserRef) {
    const now = new Date();
    await AppAccount.updateOne(
        { userId, app: 'bidbison' },
        {
            $set: { status: 'ready', appUserRef, readyAt: now, dataReadyAt: now, lastError: null },
            $setOnInsert: { requestedAt: now, attempts: 0 },
        },
        { upsert: true }
    );
}

/** One account: which list it lands in, and (with apply) the writes. */
async function moveOne(account, { client, apply }) {
    const email = String(account.email).trim().toLowerCase();
    const ref = String(account.appUserRef);

    // Already linked in BidBison: it must point at a SellerQI account.
    if (account.sfUserId) {
        const person = await User.findOne({ sfUserId: account.sfUserId }).select('_id').lean();
        if (!person) return { list: 'clashes', note: 'linked in BidBison to an eStore Factory id SellerQI does not have' };
        const app = await AppAccount.findOne({ userId: person._id, app: 'bidbison' }).lean();
        if (app && app.appUserRef && app.appUserRef !== ref) return { list: 'clashes', note: 'SellerQI account already has another BidBison account' };
        if (apply && (!app || app.status !== 'ready')) await markAppAccount(person._id, ref);
        return { list: 'already', userId: person._id, sfUserId: account.sfUserId };
    }

    const existing = await User.findOne({ email }).select('_id accessType sfUserId').lean();
    if (existing) {
        if (existing.accessType !== 'user') return { list: 'skippedStaff', note: existing.accessType };
        const app = await AppAccount.findOne({ userId: existing._id, app: 'bidbison' }).lean();
        if (app && app.appUserRef && app.appUserRef !== ref) return { list: 'clashes', note: 'SellerQI account already has another BidBison account' };
        if (!apply) return { list: 'linkedExisting' };
        let sfUserId = existing.sfUserId;
        if (!sfUserId) {
            sfUserId = crypto.randomUUID();
            const set = await User.updateOne({ _id: existing._id, sfUserId: null }, { $set: { sfUserId } });
            if (!set.modifiedCount) sfUserId = (await User.findById(existing._id).select('sfUserId').lean()).sfUserId;
        }
        const linked = await client.link({ appUserRef: ref, email, sfUserId });
        if (!linked.ok) return { list: linked.status === 409 ? 'clashes' : 'failed', note: linked.message };
        await markAppAccount(existing._id, ref);
        return { list: 'linkedExisting', userId: existing._id, sfUserId };
    }

    if (!account.passwordHash || !/^\$2[aby]\$\d{2}\$/.test(account.passwordHash)) {
        return { list: 'failed', note: 'password is not a bcrypt hash' };
    }
    if (!apply) return { list: 'created' };

    // SellerQI first, then the link: a link to a person who does not exist would lock them out of both.
    const sfUserId = crypto.randomUUID();
    const created = await User.create({
        ...namesOf({ ...account, email }),
        ...placeholderPhones(ref),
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
        movedFrom: 'bidbison',
    });
    const linked = await client.link({ appUserRef: ref, email, sfUserId });
    if (!linked.ok) {
        await User.deleteOne({ _id: created._id });
        return { list: linked.status === 409 ? 'clashes' : 'failed', note: linked.message };
    }
    await markAppAccount(created._id, ref);
    return { list: 'created', userId: created._id, sfUserId };
}

function printReport(report) {
    const line = (label, list) => {
        console.log(`${label}: ${list.length}`);
        for (const item of list) console.log(`  - ${item}`);
    };
    console.log(report.applied ? '\n=== BidBison move: APPLIED ===' : '\n=== BidBison move: PREVIEW (nothing written; run with --apply) ===');
    console.log(`BidBison accounts seen: ${report.seen}`);
    line('New SellerQI account (same password)', report.created);
    line('Linked to an existing SellerQI account', report.linkedExisting);
    line('Already moved', report.already);
    line('Skipped: staff account in SellerQI', report.skippedStaff);
    line('Clashes (need a person)', report.clashes);
    line('Failed', report.failed);
    line('Still paying BidBison directly (keep their BidBison billing)', report.paysBidBison);
    if (report.applied) {
        line('Amazon connections copied (asked about the dashboard on the services page)', report.connectionsCopied);
        line('No Amazon connection in BidBison to copy', report.connectionsNone);
        line('Already connected in SellerQI (nothing copied)', report.connectionsOwn);
        line('Amazon connections not copied (try the move again)', report.connectionsFailed);
    } else {
        console.log('Amazon connections are copied with --apply, after each account is linked (nothing is fetched until the customer says yes).');
    }
}

if (require.main === module) {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const dbConsts = require('../../config/config.js');
    const MONGODB_URI = dbConsts.dbUri && dbConsts.dbName ? `${dbConsts.dbUri}/${dbConsts.dbName}` : process.env.MONGODB_URI;
    const apply = process.argv.slice(2).includes('--apply');

    (async () => {
        const { estorefactory } = require('../../config/estorefactory.js');
        const { serviceTokens } = require('../../Services/Platform/ServiceTokens.js');
        const internalUrl = estorefactory().apps?.bidbison?.internalUrl;
        if (!MONGODB_URI || !internalUrl) {
            console.error('Need DB_URI/DB_NAME (or MONGODB_URI) and APP_BIDBISON_INTERNAL_URL.');
            process.exit(1);
        }
        await mongoose.connect(MONGODB_URI);
        try {
            const client = bidbisonMoveClient({ internalUrl, mintToken: (app, scopes) => serviceTokens().mintAppToken(app, scopes) });
            const report = await moveBidBisonAccounts({ client, apply, log: (m) => console.log(m) });
            printReport(report);
        } finally {
            await mongoose.disconnect();
        }
    })().catch((error) => {
        console.error(`BidBison move stopped: ${error.message}`);
        process.exit(1);
    });
}

module.exports = { moveBidBisonAccounts, bidbisonMoveClient, namesOf, placeholderPhones };
