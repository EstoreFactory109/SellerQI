/**
 * Central fetch, one-time cleanup of existing accounts: who eStore Factory serves in BidBison and Refunzo.
 */
const assert = require('assert/strict');
const Served = require('../../../Services/Platform/ServedAccounts.js');
const { buildMessages } = require('../../../Services/Platform/messages.js');

const pro = { isVerified: true, packageType: 'PRO', subscriptionStatus: 'active' };
const ads = { adsRefreshToken: 'Atzr|a', ProfileId: '1' };
const sp = { spiRefreshToken: 'Atzr|s', spApiCredentials: 'new' };

describe('ServedAccounts', () => {
    it('serves a live Pro plan, a Pro trial and an agency client; never Lite, lapsed or unverified', () => {
        assert.equal(Served.servedPlan(pro), true);
        assert.equal(Served.servedPlan({ ...pro, subscriptionStatus: 'trialing' }), true);
        assert.equal(Served.servedPlan({ ...pro, subscriptionStatus: 'inactive', isInTrialPeriod: true }), true);
        assert.equal(Served.servedPlan({ isVerified: true, packageType: 'LITE', isAgencyClient: true }), true);
        assert.equal(Served.servedPlan({ ...pro, packageType: 'LITE' }), false);
        assert.equal(Served.servedPlan({ ...pro, subscriptionStatus: 'cancelled' }), false);
        assert.equal(Served.servedPlan({ ...pro, subscriptionStatus: 'past_due' }), false);
        assert.equal(Served.servedPlan({ ...pro, isVerified: false }), false);
        assert.equal(Served.servedPlan(null), false);
    });

    it('needs a working connection for each app', () => {
        const seller = (...accounts) => ({ sellerAccount: accounts });
        assert.deepEqual(Served.servedFor(pro, seller({ ...ads, ...sp })), { bidbison: true, refunzo: true });
        assert.deepEqual(Served.servedFor(pro, seller({ ...ads, adsAuthRevokedAt: new Date() }, sp)), { bidbison: false, refunzo: true });
        assert.deepEqual(Served.servedFor(pro, seller({ adsRefreshToken: 'Atzr|a' })), { bidbison: false, refunzo: false }); // no profile
        assert.deepEqual(Served.servedFor(pro, seller({ ...sp, spiAuthRevokedAt: new Date() })), { bidbison: false, refunzo: false });
        assert.deepEqual(Served.servedFor(pro, seller({ ...sp, spApiCredentials: 'bidbison' })), { bidbison: false, refunzo: false }); // Refunzo cannot renew it
        assert.deepEqual(Served.servedFor(pro, seller({ ...sp, spApiCredentials: undefined })), { bidbison: false, refunzo: true }); // missing = old
        assert.deepEqual(Served.servedFor({ ...pro, packageType: 'LITE' }, seller({ ...ads, ...sp })), { bidbison: false, refunzo: false });
        assert.deepEqual(Served.servedFor(pro, null), { bidbison: false, refunzo: false });
    });

    it('marks only the served apps, and never throws', async () => {
        const added = [];
        const outbox = { add: async (m) => { added.push(m); } };
        const told = await Served.markServed('u1', { user: async () => pro, seller: async () => ({ sellerAccount: [ads] }), outbox });
        assert.deepEqual(told, ['bidbison']);
        assert.deepEqual(added, [{ app: 'bidbison', type: 'account.served', userId: 'u1', data: { served: true } }]);
        assert.deepEqual(await Served.markServed('u2', { user: async () => { throw new Error('db down'); }, outbox }), []);
        assert.deepEqual(await Served.markServed('u3', { user: async () => null, outbox }), []);
    });

    it('the served message names the person and says served or not', async () => {
        const msgs = buildMessages({ person: async (id) => (id === 'gone' ? null : { sfUserId: 'sf-1' }) });
        for (const app of ['bidbison', 'refunzo']) {
            assert.deepEqual(await msgs[`${app}:account.served`].build({ userId: 'u', data: { served: true } }),
                { path: '/accounts/served', scope: 'accounts:write', body: { sfUserId: 'sf-1', served: true } });
            assert.equal((await msgs[`${app}:account.served`].build({ userId: 'u', data: { served: false } })).body.served, false);
            assert.equal(await msgs[`${app}:account.served`].build({ userId: 'gone', data: { served: true } }), null);
        }
    });
});
