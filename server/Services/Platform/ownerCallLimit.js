/**
 * One limit, per process, on the direct reads SellerQI sends to Bid Bison and Refunzo (OwnerAds, OwnerRefunds), so a batch job
 * that builds many accounts at once (the weekly email job starts every seller together) never sends one live call per account
 * at the same moment. Calls past the limit wait their turn; a call's timeout starts when it is sent, not while it waits.
 * OWNER_READ_MAX_PARALLEL (default 6).
 */
const MAX = Math.max(1, Number(process.env.OWNER_READ_MAX_PARALLEL) || 6);

let active = 0;
const waiting = [];

/** Runs `run` when a slot is free. A finished call hands its slot straight to the next waiting one. */
async function limited(run) {
    if (active >= MAX) await new Promise((resolve) => waiting.push(resolve));
    else active += 1;
    try {
        return await run();
    } finally {
        const next = waiting.shift();
        if (next) next();
        else active -= 1;
    }
}

/** fetch under the limit, with a fresh `timeoutMs` timeout from the moment it is sent (replaces the caller's signal). */
function limitedFetch(timeoutMs) {
    return (url, init = {}) => limited(() => fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }));
}

const stats = () => ({ active, waiting: waiting.length, max: MAX });

module.exports = { limited, limitedFetch, stats, MAX };
