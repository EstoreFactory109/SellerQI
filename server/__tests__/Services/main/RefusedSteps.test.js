const RefusedSteps = require('../../../Services/main/RefusedSteps.js');

// In-memory stand-in for the RefusedStep collection
function fakeStore() {
    const docs = new Map();
    const key = (q) => `${q.User}|${q.country}|${q.region}`;
    return {
        docs,
        async updateOne(q, update) {
            const k = key(q);
            const doc = docs.get(k) || { User: q.User, country: q.country, region: q.region, steps: {} };
            for (const [path, v] of Object.entries(update.$set || {})) {
                if (path.startsWith('steps.')) doc.steps[path.slice(6)] = v; else doc[path] = path === 'steps' ? { ...v } : v;
            }
            for (const path of Object.keys(update.$unset || {})) if (path.startsWith('steps.')) delete doc.steps[path.slice(6)];
            docs.set(k, doc);
        },
        findOne(q) {
            const d = docs.get(key(q));
            return { lean: async () => (d ? { ...d, steps: { ...d.steps } } : null) };
        },
    };
}

function fakeQueue() {
    const jobs = new Map();
    return {
        jobs,
        async getJob(id) {
            const j = jobs.get(id);
            return j ? { getState: async () => j.state, remove: async () => jobs.delete(id) } : null;
        },
        async add(name, data, opts) { jobs.set(opts.jobId, { name, data, opts, state: 'delayed' }); },
    };
}

const deps = (over = {}) => {
    const store = fakeStore();
    const queue = fakeQueue();
    const cleared = [];
    return { store, queue, cleared, deps: { store, queue: () => queue, now: () => 0, clearCache: async (...a) => { cleared.push(a); }, ...over } };
};

describe('RefusedSteps.isRefusal', () => {
    it.each([
        ['Request failed with status code 429', true],
        ['QuotaExceeded: You exceeded your quota', true],
        ['Too Many Requests', true],
        ['Duplicate request detected by Amazon Ads API. Please wait a moment before retrying.', true],
        ['Request failed with status code 403', false],
        ['Access to requested resource is denied', false],
        [undefined, false],
    ])('%s -> %s', (msg, expected) => expect(RefusedSteps.isRefusal(msg)).toBe(expected));
});

describe('RefusedSteps.note', () => {
    it('remembers only refused steps it can re-run and queues one retry 30 minutes later', async () => {
        const { store, queue, deps: d } = deps();
        const noted = await RefusedSteps.note('u1', 'US', 'NA', [
            { name: 'Ledger Detail', error: 'QuotaExceeded' },
            { name: 'Finance Sync', error: 'status code 429' },
            { name: 'Ledger Summary', error: 'status code 403' },     // not busy: not retried
            { name: 'Product Reviews', error: 'Too Many Requests' }, // not a re-runnable step
        ], { deps: d });
        expect(noted).toEqual(['Ledger Detail', 'Finance Sync']);
        expect(store.docs.get('u1|US|NA').steps).toEqual({ 'Ledger Detail': 1, 'Finance Sync': 1 });
        const job = queue.jobs.get(RefusedSteps.jobIdOf('u1', 'US', 'NA'));
        expect(job.data).toMatchObject({ userId: 'u1', country: 'US', region: 'NA', phase: 'sched_refused_retry' });
        expect(job.opts.delay).toBe(30 * 60 * 1000);
    });

    it('does not queue a second job while one is waiting', async () => {
        const { queue, deps: d } = deps();
        const spy = jest.spyOn(queue, 'add');
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }], { deps: d });
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'FBA Reimbursements', error: '429' }], { deps: d });
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('queues a job of its own when the retry for this account is already running', async () => {
        const { queue, deps: d } = deps({ now: () => 42 });
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }], { deps: d });
        queue.jobs.get(RefusedSteps.jobIdOf('u1', 'US', 'NA')).state = 'active';
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }], { tries: 2, deps: d });
        expect([...queue.jobs.keys()]).toEqual([RefusedSteps.jobIdOf('u1', 'US', 'NA'), `${RefusedSteps.jobIdOf('u1', 'US', 'NA')}-42`]);
    });

    it('does nothing when nothing was refused, and never throws', async () => {
        const { queue, deps: d } = deps();
        expect(await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: 'boom' }], { deps: d })).toEqual([]);
        expect(queue.jobs.size).toBe(0);
        const broken = { ...d, store: { updateOne: async () => { throw new Error('db down'); } } };
        expect(await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }], { deps: broken })).toEqual([]);
    });
});

describe('RefusedSteps.run', () => {
    const ctx = { AccessToken: 'sp', AdsAccessToken: 'ads', RefreshToken: 'r', AdsRefreshToken: 'ar', ProfileId: 'p', marketplaceIds: ['m'], Base_URI: 'b' };

    function withSteps(results) {
        const calls = [];
        const saved = {};
        for (const [name, outcome] of Object.entries(results)) {
            saved[name] = RefusedSteps.STEPS[name].run;
            RefusedSteps.STEPS[name].run = async () => { calls.push(name); if (outcome instanceof Error) throw outcome; return outcome; };
        }
        return { calls, restore: () => Object.assign(RefusedSteps.STEPS, Object.fromEntries(Object.entries(saved).map(([n, run]) => [n, { ...RefusedSteps.STEPS[n], run }]))) };
    }

    it('re-runs remembered steps once each, keeps only those refused again, and queues the next try', async () => {
        const { store, queue, deps: d } = deps({ prepare: async () => ctx, tokenManager: () => ({}) });
        await RefusedSteps.note('u1', 'US', 'NA', [
            { name: 'Ledger Detail', error: '429' }, { name: 'Finance Sync', error: '429' }, { name: 'PPC Metrics', error: 'Duplicate request' },
        ], { deps: d });
        queue.jobs.clear();
        const s = withSteps({ 'Ledger Detail': { success: true }, 'Finance Sync': new Error('QuotaExceeded'), 'PPC Metrics': { success: false, message: 'bad data' } });
        try {
            const out = await RefusedSteps.run('u1', 'NA', 'US', { deps: d });
            expect(s.calls).toEqual(['Ledger Detail', 'Finance Sync', 'PPC Metrics']);
            expect(out.succeeded).toEqual(['Ledger Detail']);
            expect(out.refusedAgain).toEqual(['Finance Sync']);
            expect(out.failed.map((f) => f.name)).toEqual(['PPC Metrics']);
            expect(store.docs.get('u1|US|NA').steps).toEqual({ 'Finance Sync': 2 });
            expect(queue.jobs.size).toBe(1);
        } finally { s.restore(); }
    });

    it('clears the cached pages after a step was fetched, not when nothing was', async () => {
        const { cleared, queue, deps: d } = deps({ prepare: async () => ctx, tokenManager: () => ({}) });
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }], { deps: d });
        queue.jobs.clear();
        let s = withSteps({ 'Ledger Detail': new Error('429') });
        try { await RefusedSteps.run('u1', 'NA', 'US', { deps: d }); } finally { s.restore(); }
        expect(cleared).toEqual([]);
        s = withSteps({ 'Ledger Detail': { success: true } });
        try { await RefusedSteps.run('u1', 'NA', 'US', { deps: d }); } finally { s.restore(); }
        expect(cleared).toEqual([['u1', 'US', 'NA']]);
    });

    it('keeps the steps and tries again when the setup fails', async () => {
        const { store, queue, deps: d } = deps({ prepare: async () => { throw new Error('token refresh failed'); } });
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }, { name: 'Finance Sync', error: '429' }], { deps: d });
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Finance Sync', error: '429' }], { tries: 3, deps: d });
        queue.jobs.clear();
        const out = await RefusedSteps.run('u1', 'NA', 'US', { deps: d });
        expect(out.failed.map((f) => f.name)).toEqual(['Ledger Detail', 'Finance Sync']);
        expect(store.docs.get('u1|US|NA').steps).toEqual({ 'Ledger Detail': 2 });
        expect(queue.jobs.size).toBe(1);
    });

    it('gives up after 3 retries', async () => {
        const { store, queue, deps: d } = deps({ prepare: async () => ctx, tokenManager: () => ({}) });
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'Ledger Detail', error: '429' }], { tries: 3, deps: d });
        queue.jobs.clear();
        const s = withSteps({ 'Ledger Detail': new Error('429 Too Many Requests') });
        try {
            const out = await RefusedSteps.run('u1', 'NA', 'US', { deps: d });
            expect(out.gaveUp).toEqual(['Ledger Detail']);
            expect(store.docs.get('u1|US|NA').steps).toEqual({});
            expect(queue.jobs.size).toBe(0);
        } finally { s.restore(); }
    });

    it('skips a step whose token is missing and does nothing when nothing is remembered', async () => {
        const { deps: d } = deps({ prepare: async () => ({ ...ctx, AdsAccessToken: null }), tokenManager: () => ({}) });
        expect((await RefusedSteps.run('u1', 'NA', 'US', { deps: d })).retried).toEqual([]);
        await RefusedSteps.note('u1', 'US', 'NA', [{ name: 'PPC Metrics', error: '429' }], { deps: d });
        const out = await RefusedSteps.run('u1', 'NA', 'US', { deps: d });
        expect(out.retried).toEqual([]);
        expect(out.failed).toEqual([{ name: 'PPC Metrics', error: 'no Ads token' }]);
    });
});

describe('every re-runnable step matches a step name the first fetch logs', () => {
    it('names exist in Integration.js', () => {
        const src = require('fs').readFileSync(require('path').join(__dirname, '../../../Services/main/Integration.js'), 'utf8');
        for (const name of Object.keys(RefusedSteps.STEPS)) expect(src).toContain(`"${name}"`.replace(/"/g, src.includes(`"${name}"`) ? '"' : "'"));
    });
});
