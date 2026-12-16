/**
 * Shared by the one-time moves of BidBison's and Refunzo's customers onto the one eStore Factory sign-in
 * (linkBidBisonAccounts.js, linkRefunzoAccounts.js): names, placeholder phones, the app's internal API client,
 * the AppAccount row and the printed report. Never prints a password or token.
 */
const crypto = require('crypto');
const AppAccount = require('../../../models/platform/AppAccountModel.js');

const PAGE = 100;

/** A name part that fits the model (2 to 50 characters), else the fallback. */
const fit = (value, fallback) => {
    const v = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 50).trim();
    return v.length >= 2 ? v : fallback;
};

/** First and last name from the app's first/last name, else its one `name`, else the email. */
function namesOf(account) {
    const words = String(account.name ?? '').trim().split(/\s+/).filter(Boolean);
    const local = String(account.email).split('@')[0].replace(/[^a-zA-Z0-9]+/g, ' ').trim();
    const first = fit(account.firstName || words[0] || local, 'Customer');
    const last = fit(account.lastName || words.slice(1).join(' '), '--');
    return { firstName: first, lastName: last };
}

/**
 * Unique placeholder numbers (the phone index is unique); needsPhoneUpdate makes the dashboard ask for the real one.
 * BidBison's ids are numbers (000/001 + the id); Refunzo's are GUIDs (002/003 + 12 digits from its hash), so the two never meet.
 */
const placeholderPhones = (appUserRef, app = 'bidbison') => {
    if (app === 'bidbison') {
        const ref = String(appUserRef).padStart(7, '0');
        return { phone: `000${ref}`, whatsapp: `001${ref}` };
    }
    const digits = (BigInt(`0x${crypto.createHash('sha256').update(String(appUserRef).toLowerCase()).digest('hex').slice(0, 15)}`) % 10n ** 12n)
        .toString().padStart(12, '0');
    return { phone: `002${digits}`, whatsapp: `003${digits}` };
};

/** Talks to an app's internal API (/accounts/export, /link, /connections) with a signed, short-lived service token. */
function appMoveClient(app, { internalUrl, mintToken, fetchImpl = fetch, timeoutMs = 20000, name = app }) {
    const post = async (route, scope, body) => {
        const response = await fetchImpl(`${internalUrl}${route}`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${mintToken(app, [scope])}` },
            body: JSON.stringify(body),
        });
        const json = await response.json().catch(() => ({}));
        const message = json.message ?? json.error?.message;
        return { status: response.status, ok: response.ok, data: json.data, message };
    };
    return {
        async exportPage(afterId) {
            const r = await post('/accounts/export', 'accounts:export', { afterId, limit: PAGE });
            if (!r.ok) throw new Error(`${name} export refused: HTTP ${r.status} ${r.message ?? ''}`.trim());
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
            if (!r.ok) throw new Error(`${name} connections refused: HTTP ${r.status} ${r.message ?? ''}`.trim());
            return r.data;
        },
    };
}

/** The app account is there and its data is in: Open tool works at once. */
async function markAppAccount(userId, app, appUserRef) {
    const now = new Date();
    await AppAccount.updateOne(
        { userId, app },
        {
            $set: { status: 'ready', appUserRef, readyAt: now, dataReadyAt: now, lastError: null },
            $setOnInsert: { requestedAt: now, attempts: 0 },
        },
        { upsert: true }
    );
}

/** Prints "label: n" and one line per entry. */
const printList = (label, list) => {
    console.log(`${label}: ${list.length}`);
    for (const item of list) console.log(`  - ${item}`);
};

const firstLine = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 160);

module.exports = { PAGE, fit, namesOf, placeholderPhones, appMoveClient, markAppAccount, printList, firstLine };
