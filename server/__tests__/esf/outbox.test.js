// SellerQI's jest setup replaces bullmq with a stub; these tests run the real worker, so they need the real one.
jest.unmock('bullmq');
require('./setup.js');
const assert = require('assert/strict');
const { createServer } = require('http');
const { randomUUID } = require('crypto');
const { Redis } = require('ioredis');
const { UnrecoverableError } = require('bullmq');
const { SigningKeys } = require('../../Services/Platform/signingKeys.js');
const { ServiceTokenService } = require('../../esf/services/serviceTokenService.js');
const { processAppSync } = require('../../esf/workers/appSyncWorker.js');
const { dispatchOutbox } = require('../../esf/workers/outboxDispatcher.js');
const { payloadBuilders } = require('../../esf/workers/payloads.js');
const { startWorkers } = require('../../esf/workers/runtime.js');
const { fakeClientStore, makeKeyPem } = require('./serviceHelpers.js');
const keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'kid-1', previousPublicKeys: [], issuer: 'estorefactory' });
const tokens = new ServiceTokenService(fakeClientStore(), keys);
// In-memory integration_outbox with the repository's contract.
const fakeOutbox = () => {
    const rows = new Map();
    let seq = 0;
    const log = [];
    const store = {
        rows,
        log,
        add(input) {
            const id = randomUUID();
            seq += 1;
            rows.set(id, {
                id, seq, app: input.app, type: input.type, userId: null, aggregateId: null, data: input.data ?? null, status: input.status ?? 'pending',
                attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), lastError: null, createdAt: new Date(), queuedAt: input.queuedAt ?? null, sentAt: null
            });
            return id;
        },
        async find(id) { return rows.get(id); },
        async listDue(apps, limit) {
            return [...rows.values()].filter((r) => r.status === 'pending' && apps.includes(r.app) && r.nextAttemptAt <= new Date()).slice(0, limit);
        },
        async markQueued(id) {
            const r = rows.get(id);
            if (r.status !== 'pending')
                return false;
            r.status = 'queued';
            r.queuedAt = new Date();
            return true;
        },
        async listStaleQueued(before) { return [...rows.values()].filter((r) => r.status === 'queued' && r.queuedAt < before); },
        async requeue(id) { const r = rows.get(id); r.status = 'pending'; r.queuedAt = null; log.push(`requeue ${id}`); },
        async recordAttempt(id, error) { const r = rows.get(id); r.attempts += 1; r.lastError = error; },
        async markSent(id) { const r = rows.get(id); r.status = 'sent'; r.sentAt = new Date(); r.attempts += 1; },
        async markFailed(id, error) { const r = rows.get(id); r.status = 'failed'; r.lastError = error; r.attempts += 1; },
        async markDead(id, error) { const r = rows.get(id); r.status = 'dead'; r.lastError = error; r.attempts += 1; }
    };
    return store;
};
const fakeFetch = (answer, seen = []) => (async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
    if (typeof answer === 'function')
        answer();
    return new Response(JSON.stringify({ ok: true }), { status: answer, headers: { 'content-type': 'application/json' } });
});
const deps = (store, fetchImpl, url = 'https://bidbison.test/internal/v1') => ({
    store,
    builders: payloadBuilders,
    internalUrl: (app) => (app === 'bidbison' ? url : ''),
    mintToken: (app, scopes) => tokens.mintAppToken(app, scopes),
    fetch: fetchImpl
});
const first = { attemptsMade: 0, maxAttempts: 8 };
describe('app-sync: sending one outbox row', () => {
    it('posts a signed call with an idempotency key, and marks the row sent', async () => {
        const store = fakeOutbox();
        const id = store.add({ app: 'bidbison', type: 'system.ping', data: JSON.stringify({ message: 'hello' }) });
        const seen = [];
        assert.equal(await processAppSync(id, first, deps(store, fakeFetch(200, seen))), 'sent');
        assert.equal(store.rows.get(id).status, 'sent');
        const [call] = seen;
        assert.equal(call.url, 'https://bidbison.test/internal/v1/ping');
        assert.equal(call.headers['idempotency-key'], id);
        assert.equal(call.body.data.message, 'hello');
        assert.equal(call.body.seq, 1);
        const claims = keys.verify(call.headers.authorization.slice(7), 'bidbison');
        assert.equal(claims.scope, 'system:ping');
        assert.equal(claims.sub, 'estorefactory');
    });
    it('treats 409 as already delivered and skips rows that are done', async () => {
        const store = fakeOutbox();
        const id = store.add({ app: 'bidbison', type: 'system.ping' });
        assert.equal(await processAppSync(id, first, deps(store, fakeFetch(409))), 'sent');
        const seen = [];
        assert.equal(await processAppSync(id, first, deps(store, fakeFetch(200, seen))), 'skipped');
        assert.equal(seen.length, 0);
    });
    it('marks a 4xx dead without retrying, but retries 429 / 5xx / network errors', async () => {
        const store = fakeOutbox();
        const refused = store.add({ app: 'bidbison', type: 'system.ping' });
        await assert.rejects(processAppSync(refused, first, deps(store, fakeFetch(400))), (e) => e instanceof UnrecoverableError);
        assert.equal(store.rows.get(refused).status, 'dead');
        for (const answer of [429, 503, () => { throw new TypeError('fetch failed'); }]) {
            const id = store.add({ app: 'bidbison', type: 'system.ping', status: 'queued' });
            await assert.rejects(processAppSync(id, first, deps(store, fakeFetch(answer))), (e) => !(e instanceof UnrecoverableError));
            assert.equal(store.rows.get(id).status, 'queued');
            assert.equal(store.rows.get(id).attempts, 1);
        }
    });
    it('marks the row failed on the last attempt, so it is never left queued', async () => {
        const store = fakeOutbox();
        const id = store.add({ app: 'bidbison', type: 'system.ping', status: 'queued' });
        await assert.rejects(processAppSync(id, { attemptsMade: 7, maxAttempts: 8 }, deps(store, fakeFetch(500))));
        assert.equal(store.rows.get(id).status, 'failed');
        assert.match(store.rows.get(id).lastError, /500/);
    });
    it('refuses unknown types for good and waits for a missing app URL', async () => {
        const store = fakeOutbox();
        const unknown = store.add({ app: 'bidbison', type: 'nope' });
        await assert.rejects(processAppSync(unknown, first, deps(store, fakeFetch(200))), (e) => e instanceof UnrecoverableError);
        assert.equal(store.rows.get(unknown).status, 'dead');
        const noUrl = store.add({ app: 'refunzo', type: 'system.ping', status: 'queued' });
        await assert.rejects(processAppSync(noUrl, first, deps(store, fakeFetch(200))), /INTERNAL_URL/);
    });
});
describe('outbox dispatcher', () => {
    it('queues due rows for enabled apps only, and recovers rows whose job vanished', async () => {
        const store = fakeOutbox();
        const due = store.add({ app: 'bidbison', type: 'system.ping' });
        const otherApp = store.add({ app: 'sellerqi', type: 'system.ping' });
        const lost = store.add({ app: 'bidbison', type: 'system.ping', status: 'queued', queuedAt: new Date(Date.now() - 3600_000) });
        const alive = store.add({ app: 'bidbison', type: 'system.ping', status: 'queued', queuedAt: new Date(Date.now() - 3600_000) });
        const added = [];
        const result = await dispatchOutbox({ store, enabledApps: ['bidbison'], addJob: async (id) => { added.push(id); }, jobExists: async (id) => id === alive });
        assert.deepEqual(added, [due]);
        assert.deepEqual(result, { queued: 1, recovered: 1 });
        assert.equal(store.rows.get(due).status, 'queued');
        assert.equal(store.rows.get(otherApp).status, 'pending');
        assert.equal(store.rows.get(lost).status, 'pending');
        assert.equal(store.rows.get(alive).status, 'queued');
    });
});
// End to end through a real Redis: outbox row -> dispatcher -> BullMQ -> worker -> signed HTTP call -> the app.
const redisUrl = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
// Probed once before the tests below; without a Redis they pass without running (as node:test's skip did).
let redisUp = false;
const probeRedis = async () => {
    const probe = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null });
    probe.on('error', () => undefined);
    try {
        await probe.connect();
        return (await probe.ping()) === 'PONG';
    }
    catch {
        return false;
    }
    finally {
        probe.disconnect();
    }
};
const waitFor = async (check, ms = 8000) => {
    const until = Date.now() + ms;
    while (!check()) {
        if (Date.now() > until)
            throw new Error('timed out');
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};
describe('worker process against a real Redis', () => {
    beforeAll(async () => { redisUp = await probeRedis(); });
    it('delivers an outbox row to the app and retries after a 503', async () => {
        if (!redisUp)
            return; // no Redis at TEST_REDIS_URL / 127.0.0.1:6379
        const received = [];
        let failNext = true;
        const app = createServer((req, res) => {
            let raw = '';
            req.on('data', (chunk) => { raw += chunk; });
            req.on('end', () => {
                if (failNext) {
                    failNext = false;
                    res.writeHead(503).end();
                    return;
                }
                received.push({ auth: String(req.headers.authorization), body: JSON.parse(raw) });
                res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
            });
        });
        await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${app.address().port}/internal/v1`;
        const store = fakeOutbox();
        const prefix = `esf-test-${randomUUID().slice(0, 8)}`;
        const runtime = await startWorkers({
            redisUrl,
            prefix,
            appSync: { ...deps(store, fetch, url) },
            dispatch: { store, enabledApps: ['bidbison'] },
            dispatchEveryMs: 200
        });
        // Retry fast in the test (the real backoff starts at 10 s).
        const id = store.add({ app: 'bidbison', type: 'system.ping', data: JSON.stringify({ message: 'through redis' }) });
        try {
            await runtime.appSyncQueue.add('push', { outboxId: id }, { jobId: id, attempts: 3, backoff: { type: 'fixed', delay: 100 } });
            await store.markQueued(id);
            await waitFor(() => store.rows.get(id).status === 'sent');
            assert.equal(received.length, 1);
            assert.equal(received[0].body.data.message, 'through redis');
            assert.equal(keys.verify(received[0].auth.slice(7), 'bidbison').scope, 'system:ping');
            assert.equal(store.rows.get(id).attempts, 2); // one 503, then delivered
            // And a row picked up by the repeating dispatcher, not added by hand.
            const viaDispatcher = store.add({ app: 'bidbison', type: 'system.ping' });
            await waitFor(() => store.rows.get(viaDispatcher).status === 'sent');
        }
        finally {
            await runtime.appSyncQueue.obliterate({ force: true }).catch(() => undefined);
            await runtime.dispatchQueue.obliterate({ force: true }).catch(() => undefined);
            await runtime.close();
            await new Promise((resolve) => app.close(resolve));
        }
    });
});
