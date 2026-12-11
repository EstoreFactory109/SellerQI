require('./setup.js'); // env first: the config is read when the modules below load
const assert = require('assert/strict');
const { AppProvisioningService, MAX_PROVISIONING_ATTEMPTS } = require('../../esf/services/appProvisioningService.js');
// A tiny in-memory stand-in for the repository with the same rules (one row per user and app; a failed row is re-requested).
const fakeStore = (rows = []) => {
    let n = 0;
    return {
        rows,
        find: async (userId, app) => rows.find((r) => r.userId === userId && r.app === app),
        findById: async (id) => rows.find((r) => r.id === id),
        listForUser: async (userId) => rows.filter((r) => r.userId === userId),
        request: async (userId, app, max) => {
            let row = rows.find((r) => r.userId === userId && r.app === app);
            if (!row) {
                row = { id: `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`, userId, app, status: 'pending', attempts: 0, requestedAt: new Date(), lastError: null, appUserRef: null };
                rows.push(row);
            }
            else if (row.status === 'failed' && row.attempts < max) {
                row.status = 'pending';
                row.lastError = null;
            }
            return row;
        }
    };
};
const service = (store = fakeStore()) => {
    const audits = [];
    return { store, audits, svc: new AppProvisioningService(store, { record: async (t) => { audits.push(t); } }) };
};
describe('app account provisioning (the first time someone opens an app)', () => {
    it('queues a person once per app and reports the status', async () => {
        const { svc, store, audits } = service();
        assert.equal(await svc.status('u1', 'bidbison'), 'none');
        assert.equal(await svc.ensure('u1', 'bidbison'), 'pending');
        assert.equal(await svc.ensure('u1', 'bidbison'), 'pending');
        assert.equal(store.rows.length, 1);
        assert.equal(audits.length, 1);
        assert.equal(await svc.ensure('u1', 'refunzo'), 'pending');
        assert.deepEqual(await svc.statuses('u1'), { sellerqi: 'none', bidbison: 'pending', refunzo: 'pending' });
    });
    it('leaves a ready account alone', async () => {
        const { svc, store } = service(fakeStore([{ id: 'a', userId: 'u1', app: 'bidbison', status: 'ready', attempts: 1, requestedAt: new Date(), lastError: null, appUserRef: '7' }]));
        assert.equal(await svc.ensure('u1', 'bidbison'), 'ready');
        assert.equal(store.rows[0].status, 'ready');
    });
    it('asks again after a failure, and stops after the attempt limit', async () => {
        const { svc, store } = service(fakeStore([{ id: 'a', userId: 'u1', app: 'bidbison', status: 'failed', attempts: 1, requestedAt: new Date(), lastError: 'down', appUserRef: null }]));
        assert.equal(await svc.ensure('u1', 'bidbison'), 'pending');
        store.rows[0].status = 'failed';
        store.rows[0].attempts = MAX_PROVISIONING_ATTEMPTS;
        await assert.rejects(svc.ensure('u1', 'bidbison'), (e) => e.statusCode === 503 && e.code === 'APP_ACCOUNT_FAILED');
    });
});
