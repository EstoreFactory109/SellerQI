const assert = require('assert/strict');
const express = require('express');
// The config is read once when first imported, so set the apps up before importing anything from src.
require('./setup.js');
Object.assign(process.env, {
    APP_REFUNZO_URL: 'https://rz.example.com',
    APP_REFUNZO_SHARED_LOGIN: 'true',
    APP_REFUNZO_INTERNAL_URL: 'https://rz.example.com/internal/v1',
    APP_BIDBISON_URL: 'https://bb.example.com',
    APP_BIDBISON_SHARED_LOGIN: 'true'
});
const { SigningKeys } = require('../../Services/Platform/signingKeys.js');
const { ServiceTokenService } = require('../../esf/services/serviceTokenService.js');
const { fakeClientStore, makeKeyPem } = require('./serviceHelpers.js');
const { requireCaller } = require('../../esf/routes/internalRoutes.js');
const { AppLaunchService } = require('../../esf/services/appLaunchService.js');
describe('internal API: who may call', () => {
    const keys = new SigningKeys({ privateKey: makeKeyPem(), kid: 'k', previousPublicKeys: [], issuer: 'estorefactory' });
    const store = fakeClientStore();
    store.addClient('sellerqi', 'sqi-1', 'sqi-secret', 'billing:read billing:purchase');
    store.addClient('bidbison', 'bb-1', 'bb-secret', 'billing:read billing:purchase');
    const tokens = new ServiceTokenService(store, keys);
    const call = async (auth, scope = 'billing:purchase') => {
        const app = express();
        app.post('/x', requireCaller('sellerqi', scope, () => tokens), (req, res) => res.json({ app: req.serviceCaller.app }));
        const server = app.listen(0);
        try {
            const res = await fetch(`http://127.0.0.1:${server.address().port}/x`, { method: 'POST', headers: auth ? { authorization: auth } : {} });
            return { status: res.status, body: (await res.json()), www: res.headers.get('www-authenticate') };
        }
        finally {
            server.close();
        }
    };
    it('lets SellerQI in with its own token and the right scope', async () => {
        const { access_token } = await tokens.clientCredentials('sqi-1', 'sqi-secret');
        assert.deepEqual(await call(`Bearer ${access_token}`).then((r) => [r.status, r.body.app]), [200, 'sellerqi']);
    });
    it('refuses no token, a bad token, another app\'s token and a missing scope', async () => {
        const none = await call(null);
        assert.equal(none.status, 401);
        assert.match(none.www, /invalid_token/);
        assert.equal((await call('Bearer nonsense')).status, 401);
        const bb = await tokens.clientCredentials('bb-1', 'bb-secret');
        assert.equal((await call(`Bearer ${bb.access_token}`)).status, 403);
        const readOnly = await tokens.clientCredentials('sqi-1', 'sqi-secret', 'billing:read');
        assert.equal((await call(`Bearer ${readOnly.access_token}`)).status, 403);
    });
});
describe('opening an app', () => {
    const launcher = (status, open = false) => {
        const added = [];
        const service = new AppLaunchService({ findById: async () => ({ id: 'u1', email: 'a@b.co', role: 'user' }) }, { record: async () => undefined }, { ensure: async () => status }, { add: async (row) => { added.push(row); return 'id'; }, hasOpen: async () => open });
        return { service, added };
    };
    it('SellerQI is the dashboard on this backend: it opens straight away and nothing is pushed', async () => {
        const { service, added } = launcher('none');
        assert.deepEqual(await service.launch('u1', 'sellerqi', false), { url: 'https://dashboard.example.com' });
        assert.equal(added.length, 0);
    });
    it('Refunzo: asks for the account the first time and waits for it', async () => {
        const { service, added } = launcher('pending');
        assert.deepEqual(await service.launch('u1', 'refunzo', false), { status: 'provisioning' });
        assert.deepEqual(added, [{ app: 'refunzo', type: 'account.provision', userId: 'u1' }]);
    });
    it('Refunzo: does not ask again while a request is unsent (even one the app refused), nor once the account is ready', async () => {
        const waiting = launcher('pending', true);
        await waiting.service.launch('u1', 'refunzo', false);
        assert.equal(waiting.added.length, 0);
        const ready = launcher('ready');
        assert.ok('url' in (await ready.service.launch('u1', 'refunzo', false)));
        assert.equal(ready.added.length, 0);
    });
    it('Refunzo needs a saved card to start (nothing is pushed without one); once set up it opens without asking again', async () => {
        const card = (hasCard) => ({ required: () => true, hasCard: async () => hasCard });
        const make = (status, hasCard) => {
            const added = [];
            const service = new AppLaunchService({ findById: async () => ({ id: 'u1', email: 'a@b.co', role: 'user' }) }, { record: async () => undefined },
                { ensure: async () => status, status: async () => status }, { add: async (row) => { added.push(row); return 'id'; }, hasOpen: async () => false },
                undefined, undefined, card(hasCard));
            return { service, added };
        };
        const noCard = make('none', false);
        await assert.rejects(noCard.service.launch('u1', 'refunzo', false), (e) => e.statusCode === 402 && e.code === 'CARD_REQUIRED');
        assert.equal(noCard.added.length, 0);
        const withCard = make('none', true);
        assert.deepEqual(await withCard.service.launch('u1', 'refunzo', false), { status: 'provisioning' });
        assert.equal(withCard.added.length, 1);
        assert.ok('url' in (await make('ready', false).service.launch('u1', 'refunzo', false)));
        // BidBison asks for the card when a plan is chosen, not when the app is opened.
        await assert.doesNotReject(make('pending', false).service.launch('u1', 'bidbison', false));
    });
    it('BidBison is not pushed on launch (it is provisioned by its plan)', async () => {
        const { service, added } = launcher('pending');
        await service.launch('u1', 'bidbison', false);
        assert.equal(added.length, 0);
    });
});
