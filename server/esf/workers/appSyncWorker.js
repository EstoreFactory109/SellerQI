const { UnrecoverableError } = require('bullmq');
const { logger } = require('../utils/logger.js');
// 408 / 425 / 429 are "try again later"; every other 4xx means the app will never accept this message.
const RETRYABLE_4XX = new Set([408, 425, 429]);
// Sends one outbox row to its app. Returns when the app accepted it (2xx, or 409 = already have it). Throws to make BullMQ retry,
// or UnrecoverableError when retrying cannot help. On the last attempt the row is marked failed, so it is never left "queued".
const processAppSync = async (outboxId, attempt, deps) => {
    const { store, builders, internalUrl, mintToken, timeoutMs = 15_000 } = deps;
    const doFetch = deps.fetch ?? fetch;
    const row = await store.find(outboxId);
    if (!row || row.status === 'sent' || row.status === 'dead')
        return 'skipped';
    const dead = async (reason) => {
        await store.markDead(row.id, reason);
        logger.warn('Outbox message refused for good', { outboxId: row.id, app: row.app, type: row.type, reason });
        throw new UnrecoverableError(reason);
    };
    const retry = async (reason) => {
        const last = attempt.attemptsMade + 1 >= attempt.maxAttempts;
        if (last)
            await store.markFailed(row.id, reason);
        else
            await store.recordAttempt(row.id, reason);
        logger.warn(last ? 'Outbox message failed, retries used up' : 'Outbox message will be retried', {
            outboxId: row.id, app: row.app, type: row.type, attempt: attempt.attemptsMade + 1, reason
        });
        throw new Error(reason);
    };
    // Per-app builder first ("bidbison:account.provision"), then one shared by every app ("system.ping").
    const builder = builders[`${row.app}:${row.type}`] ?? builders[row.type];
    if (!builder)
        return dead(`no payload builder for type ${row.type}`);
    // Handed over in-process (SellerQI's own work): no HTTP call. A 4xx refusal (bad data) is final; anything else is retried.
    if (builder.deliver) {
        let delivered;
        try {
            delivered = await builder.deliver(row);
        }
        catch (error) {
            const status = Number(error?.statusCode);
            if (status >= 400 && status < 500 && !RETRYABLE_4XX.has(status))
                return dead(`refused: ${error.message}`);
            return retry(`could not hand it over: ${error?.message}`);
        }
        if (delivered === null)
            return dead('nothing to send (source data is gone)');
        await store.markSent(row.id);
        logger.info('Outbox message delivered', { outboxId: row.id, app: row.app, type: row.type, inProcess: true });
        return 'sent';
    }
    const base = internalUrl(row.app);
    if (!base)
        return retry(`APP_${row.app.toUpperCase()}_INTERNAL_URL is not set`);
    let request;
    try {
        request = await builder.build(row);
    }
    catch (error) {
        return retry(`could not build the message: ${error.message}`);
    }
    if (!request)
        return dead('nothing to send (source data is gone)');
    let response;
    try {
        response = await doFetch(`${base}${request.path}`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${mintToken(row.app, [request.scope])}`,
                'idempotency-key': row.id,
                'x-esf-event-type': row.type,
                'x-esf-seq': String(row.seq)
            },
            body: JSON.stringify({ id: row.id, type: row.type, seq: row.seq, createdAt: row.createdAt.toISOString(), data: request.body })
        });
    }
    catch (error) {
        const name = error.name;
        return retry(name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : `network error: ${error.message}`);
    }
    if (response.ok || response.status === 409) {
        const answer = await response.json().catch(() => undefined);
        await builder.onAccepted?.(row, answer);
        await store.markSent(row.id);
        logger.info('Outbox message delivered', { outboxId: row.id, app: row.app, type: row.type, status: response.status });
        return 'sent';
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 400 && response.status < 500 && !RETRYABLE_4XX.has(response.status))
        return dead(`app answered HTTP ${response.status}`);
    return retry(`app answered HTTP ${response.status}`);
};

module.exports = { processAppSync };
