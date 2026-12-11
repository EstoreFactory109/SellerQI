// "Is SellerQI's first analysis done?" for the services page: read in-process from SellerQI's User and onboarding checklist.
require('./setup.js');
const assert = require('assert/strict');
const { sellerqiAnalysisReader } = require('../../esf/apps/sellerqiAnalysis.js');
const { AppLaunchService, ANALYSIS_CACHE_MS } = require('../../esf/services/appLaunchService.js');
const USER = '6f1c2b0e-1d2a-4c3b-9a8e-7f6d5c4b3a21';
// A stand-in for the mongoose User model: findOne(...).select(...).lean()
const userModel = (doc) => ({ findOne: (query) => ({ select: () => ({ lean: async () => (doc && query.sfUserId === USER ? doc : null) }) }) });
describe('reading SellerQI\'s first analysis', () => {
    it('not done: analysing, with each marketplace (unknown statuses and junk cleaned up)', async () => {
        const read = sellerqiAnalysisReader({ model: userModel({ _id: 'm1', FirstAnalysisDone: false }), checklist: async (id) => {
            assert.equal(id, 'm1');
            return { marketplaces: [
                { country: 'US', region: 'NA', primary: true, fetch: { status: 'preparing', phase: 'sales', description: 'Getting your sales' } },
                { country: 'CA', region: 'NA', fetch: { status: 'weird' } },
                { country: 'DE', region: 'EU' }
            ] };
        } });
        const answer = await read(USER);
        assert.equal(answer.state, 'analysing');
        assert.equal(answer.marketplaces.length, 3);
        assert.equal(answer.marketplaces[0].primary, true);
        assert.equal(answer.marketplaces[0].phase, 'sales');
        assert.equal(answer.marketplaces[1].status, 'unknown');
        assert.equal(answer.marketplaces[2].status, 'unknown');
    });
    it('done: ready', async () => {
        const read = sellerqiAnalysisReader({ model: userModel({ _id: 'm1', FirstAnalysisDone: true }), checklist: async () => ({ marketplaces: [] }) });
        assert.equal((await read(USER)).state, 'ready');
    });
    it('no SellerQI user for that person yet: provisioning', async () => {
        const read = sellerqiAnalysisReader({ model: userModel(null), checklist: async () => ({ marketplaces: [] }) });
        assert.deepEqual(await read(USER), { state: 'provisioning' });
    });
    it('the marketplace list failing does not hide whether the analysis is done', async () => {
        const read = sellerqiAnalysisReader({ model: userModel({ _id: 'm1', FirstAnalysisDone: true }), checklist: async () => { throw new Error('queue down'); } });
        assert.deepEqual(await read(USER), { state: 'ready', marketplaces: [] });
    });
});
describe('the services page\'s analysis check', () => {
    const service = (opts = {}) => {
        const added = [];
        let reads = 0;
        let now = 1_000_000;
        const launcher = new AppLaunchService({ findById: async () => ({ id: USER, email: 'a@b.co', role: opts.role ?? 'user' }) }, { record: async () => undefined }, { ensure: async () => opts.status ?? 'ready' }, { add: async (row) => { added.push(row); return 'id'; }, hasOpen: async () => opts.open ?? false }, async () => { reads++; return { state: 'analysing', marketplaces: [] }; }, () => now);
        return { launcher, added, reads: () => reads, advance: (ms) => { now += ms; } };
    };
    it('reads the person\'s own SellerQI account and pushes nothing (SellerQI is this backend)', async () => {
        const s = service({ status: 'none' });
        assert.deepEqual(await s.launcher.analysis(USER), { state: 'analysing', marketplaces: [] });
        assert.equal(s.reads(), 1);
        assert.deepEqual(s.added, []);
    });
    it('reuses one answer for 30 seconds, so several tabs do not each ask SellerQI', async () => {
        const s = service();
        await s.launcher.analysis(USER);
        await s.launcher.analysis(USER);
        assert.equal(s.reads(), 1);
        s.advance(ANALYSIS_CACHE_MS);
        await s.launcher.analysis(USER);
        assert.equal(s.reads(), 2);
    });
    it('admins are never locked out (they open SellerQI\'s admin side)', async () => {
        const s = service({ role: 'admin', status: 'none' });
        assert.deepEqual(await s.launcher.analysis(USER), { state: 'admin' });
        assert.equal(s.reads(), 0);
        assert.deepEqual(s.added, []);
    });
});
