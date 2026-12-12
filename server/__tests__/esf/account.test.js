require('./setup.js');
process.env.APP_BIDBISON_URL = 'https://bb.example.com';
process.env.APP_BIDBISON_SHARED_LOGIN = 'true';
const assert = require('assert/strict');
const { AppLaunchService } = require('../../esf/services/appLaunchService.js');
const user = (role) => ({ id: 'u1', email: 'a@b.co', firstName: 'Ada', lastName: 'Lovelace', role });
const launcher = (role, accountStatus = 'ready') => new AppLaunchService({ findById: async () => user(role) }, undefined, { ensure: async () => accountStatus });
describe('app launch (common login)', () => {
    it('sends the person to the app itself, with no token in the URL', async () => {
        assert.deepEqual(await launcher('user').launch('u1', 'bidbison', false), { url: 'https://bb.example.com' });
    });
    it('lets only admins request the admin panel', async () => {
        await assert.rejects(launcher('user').launch('u1', 'bidbison', true), { statusCode: 403 });
        assert.deepEqual(await launcher('admin').launch('u1', 'bidbison', true), { url: 'https://bb.example.com/admin' });
    });
    it('does not send anyone into an app until their account there is ready', async () => {
        for (const status of ['none', 'pending', 'processing', 'failed']) {
            assert.deepEqual(await launcher('user', status).launch('u1', 'bidbison', false), { status: 'provisioning' });
        }
        assert.ok('url' in (await launcher('user', 'ready').launch('u1', 'bidbison', false)));
        // an admin opening the app's admin panel is not gated
        assert.ok('url' in (await launcher('admin', 'none').launch('u1', 'bidbison', true)));
    });
    it('answers 501 for an app not on the common login yet, 404 for an unknown app', async () => {
        await assert.rejects(launcher('admin').launch('u1', 'refunzo', false), { statusCode: 501, code: 'APP_LOGIN_NOT_CONFIGURED' });
        await assert.rejects(launcher('admin').launch('u1', 'nope', false), { statusCode: 404 });
    });
});
