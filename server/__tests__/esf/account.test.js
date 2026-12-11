require('./setup.js');
process.env.APP_BIDBISON_URL = 'https://bb.example.com';
process.env.APP_BIDBISON_SHARED_LOGIN = 'true';
const assert = require('assert/strict');
const { AppLaunchService } = require('../../esf/services/appLaunchService.js');
const { AccountService, passwordSchema, profileSchema } = require('../../esf/services/accountService.js');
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
describe('account validation', () => {
    it('requires a real name and phone', () => {
        assert.ok(profileSchema.safeParse({ firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555 010 2030' }).success);
        assert.ok(!profileSchema.safeParse({ firstName: '<b>', lastName: 'x', phone: '1' }).success);
        assert.ok(!profileSchema.safeParse({ firstName: 'A'.repeat(51), lastName: 'Lovelace', phone: '+1 555 010 2030' }).success);
    });
    it('enforces the new password rules', () => {
        assert.ok(!passwordSchema.safeParse({ newPassword: 'short' }).success);
        assert.ok(passwordSchema.safeParse({ currentPassword: 'x', newPassword: 'long-enough-1' }).success);
    });
});
describe('invoices', () => {
    const invoice = { id: 'i1', userId: 'u1', number: 'ESF-1', app: 'bidbison', description: '<script>x</script>', amountCents: 14900, currency: 'USD', status: 'paid', issuedAt: new Date('2026-11-18T00:00:00Z') };
    const svc = new AccountService({ findById: async () => user('user') }, { invoiceById: async () => invoice });
    it('escapes content and formats the amount', async () => {
        const { html, filename } = await svc.invoiceHtml('u1', 'i1');
        assert.equal(filename, 'invoice-ESF-1.html');
        assert.ok(html.includes('$149.00') && !html.includes('<script>x'));
    });
    it('never serves another person\'s invoice', async () => {
        await assert.rejects(svc.invoiceHtml('someone-else', 'i1'), { statusCode: 404 });
    });
});
describe('Amazon connections on the account page', () => {
    it('are read from SellerQI and never include a token', async () => {
        const rows = [{ country: 'US', region: 'NA', isPrimary: true, sellingPartnerId: 'A1', spApiRefreshToken: 'Atzr|sp', adsRefreshToken: 'Atzr|ads', adsProfileId: '111', adsProfileName: 'Store' },
            { country: 'DE', region: 'EU', isPrimary: false, sellingPartnerId: 'A2', spApiRefreshToken: 'Atzr|eu', adsRefreshToken: 'Atzr|ads-eu', adsProfileId: null, adsProfileName: null }];
        const out = await new AccountService({}, {}, {}, {}, {}).amazonAccounts('u1', { listAccountsWithTokens: async () => rows });
        assert.deepEqual(out.map((a) => [a.country, a.isPrimary, a.spConnected, a.adsConnected]), [['US', true, true, true], ['DE', false, true, false]]);
        assert.ok(!JSON.stringify(out).includes('Atzr'));
    });
});
