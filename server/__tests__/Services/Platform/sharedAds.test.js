/**
 * Central fetch, Phase 3 step 4: SellerQI reads the Ads campaign reports BidBison already has (ESF_SHARED_ADS) instead of
 * asking Amazon for a new report.
 */
const assert = require('assert/strict');
const SharedAds = require('../../../Services/Platform/SharedAds.js');

const saved = process.env.ESF_SHARED_ADS;
afterEach(() => {
    if (saved === undefined) delete process.env.ESF_SHARED_ADS; else process.env.ESF_SHARED_ADS = saved;
});

const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const args = { userId: 'u1', profileId: '123', adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', columns: ['date', 'campaignId', 'cost'], from: '2026-12-01', to: '2026-12-02' };
const deps = (answer, calls = []) => ({
    internalUrl: () => 'https://bb.test/internal/v1',
    mintToken: () => 'tok',
    sfIdOf: async () => SF,
    fetch: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization });
        return answer === null ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, json: async () => ({ data: answer }) };
    },
});
const reader = (files) => ({
    status: async (id) => (files[id] ? { ready: true, handle: { location: id } } : 'PROCESSING'),
    download: async (location) => files[location],
});

describe('SharedAds', () => {
    it('defaults to own and accepts compare / shared', () => {
        delete process.env.ESF_SHARED_ADS;
        assert.equal(SharedAds.mode(), 'own');
        process.env.ESF_SHARED_ADS = 'shared';
        assert.equal(SharedAds.mode(), 'shared');
        process.env.ESF_SHARED_ADS = 'nonsense';
        assert.equal(SharedAds.mode(), 'own');
    });

    it('asks BidBison with the person, profile, report and days', async () => {
        const calls = [];
        const rows = await SharedAds.sharedRows(args, reader({ r1: [{ date: '2026-12-01', campaignId: 1, cost: 2, extra: 9 }, { date: '2026-12-02', campaignId: 1, cost: 3 }] }),
            deps({ reports: [{ reportId: 'r1' }], noData: [], missing: [] }, calls));
        assert.equal(calls[0].url, 'https://bb.test/internal/v1/data/ads-reports');
        assert.deepEqual(calls[0].body, { sfUserId: SF, profileId: '123', adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', from: '2026-12-01', to: '2026-12-02' });
        assert.equal(calls[0].auth, 'Bearer tok');
        assert.deepEqual(rows, [{ date: '2026-12-01', campaignId: 1, cost: 2 }, { date: '2026-12-02', campaignId: 1, cost: 3 }]);
    });

    it('leaves out rows outside the window (a multi-day report can reach past it)', async () => {
        const rows = await SharedAds.sharedRows(args, reader({ r1: [{ date: '2026-11-30', campaignId: 1, cost: 1 }, { date: '2026-12-02', campaignId: 1, cost: 3 }] }),
            deps({ reports: [{ reportId: 'r1' }], noData: [], missing: [] }));
        assert.deepEqual(rows, [{ date: '2026-12-02', campaignId: 1, cost: 3 }]);
    });

    it('asks Amazon itself when BidBison misses a day, cannot answer, a report is not readable, or a column is missing', async () => {
        assert.equal(await SharedAds.sharedRows(args, reader({}), deps({ reports: [], noData: [], missing: ['2026-12-02'] })), null);
        assert.equal(await SharedAds.sharedRows(args, reader({}), deps(null)), null);
        assert.equal(await SharedAds.sharedRows(args, reader({}), deps({ reports: [{ reportId: 'gone' }], noData: [], missing: [] })), null);
        assert.equal(await SharedAds.sharedRows(args, reader({ r1: [{ date: '2026-12-01', campaignId: 1 }] }),
            deps({ reports: [{ reportId: 'r1' }], noData: [], missing: [] })), null);
        assert.equal(await SharedAds.sharedRows(args, reader({}), { ...deps({}), internalUrl: () => '' }), null);
    });

    it('keeps each report\'s rows only for the days it was picked for (no day counted twice)', async () => {
        const files = {
            chunk: [{ date: '2026-12-01', campaignId: 1, cost: 1 }, { date: '2026-12-02', campaignId: 1, cost: 9 }],
            day2: [{ date: '2026-12-02', campaignId: 1, cost: 2 }],
        };
        const rows = await SharedAds.sharedRows(args, reader(files), deps({
            reports: [{ reportId: 'chunk', days: ['2026-12-01'] }, { reportId: 'day2', days: ['2026-12-02'] }], noData: [], missing: [],
        }));
        assert.deepEqual(rows, [{ date: '2026-12-01', campaignId: 1, cost: 1 }, { date: '2026-12-02', campaignId: 1, cost: 2 }]);
    });

    it('asks Amazon itself when a report was asked for before its day settled', async () => {
        const early = Math.floor(SharedAds.settledAt('2026-12-02') / 1000) - 60;
        const files = { r1: [{ date: '2026-12-01', campaignId: 1, cost: 1 }, { date: '2026-12-02', campaignId: 1, cost: 2 }] };
        const answer = (requestedAt) => ({ reports: [{ reportId: 'r1', days: ['2026-12-01', '2026-12-02'], requestedAt }], noData: [], missing: [] });
        assert.equal(await SharedAds.sharedRows(args, reader(files), deps(answer(early))), null);
        assert.equal((await SharedAds.sharedRows(args, reader(files), deps(answer(early + 120)))).length, 2);
    });

    it('reads a report that came wrapped ({ data: [...] })', async () => {
        const rows = await SharedAds.sharedRows(args, reader({ r1: { data: [{ date: '2026-12-01', campaignId: 1, cost: 2 }] } }),
            deps({ reports: [{ reportId: 'r1' }], noData: [], missing: [] }));
        assert.deepEqual(rows, [{ date: '2026-12-01', campaignId: 1, cost: 2 }]);
    });

    it('takes empty days as no rows', async () => {
        const rows = await SharedAds.sharedRows(args, reader({}), deps({ reports: [], noData: ['2026-12-01', '2026-12-02'], missing: [] }));
        assert.deepEqual(rows, []);
    });

    it('compares whole rows', () => {
        const cols = ['date', 'campaignId', 'cost'];
        const own = [{ date: '2026-12-01', campaignId: 1, cost: 2.000001 }, { date: '2026-12-01', campaignId: 2, cost: 5 }];
        assert.deepEqual(SharedAds.compareRows(own, [{ date: '2026-12-01', campaignId: 1, cost: 2 }, { date: '2026-12-01', campaignId: 2, cost: 5 }], cols),
            { both: 2, onlyTheirs: 0, onlyOurs: 0, same: true });
        assert.deepEqual(SharedAds.compareRows(own, [{ date: '2026-12-01', campaignId: 1, cost: 2 }, { date: '2026-12-01', campaignId: 2, cost: 6 }], cols),
            { both: 1, onlyTheirs: 1, onlyOurs: 1, same: false });
    });

    it('compares only in compare mode and never throws', async () => {
        process.env.ESF_SHARED_ADS = 'own';
        assert.equal(await SharedAds.compareWithShared(args, [], reader({}), deps({})), null);
        process.env.ESF_SHARED_ADS = 'compare';
        const result = await SharedAds.compareWithShared(args, [{ date: '2026-12-01', campaignId: 1, cost: 2 }],
            reader({ r1: [{ date: '2026-12-01', campaignId: 1, cost: 2 }] }), deps({ reports: [{ reportId: 'r1' }], noData: [], missing: [] }));
        assert.equal(result.same, true);
        const broken = await SharedAds.compareWithShared(args, [], { status: async () => { throw new Error('boom'); } },
            deps({ reports: [{ reportId: 'r1' }], noData: [], missing: [] }));
        assert.equal(broken, null);
    });
});

describe('GetPPCMetrics with ESF_SHARED_ADS=shared', () => {
    const ppc = require('../../../Services/AmazonAds/GetPPCMetrics.js');

    it('shared mode hands the report over without asking Amazon, and the status check answers ready', async () => {
        process.env.ESF_SHARED_ADS = 'shared';
        const spy = jest.spyOn(SharedAds, 'sharedRows').mockResolvedValue([{ date: '2026-12-01', campaignId: 1, cost: 2 }]);
        const [spec] = ppc.buildPpcMetricsSpecs({ userId: 'u1', country: 'US', accessToken: 't', profileId: '1', region: 'NA', startDate: '2026-12-01', endDate: '2026-12-02' });
        const handleId = await spec.submit();
        assert.match(handleId, /^shared-ads:/);
        const status = await spec.checkStatusOnce(handleId);
        assert.equal(status.ready, true);
        assert.equal(status.handle.shared, handleId);
        assert.equal(spy.mock.calls[0][0].reportTypeId, 'spCampaigns');
        assert.equal(spy.mock.calls[0][0].from, '2026-12-01');
        spy.mockRestore();
    });
    describe('wrapSpec (the other daily Ads reports)', () => {
        const answer = { reports: [{ reportId: 'r1', startDate: '2026-12-01', endDate: '2026-12-02' }], noData: [], missing: [] };
        const files = { r1: [{ date: '2026-12-01', campaignId: 'c1', cost: 2, extra: 'x' }, { date: '2026-12-02', campaignId: 'c1', cost: 3 }] };
        const own = (calls) => ({
            submit: async () => { calls.push('submit'); return 'own-id'; },
            checkStatusOnce: async () => { calls.push('status'); return { ready: true, handle: { location: 'own-loc' } }; },
            finalize: async (handle) => { calls.push(['finalize', handle.location]); return handle.location; },
        });

        it('own mode: the service runs exactly as before', async () => {
            delete process.env.ESF_SHARED_ADS;
            const calls = [];
            const spec = SharedAds.wrapSpec(own(calls), args, { ...deps(answer), reader: reader(files) });
            assert.equal(await spec.submit(), 'own-id');
            assert.deepEqual(await spec.checkStatusOnce('own-id'), { ready: true, handle: { location: 'own-loc' } });
            assert.equal(await spec.finalize({ location: 'own-loc' }), 'own-loc');
            assert.deepEqual(calls, ['submit', 'status', ['finalize', 'own-loc']]);
        });

        it('shared mode: no Amazon report is made and the service reads BidBison\'s rows', async () => {
            process.env.ESF_SHARED_ADS = 'shared';
            const calls = [];
            const spec = SharedAds.wrapSpec(own(calls), args, { ...deps(answer), reader: reader(files) });
            const id = await spec.submit();
            assert.ok(SharedAds.isShared(id));
            assert.deepEqual(await spec.checkStatusOnce(id), { ready: true, handle: { location: id } });
            assert.deepEqual(await SharedAds.takeRows(id, 't'), [
                { date: '2026-12-01', campaignId: 'c1', cost: 2 },
                { date: '2026-12-02', campaignId: 'c1', cost: 3 },
            ]);
            assert.ok(!calls.includes('submit'));
        });

        it('shared mode: a missing day falls back to the service\'s own report', async () => {
            process.env.ESF_SHARED_ADS = 'shared';
            const calls = [];
            const gap = { reports: [{ reportId: 'r1', startDate: '2026-12-01', endDate: '2026-12-01' }], noData: [], missing: ['2026-12-02'] };
            const spec = SharedAds.wrapSpec(own(calls), args, { ...deps(gap), reader: reader(files) });
            assert.equal(await spec.submit(), 'own-id');
        });

        it('a shared id read by another worker or after a restart reads BidBison\'s reports again', async () => {
            const id = SharedAds.sharedIdFor({ ...args, region: 'NA' });
            assert.deepEqual(SharedAds.requestOf(id), { ...args, region: 'NA' });
            const rows = await SharedAds.takeRows(id, 't', { ...deps(answer), reader: reader(files) });
            assert.deepEqual(rows, [{ date: '2026-12-01', campaignId: 'c1', cost: 2 }, { date: '2026-12-02', campaignId: 'c1', cost: 3 }]);
        });

        it('a shared id that cannot be read now throws, so the job fails like a failed download', async () => {
            await assert.rejects(() => SharedAds.takeRows('shared-ads:gone', 't'));
            const id = SharedAds.sharedIdFor({ ...args, region: 'NA' });
            await assert.rejects(() => SharedAds.takeRows(id, 't', { ...deps({ reports: [], noData: [], missing: ['2026-12-01'] }), reader: reader({}) }));
        });
    });
});
