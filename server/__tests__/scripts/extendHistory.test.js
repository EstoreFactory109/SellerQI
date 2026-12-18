// One-time top-up of existing customers' history to the central-fetch window: pure planning, and the run with fakes.
const { extendHistory, planAccount, parseArgs, windowStart, delayFor, jobIdOf } = require('../../scripts/migrations/extendHistory.js');

const query = (result) => ({ sort: () => ({ lean: async () => result }), lean: async () => result });

function fakes({ sellers, oldest = {}, denied = new Set(), active = null, queued = new Set() }) {
    const added = [];
    return {
        added,
        deps: {
            Seller: { find: () => ({ lean: async () => sellers }) },
            DailySkuFinance: { findOne: (f) => query(oldest[`${f.User}-${f.country}`] ? { date: oldest[`${f.User}-${f.country}`] } : null) },
            activeUserIds: active,
            yesterdayOf: (country) => (country === 'XX' ? null : '2026-12-17'),
            isAuthDenied: async (user, country) => denied.has(`${user}-${country}`),
            queue: { add: async (name, data, opts) => { added.push({ name, data, opts }); } },
            shouldSkip: async (_q, jobId) => queued.has(jobId),
            jobOpts: { attempts: 3, priority: 10 },
            phase: 'sched_finance_catchup',
        },
    };
}

const acct = (country, region = 'NA', token = 'rt') => ({ country, region, spiRefreshToken: token });

describe('extendHistory planning', () => {
    test('window start is the first of N days ending yesterday', () => {
        expect(windowStart('2026-12-17', 365)).toBe('2025-12-18');
        expect(windowStart('2026-12-17', 1)).toBe('2026-12-17');
    });

    test('queues only accounts whose oldest day is newer than the window start', () => {
        const base = { yesterday: '2026-12-17', days: 365, authDenied: false };
        expect(planAccount({ ...base, oldest: '2026-11-17' })).toEqual({ action: 'queue', start: '2025-12-18', missingDays: 334 });
        expect(planAccount({ ...base, oldest: '2025-12-18' })).toEqual({ action: 'skip', reason: 'already_full' });
        expect(planAccount({ ...base, oldest: '2025-01-01' })).toEqual({ action: 'skip', reason: 'already_full' });
        expect(planAccount({ ...base, oldest: null })).toEqual({ action: 'skip', reason: 'no_history' });
        expect(planAccount({ ...base, oldest: '2026-11-17', authDenied: true })).toEqual({ action: 'skip', reason: 'auth_denied' });
        expect(planAccount({ ...base, yesterday: null, oldest: '2026-11-17' })).toEqual({ action: 'skip', reason: 'unknown_marketplace' });
    });

    test('arguments: preview by default, days capped at 731', () => {
        expect(parseArgs([])).toEqual({ apply: false, days: 365, perHour: 20, userId: null, limit: null });
        expect(parseArgs(['--apply', '--days=900', '--per-hour=6', '--user-id=abc', '--limit=2'])).toEqual({ apply: true, days: 731, perHour: 6, userId: 'abc', limit: 2 });
        expect(parseArgs(['--days=0']).days).toBe(365);
    });

    test('paces about perHour jobs an hour', () => {
        expect(delayFor(0, 20)).toBe(0);
        expect(delayFor(1, 20)).toBe(180000);
        expect(delayFor(20, 20)).toBe(3600000);
    });
});

describe('extendHistory run', () => {
    const sellers = [
        { User: 'u1', sellerAccount: [acct('US'), acct('CA'), acct('MX', 'NA', null)] },
        { User: 'u2', sellerAccount: [acct('UK', 'EU')] },
        { User: 'u3', sellerAccount: [acct('DE', 'EU')] },
        { User: 'u4', sellerAccount: [acct('AU', 'FE')] },
    ];
    const oldest = { 'u1-US': '2026-11-17', 'u1-CA': '2025-06-01', 'u2-UK': '2026-10-01', 'u3-DE': '2026-12-01', 'u4-AU': '2026-11-01' };

    test('preview queues nothing and lists what it would do', async () => {
        const { deps, added } = fakes({ sellers, oldest, denied: new Set(['u3-DE']), active: new Set(['u1', 'u2', 'u3']) });
        const report = await extendHistory({ apply: false, days: 365, perHour: 20 }, deps);
        expect(added).toHaveLength(0);
        expect(report.queued.map((q) => `${q.userId}-${q.country}`)).toEqual(['u1-US', 'u2-UK']);
        expect(report.queued[0]).toMatchObject({ from: '2025-12-18', oldest: '2026-11-17', jobId: jobIdOf('u1', 'US', 'NA', '2025-12-18', '2026-12-17') });
        expect(report.skipped).toEqual({ already_full: 1, no_token: 1, auth_denied: 1, inactive: 1 });
    });

    test('apply queues one paced catch-up job per account, at the catch-up options', async () => {
        const { deps, added } = fakes({ sellers, oldest });
        const report = await extendHistory({ apply: true, days: 365, perHour: 20 }, deps);
        expect(report.queued).toHaveLength(4);
        expect(added[0]).toEqual({
            name: 'process-user-data',
            data: expect.objectContaining({ userId: 'u1', country: 'US', region: 'NA', phase: 'sched_finance_catchup', enqueuedBy: 'history-extend', phaseData: { catchupDates: ['2025-12-18'] } }),
            opts: { jobId: 'history-extend-u1-US-NA-2025-12-18_2026-12-17', delay: 0, attempts: 3, priority: 10 },
        });
        expect(added.map((a) => a.opts.delay)).toEqual([0, 180000, 360000, 540000]);
    });

    test('a job already waiting is not queued twice, and a failure on one account does not stop the run', async () => {
        const { deps, added } = fakes({ sellers, oldest, queued: new Set(['history-extend-u1-US-NA-2025-12-18_2026-12-17']) });
        deps.isAuthDenied = async (user) => { if (user === 'u2') throw new Error('db down'); return false; };
        const realFind = deps.DailySkuFinance.findOne;
        deps.DailySkuFinance.findOne = (f) => { if (f.User === 'u3') throw new Error('read failed'); return realFind(f); };
        const report = await extendHistory({ apply: true, days: 365, perHour: 20 }, deps);
        expect(report.skipped.already_queued).toBe(1);
        expect(report.failed).toEqual([{ userId: 'u3', country: 'DE', region: 'EU', error: 'read failed' }]);
        // u2's auth check failing counts as not denied (same as the sweeper), so it is still queued.
        expect(added.map((a) => a.data.userId)).toEqual(['u2', 'u4']);
    });

    test('--limit stops after that many queued', async () => {
        const { deps, added } = fakes({ sellers, oldest });
        const report = await extendHistory({ apply: true, days: 365, perHour: 20, limit: 1 }, deps);
        expect(added).toHaveLength(1);
        expect(report.skipped.over_limit).toBeGreaterThan(0);
    });
});

describe('resumable top-up: holes inside the window', () => {
    const { firstHole } = require('../../scripts/migrations/extendHistory.js');
    const days = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10));

    it('finds the run before the oldest day and a 14+ day hole a stopped run left, not a few quiet days', () => {
        expect(firstHole(days('2026-01-10', 5), '2026-01-01')).toBe('2026-01-01');
        const stopped = [...days('2026-01-01', 30), ...days('2026-03-01', 30)];
        expect(firstHole(stopped, '2026-01-01')).toBe('2026-01-31');
        const quiet = [...days('2026-01-01', 30), ...days('2026-02-10', 30)];
        expect(firstHole(quiet, '2026-01-01')).toBeNull();
    });

    it('queues from the hole when the oldest day already reaches the window start', () => {
        const stored = [...days('2025-12-18', 31), ...days('2026-06-01', 200)];
        const plan = planAccount({ oldest: stored[0], yesterday: '2026-12-17', days: 365, authDenied: false, storedDays: stored });
        expect(plan).toMatchObject({ action: 'queue', start: '2026-01-18' });
        const full = planAccount({ oldest: '2025-12-18', yesterday: '2026-12-17', days: 365, authDenied: false, storedDays: days('2025-12-18', 365) });
        expect(full.action).toBe('skip');
    });
});
