/**
 * Sending outbox messages to BidBison and Refunzo.
 *   - sendMessage: one message, as a signed POST to the app's internal API. Returns once the app accepted it (2xx,
 *     or 409 = it already has it). Throws for BullMQ to retry, or UnrecoverableError when retrying cannot help.
 *   - dispatchOutbox: one round of the repeating job: moves due messages into the queue, and puts back messages
 *     whose queue job disappeared (e.g. Redis was flushed).
 * When an account.provision message is refused or runs out of retries, the person's account in that app is marked
 * failed, so their next "Open" asks again (up to AppAccounts.MAX_PROVISIONING_ATTEMPTS) instead of waiting forever.
 */
const { UnrecoverableError } = require('bullmq');
const logger = require('../../utils/Logger.js');

// 408 / 425 / 429 are "try again later"; every other 4xx means the app will never accept this message.
const RETRYABLE_4XX = new Set([408, 425, 429]);

/**
 * attempt: { attemptsMade, maxAttempts } (from BullMQ)
 * deps: { store (Services/Platform/Outbox), accounts (AppAccounts), builders, internalUrl(app), mintToken(app, scopes), fetch?, timeoutMs? }
 */
const sendMessage = async (outboxId, attempt, deps) => {
    const { store, accounts, builders, internalUrl, mintToken } = deps;
    const doFetch = deps.fetch ?? fetch;
    const row = await store.find(outboxId);
    if (!row || row.status === 'sent' || row.status === 'dead') return 'skipped';
    // Setting up an account (a new database, the plan, every Amazon token checked with Amazon) takes BidBison ~30 s.
    const timeoutMs = deps.timeoutMs ?? (row.type === 'account.provision' ? 60_000 : 15_000);
    const id = String(row._id);
    const label = `${row.app} ${row.type} ${id}`;
    const accountGaveUp = async (reason) => {
        if (row.type === 'account.provision' && row.userId) await accounts.markFailed(row.userId, row.app, reason);
    };
    const dead = async (reason) => {
        await store.markDead(id, reason);
        await accountGaveUp(reason);
        logger.warn(`[Platform] message ${label} refused for good: ${reason}`);
        throw new UnrecoverableError(reason);
    };
    const retry = async (reason) => {
        const last = attempt.attemptsMade + 1 >= attempt.maxAttempts;
        if (last) {
            await store.markFailed(id, reason);
            await accountGaveUp(reason);
        } else {
            await store.recordAttempt(id, reason);
        }
        logger.warn(`[Platform] message ${label} ${last ? 'failed, retries used up' : `will be retried (attempt ${attempt.attemptsMade + 1})`}: ${reason}`);
        throw new Error(reason);
    };

    const builder = builders[`${row.app}:${row.type}`] ?? builders[row.type];
    if (!builder) return dead(`no message builder for ${row.app}:${row.type}`);
    const base = internalUrl(row.app);
    if (!base) return retry(`APP_${row.app.toUpperCase()}_INTERNAL_URL is not set`);
    let request;
    try {
        request = await builder.build(row);
    } catch (error) {
        return retry(`could not build the message: ${error.message}`);
    }
    if (!request) return dead('nothing to send (the person or their plan is gone)');

    let response;
    try {
        response = await doFetch(`${base}${request.path}`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${mintToken(row.app, [request.scope])}`,
                'idempotency-key': id,
                'x-esf-event-type': row.type,
                'x-esf-seq': String(row.seq),
            },
            body: JSON.stringify({ id, type: row.type, seq: row.seq, createdAt: new Date(row.createdAt).toISOString(), data: request.body }),
        });
    } catch (error) {
        return retry(error.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : `network error: ${error.message}`);
    }
    if (response.ok || response.status === 409) {
        const answer = await response.json().catch(() => undefined);
        await builder.onAccepted?.(row, answer);
        await store.markSent(id);
        logger.info(`[Platform] message ${label} delivered (HTTP ${response.status})`);
        return 'sent';
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 400 && response.status < 500 && !RETRYABLE_4XX.has(response.status)) return dead(`app answered HTTP ${response.status}`);
    return retry(`app answered HTTP ${response.status}`);
};

/** deps: { store, addJob(id), jobExists(id), enabledApps, batchSize?, staleAfterMs? } */
const dispatchOutbox = async (deps) => {
    const { store, addJob, jobExists, enabledApps, batchSize = 100, staleAfterMs = 15 * 60_000 } = deps;
    let queued = 0;
    for (const row of await store.listDue(enabledApps, batchSize)) {
        const id = String(row._id);
        // Job first, then the row: if we stop in between, the next round adds the same job id again, which changes nothing.
        await addJob(id);
        if (await store.markQueued(id)) queued += 1;
    }
    let recovered = 0;
    for (const row of await store.listStaleQueued(new Date(Date.now() - staleAfterMs), batchSize)) {
        const id = String(row._id);
        if (!(await jobExists(id))) {
            await store.requeue(id);
            recovered += 1;
        }
    }
    if (queued || recovered) logger.info(`[Platform] outbox dispatched: ${queued} queued, ${recovered} recovered`);
    return { queued, recovered };
};

module.exports = { sendMessage, dispatchOutbox, RETRYABLE_4XX };
