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

/**
 * Runs `run(signal)` with a hard deadline: after `timeoutMs` the signal is aborted AND the returned promise rejects, even if
 * `run` never settles. A plain AbortSignal.timeout was not enough: a call to a Bid Bison that took the request and never
 * answered stayed open for good (seen in the Step 4 check, Dec 2026: the request was never marked aborted), holding its slot.
 * The controller and timer are held here, so nothing can be collected before the deadline.
 */
function withDeadline(run, timeoutMs) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`no answer within ${timeoutMs} ms`);
            err.name = 'TimeoutError';
            controller.abort(err);
            reject(err);
        }, timeoutMs);
        if (timer.unref) timer.unref(); // never keeps the process alive
    });
    // the timer is left running after a success: the caller reads the body under the same signal, so the whole answer
    // (headers and body) has to arrive within timeoutMs, as with AbortSignal.timeout; aborting a finished request does nothing
    return Promise.race([Promise.resolve().then(() => run(controller.signal)), deadline])
        .catch((e) => { clearTimeout(timer); throw e; });
}

/**
 * fetch under the limit, with a fresh `timeoutMs` deadline from the moment it is sent (replaces the caller's signal). The slot is
 * free once the headers arrive or the deadline passes; the body, read by the caller under the same signal, must arrive by then too.
 */
function limitedFetch(timeoutMs) {
    return (url, init = {}) => limited(() => withDeadline((signal) => fetch(url, { ...init, signal }), timeoutMs));
}

const stats = () => ({ active, waiting: waiting.length, max: MAX });

module.exports = { limited, limitedFetch, withDeadline, stats, MAX };
