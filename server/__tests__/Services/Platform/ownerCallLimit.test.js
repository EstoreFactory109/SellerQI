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
