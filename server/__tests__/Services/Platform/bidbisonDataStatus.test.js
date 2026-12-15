/** Asking BidBison whether a person's first Amazon fetch is in: never throws, null when it cannot answer. */
const assert = require('node:assert/strict');
const { bidbisonDataStatusChecker } = require('../../../Services/Platform/BidBisonDataStatus.js');

const deps = (fetchImpl, url = 'https://bidbison.test/internal/v1') => ({ internalUrl: () => url, mintToken: () => 'tok', fetch: fetchImpl });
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
