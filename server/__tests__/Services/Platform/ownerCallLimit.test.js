const { limited, MAX } = require('../../../Services/Platform/ownerCallLimit.js');

const tick = () => new Promise((r) => setTimeout(r, 2));

test('never more than MAX calls at once; every call runs; a failure frees its slot', async () => {
    let now = 0;
    let peak = 0;
    const run = (i) => limited(async () => {
        now += 1; peak = Math.max(peak, now);
        await tick();
        now -= 1;
        if (i % 7 === 0) throw new Error('boom');
        return i;
    });
    const results = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => run(i)));
    expect(peak).toBe(MAX);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(34);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(6);
    // slots all free again
    let after = 0;
    await Promise.all(Array.from({ length: MAX }, () => limited(async () => { after += 1; await tick(); })));
    expect(after).toBe(MAX);
});

describe('withDeadline / limitedFetch: a call that never answers ends at the deadline', () => {
    const http = require('http');
    const { withDeadline, limitedFetch, stats } = require('../../../Services/Platform/ownerCallLimit.js');
    const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s)); });

    test('a run that never settles rejects with TimeoutError and its signal is aborted', async () => {
        let seen;
        const err = await withDeadline((signal) => { seen = signal; return new Promise(() => {}); }, 50).catch((e) => e);
        expect(err.name).toBe('TimeoutError');
        expect(seen.aborted).toBe(true);
    });

    test('a server that takes the request and never answers frees the slot at the deadline', async () => {
        const server = await listen(() => {}); // never answers
        try {
            const started = Date.now();
            const err = await limitedFetch(150)(`http://127.0.0.1:${server.address().port}/`, { method: 'POST', body: '{}' }).catch((e) => e);
            expect(err.name).toBe('TimeoutError');
            expect(Date.now() - started).toBeLessThan(2000);
            expect(stats().active).toBe(0);
        } finally { server.closeAllConnections(); server.close(); }
    });

    test('a body that stalls after the headers is aborted by the same deadline', async () => {
        const server = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"data":'); });
        try {
            const res = await limitedFetch(150)(`http://127.0.0.1:${server.address().port}/`);
            expect(stats().active).toBe(0); // the slot is free once the headers arrive
            const err = await res.json().catch((e) => e);
            expect(err).toBeInstanceOf(Error);
        } finally { server.closeAllConnections(); server.close(); }
    });

    test('a quick answer is read in full', async () => {
        const server = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
        try {
            const res = await limitedFetch(1000)(`http://127.0.0.1:${server.address().port}/`);
            expect(await res.json()).toEqual({ ok: true });
        } finally { server.closeAllConnections(); server.close(); }
    });
});
