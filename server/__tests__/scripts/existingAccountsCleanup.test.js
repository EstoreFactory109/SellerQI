/**
 * One-time cleanup of existing accounts: served marks only for served people's own app accounts.
 */
const assert = require('assert/strict');
const { planCleanup, runCleanup } = require('../../scripts/migrations/existingAccountsCleanup.js');

const pro = { isVerified: true, packageType: 'PRO', subscriptionStatus: 'active' };
const both = { sellerAccount: [{ adsRefreshToken: 'a', ProfileId: '1', spiRefreshToken: 's', spApiCredentials: 'new' }] };
const person = (userId, over = {}) => ({ userId, email: `${userId}@x.test`, user: pro, seller: both, accounts: [], ...over });

describe('existing accounts cleanup', () => {
    it('marks own accounts, leaves data-only ones, sends the rest to the backfill, skips what is not served', () => {
        const plan = planCleanup([
            person('moved', { accounts: [{ app: 'bidbison', dataOnly: false }, { app: 'refunzo', dataOnly: false }] }),
            person('bg', { accounts: [{ app: 'bidbison', dataOnly: true }] }),
            person('new'),
            person('adsGone', { seller: { sellerAccount: [{ spiRefreshToken: 's', adsRefreshToken: 'a', ProfileId: '1', adsAuthRevokedAt: new Date() }] }, accounts: [{ app: 'bidbison', dataOnly: false }] }),
            person('lapsed', { user: { ...pro, subscriptionStatus: 'cancelled' }, accounts: [{ app: 'refunzo', dataOnly: false }] }),
        ]);
        assert.deepEqual(plan.bidbison.mark.map((p) => p.userId), ['moved']);
        assert.deepEqual(plan.bidbison.backfill.map((p) => p.userId), ['new']);
        assert.equal(plan.bidbison.notServed, 2);
        assert.deepEqual(plan.refunzo.mark.map((p) => p.userId), ['moved']);
        assert.deepEqual(plan.refunzo.backfill.map((p) => p.userId).sort(), ['adsGone', 'bg', 'new']);
        assert.equal(plan.refunzo.notServed, 1);
    });

    it('a dry run sends nothing; --apply queues once', async () => {
        const added = [];
        const open = new Set();
        const outbox = {
            hasOpen: async (u, app, type) => open.has(`${u}:${app}:${type}`),
            add: async (m) => { added.push(m); open.add(`${m.userId}:${m.app}:${m.type}`); },
        };
        const load = async () => [person('moved', { accounts: [{ app: 'bidbison', dataOnly: false }] })];
        await runCleanup({ load, outbox, log: () => {} });
        assert.equal(added.length, 0);
        const first = await runCleanup({ apply: true, load, outbox, log: () => {} });
        assert.deepEqual(first.queued, { bidbison: 1, refunzo: 0, alreadyWaiting: 0 });
        assert.deepEqual(added, [{ app: 'bidbison', type: 'account.served', userId: 'moved', data: { served: true } }]);
        const again = await runCleanup({ apply: true, load, outbox, log: () => {} });
        assert.deepEqual(again.queued, { bidbison: 0, refunzo: 0, alreadyWaiting: 1 });
    });
});
