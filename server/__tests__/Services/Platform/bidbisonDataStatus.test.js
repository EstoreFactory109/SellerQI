/** Asking BidBison whether a person's first Amazon fetch is in: never throws, null when it cannot answer. */
const assert = require('node:assert/strict');
const { bidbisonDataStatusChecker } = require('../../../Services/Platform/BidBisonDataStatus.js');

const deps = (fetchImpl, url = 'https://bidbison.test/internal/v1') => ({ internalUrl: () => url, mintToken: () => 'tok', fetch: fetchImpl });

describe('Refunzo data status', () => {
    it('asks Refunzo with a token for Refunzo', async () => {
        const { appDataStatusChecker } = require('../../../Services/Platform/AppDataStatus.js');
        const seen = [];
        const check = appDataStatusChecker('refunzo')({ internalUrl: () => 'https://refunzo.test/internal/v1', mintToken: (app, scopes) => `${app}:${scopes.join(' ')}`,
            fetch: async (url, init) => { seen.push({ url, auth: init.headers.authorization }); return reply(200, { data: { state: 'ready', done: 4, total: 4 } })(); } });
        assert.deepEqual(await check('sf-2'), { state: 'ready', done: 4, total: 4 });
        assert.deepEqual(seen, [{ url: 'https://refunzo.test/internal/v1/accounts/data-status', auth: 'Bearer refunzo:accounts:read' }]);
    });

    it('passes on whether Refunzo can still reach the person\'s Amazon data, and drops an unknown answer', async () => {
        const { appDataStatusChecker } = require('../../../Services/Platform/AppDataStatus.js');
        const with_ = (amazon) => appDataStatusChecker('refunzo')({ internalUrl: () => 'https://refunzo.test/internal/v1', mintToken: () => 't',
            fetch: reply(200, { data: { state: 'ready', done: 4, total: 4, amazon } }) });
        assert.deepEqual(await with_('reconnect')('sf-2'), { state: 'ready', done: 4, total: 4, amazon: 'reconnect' });
        assert.deepEqual(await with_('none')('sf-2'), { state: 'ready', done: 4, total: 4, amazon: 'none' });
        assert.deepEqual(await with_('weird')('sf-2'), { state: 'ready', done: 4, total: 4 });
    });
});
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('BidBison data status', () => {
    it('returns the state BidBison answers, asking with the person\'s eStore Factory id', async () => {
        const seen = [];
        const check = bidbisonDataStatusChecker(deps(async (url, init) => { seen.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization }); return reply(200, { data: { state: 'loading', done: 3, total: 9 } })(); }));
        assert.deepEqual(await check('sf-1'), { state: 'loading', done: 3, total: 9 });
        assert.equal(seen[0].url, 'https://bidbison.test/internal/v1/accounts/data-status');
        assert.deepEqual(seen[0].body, { sfUserId: 'sf-1' });
        assert.equal(seen[0].auth, 'Bearer tok');
    });

    it('is null when BidBison refuses, is unreachable, answers nonsense or is not configured', async () => {
        assert.equal(await bidbisonDataStatusChecker(deps(reply(404, {})))('sf-1'), null);
        assert.equal(await bidbisonDataStatusChecker(deps(async () => { throw new Error('down'); }))('sf-1'), null);
        assert.equal(await bidbisonDataStatusChecker(deps(reply(200, { data: { state: 'what' } })))('sf-1'), null);
        assert.equal(await bidbisonDataStatusChecker(deps(reply(200, {}), ''))('sf-1'), null);
    });
});
