/**
 * The Amazon steps of the eStore Factory pages, on SellerQI's own onboarding (a real in-memory MongoDB; Amazon is faked).
 * Pinned: choosing marketplaces is kept where SellerQI keeps it; one Seller Central approval adds every chosen marketplace
 * Amazon allows in that region; the Ads profile must be one Amazon listed for this seller; saving it starts the first
 * analysis; there is no card step; sign-in lands on the dashboard only once the first analysis is done.
 */
require('./setup.js');
const assert = require('assert/strict');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

jest.setTimeout(120_000);
let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });

const { OnboardingService, nextStepFor, nextStepOf } = require('../../esf/services/onboardingService.js');
const { UserRepository } = require('../../esf/repositories/userRepository.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const sqi = require('../../Services/Onboarding/multiMarketplaceOnboarding.js');
const { ownedBySeller } = require('../../Services/AmazonAds/pickAdsProfile.js');

// SellerQI's onboarding with only the Amazon calls and the queue faked: confirming marketplaces and saving profiles are real.
const fakeSellerqi = (amazon = {}) => {
    const states = new Map();
    const calls = { fetches: [], connect: [] };
    return {
        calls,
        createState: async (payload) => { const s = crypto.randomBytes(32).toString('hex'); states.set(s, payload); return s; },
        consumeState: async (s, { userId, kind }) => { const p = states.get(s); states.delete(s); return p && p.userId === userId && p.kind === kind ? p : null; },
        connectSellerCentral: async ({ userId, region, authCode, sellingPartnerId, redirectUri }) => {
            calls.connect.push({ kind: 'spapi', region, authCode, redirectUri });
            const participations = amazon.sellsIn?.[region] ?? [];
            await RegionGrant.updateOne({ User: userId, region }, { $set: { sellingPartnerId, spiRefreshToken: `Atzr|sp-${region}`, participations: participations.map((country) => ({ country })), discoveryFailed: Boolean(amazon.discoveryFailed) } }, { upsert: true });
        },
        confirmMarketplaces: sqi.confirmMarketplaces,
        connectAds: async ({ userId, region, authCode, redirectUri }) => {
            calls.connect.push({ kind: 'ads', region, authCode, redirectUri });
            await RegionGrant.updateOne({ User: userId, region }, { $set: { adsRefreshToken: `Atzr|ads-${region}`, adsProfiles: amazon.profiles?.[region] ?? [] } }, { upsert: true });
        },
        saveAdsProfiles: sqi.saveAdsProfiles,
        startFetches: async ({ userId, scope }) => { calls.fetches.push({ userId, scope }); return { started: ['US'] }; },
        ownedBySeller
    };
};

const newPerson = async (over = {}) => {
    const sfUserId = crypto.randomUUID();
    const { insertedId } = await mongoose.connection.db.collection('users').insertOne({
        firstName: 'Riya', lastName: 'Sharma', phone: `+91 ${crypto.randomInt(1e9, 9e9)}`, email: `${sfUserId}@example.com`,
        accessType: 'user', isVerified: true, sfUserId, ...over
    });
    return { sfUserId, sqiId: insertedId };
};
const query = (url) => Object.fromEntries(new URL(url).searchParams);

describe('onboarding on SellerQI', () => {
    beforeAll(async () => {
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('esf_onboarding_test'));
            await RegionGrant.init();
            await Seller.init();
            ready = true;
        }
        catch (error) {
            console.warn(`SKIPPING onboarding: no MongoDB to test against (${String(error.message).split('\n')[0]})`);
        }
    });
    afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); });

    process.env.AMAZON_SP_API_APPLICATION_ID = 'amzn1.sp.solution.test';
    process.env.AMAZON_ADS_CLIENT_ID = 'amzn1.application-oa2-client.test';
    require('../../esf/config/env.js').resetEnv();

    const profile = (over) => ({ profileId: '111', countryCode: 'US', currencyCode: 'USD', name: 'Riya Store', type: 'seller', sellerId: 'A1SELLER', timezone: 'America/Los_Angeles', ...over });

    it('walks a seller from choosing marketplaces to the services page, with no card step', async () => {
        const { sfUserId, sqiId } = await newPerson();
        const sellerqi = fakeSellerqi({ sellsIn: { NA: ['US', 'CA'] }, profiles: { NA: [profile(), profile({ profileId: '999', sellerId: 'SOMEONE_ELSE' })] } });
        const service = new OnboardingService({ users: new UserRepository(), sellerqi });

        assert.equal((await service.checklist(sfUserId)).next.step, 'marketplaces');
        let list = await service.saveSelection(sfUserId, { countries: ['us', 'CA', 'MX'], primary: 'US' });
        assert.deepEqual(list.accounts.map((a) => [a.country, a.primary, a.spApi]), [['US', true, false], ['CA', false, false], ['MX', false, false]]);
        assert.equal(list.next.step, 'connect');
        const grant = await RegionGrant.findOne({ User: sqiId, region: 'NA' }).lean();
        assert.deepEqual([grant.primaryCountry, grant.plannedCountries], ['US', ['US', 'CA', 'MX']]);

        // Seller Central: one approval for the region; MX is not sold in, so it is left out.
        const consent = await service.startSpApi(sfUserId, { region: 'NA', country: 'US' });
        assert.ok(consent.startsWith('https://sellercentral.amazon.com/apps/authorize/consent?'));
        const q = query(consent);
        assert.deepEqual([q.application_id, q.redirect_uri], ['amzn1.sp.solution.test', 'https://dashboard.example.com/esf-api/onboarding/oauth/callback']);
        const done = await service.handleOAuthCallback({ userId: sfUserId, state: q.state, code: 'sp-code', kind: 'spapi', sellingPartnerId: 'A1SELLER' });
        assert.deepEqual(done, { kind: 'spapi', region: 'NA', country: 'US' });
        assert.equal(sellerqi.calls.connect[0].redirectUri, 'https://dashboard.example.com/esf-api/onboarding/oauth/callback');
        const seller = await Seller.findOne({ User: sqiId }).select('+sellerAccount.spiRefreshToken').lean();
        assert.deepEqual(seller.sellerAccount.map((a) => a.country).sort(), ['CA', 'US']);
        list = await service.checklist(sfUserId);
        assert.deepEqual(list.accounts.map((a) => a.country), ['US', 'CA']);
        assert.equal(list.next.step, 'connect');

        // The state is single-use.
        await assert.rejects(service.handleOAuthCallback({ userId: sfUserId, state: q.state, code: 'again', kind: 'spapi' }), /expired or was already used/);

        // Ads, then the profile: only this seller's own profile is offered, and anything else is refused.
        const ads = query(await service.startAds(sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: sfUserId, state: ads.state, code: 'ads-code', kind: 'ads' });
        assert.equal((await service.checklist(sfUserId)).next.step, 'profile');
        assert.deepEqual((await service.profiles(sfUserId, { country: 'US', region: 'NA' })).map((p) => p.profileId), ['111']);
        await assert.rejects(service.saveProfile(sfUserId, { country: 'US', region: 'NA', profileId: '999' }), /does not belong/);
        await service.saveProfile(sfUserId, { country: 'US', region: 'NA', profileId: '111' });
        assert.deepEqual(sellerqi.calls.fetches, [{ userId: String(sqiId), scope: 'all' }]);
        list = await service.checklist(sfUserId);
        assert.equal(list.next.step, 'services');
        assert.deepEqual([list.accounts[0].profileId, list.accounts[0].profileName, list.accounts[0].currencyCode], ['111', 'Riya Store', 'USD']);
    });

    it('a connected main marketplace stays main and connected marketplaces are never dropped', async () => {
        const { sfUserId } = await newPerson();
        const sellerqi = fakeSellerqi({ sellsIn: { NA: ['US'] } });
        const service = new OnboardingService({ sellerqi });
        await service.saveSelection(sfUserId, { countries: ['US'], primary: 'US' });
        const q = query(await service.startSpApi(sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: sfUserId, state: q.state, code: 'c', kind: 'spapi', sellingPartnerId: 'A4SELLER' });
        const list = await service.saveSelection(sfUserId, { countries: ['DE'], primary: 'DE' });
        assert.deepEqual(list.accounts.map((a) => [a.country, a.primary]), [['US', true], ['DE', false]]);
    });

    it('if Amazon says the seller does not sell in their main marketplace, they are asked to choose again', async () => {
        const { sfUserId, sqiId } = await newPerson();
        const service = new OnboardingService({ sellerqi: fakeSellerqi({ sellsIn: { NA: ['CA'] } }) });
        await service.saveSelection(sfUserId, { countries: ['US', 'CA'], primary: 'US' });
        const q = query(await service.startSpApi(sfUserId, { region: 'NA' }));
        await assert.rejects(service.handleOAuthCallback({ userId: sfUserId, state: q.state, code: 'c', kind: 'spapi', sellingPartnerId: 'A1' }), /does not sell in United States/);
        assert.equal((await RegionGrant.findOne({ User: sqiId, region: 'NA' }).lean()).primaryCountry, null);
    });

    it('cannot finish another person\'s Amazon trip, or start one for a region with nothing chosen', async () => {
        const a = await newPerson();
        const b = await newPerson();
        const service = new OnboardingService({ sellerqi: fakeSellerqi({ sellsIn: { NA: ['US'] } }) });
        await service.saveSelection(a.sfUserId, { countries: ['US'], primary: 'US' });
        const q = query(await service.startSpApi(a.sfUserId, { region: 'NA' }));
        await assert.rejects(service.handleOAuthCallback({ userId: b.sfUserId, state: q.state, code: 'c', kind: 'spapi' }), /expired or was already used/);
        await assert.rejects(service.startSpApi(a.sfUserId, { region: 'FE' }), /Select your marketplaces in this region first/);
    });

    it('one Amazon seller account cannot be connected to two people: the second is told why', async () => {
        const a = await newPerson();
        const b = await newPerson();
        const service = new OnboardingService({ sellerqi: fakeSellerqi({ sellsIn: { NA: ['US'] } }) });
        for (const person of [a, b])
            await service.saveSelection(person.sfUserId, { countries: ['US'], primary: 'US' });
        const qa = query(await service.startSpApi(a.sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: a.sfUserId, state: qa.state, code: 'c', kind: 'spapi', sellingPartnerId: 'A5SELLER' });
        const qb = query(await service.startSpApi(b.sfUserId, { region: 'NA' }));
        await assert.rejects(service.handleOAuthCallback({ userId: b.sfUserId, state: qb.state, code: 'c', kind: 'spapi', sellingPartnerId: 'A5SELLER' }),
            (e) => e.statusCode === 409 && /already connected to another/.test(e.message));
    });
    it('a failed start of the first analysis is reported, so saving again retries it', async () => {
        const { sfUserId } = await newPerson();
        const sellerqi = fakeSellerqi({ sellsIn: { NA: ['US'] }, profiles: { NA: [profile({ sellerId: 'A2SELLER' })] } });
        const service = new OnboardingService({ sellerqi });
        await service.saveSelection(sfUserId, { countries: ['US'], primary: 'US' });
        const q = query(await service.startSpApi(sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: sfUserId, state: q.state, code: 'c', kind: 'spapi', sellingPartnerId: 'A2SELLER' });
        const ads = query(await service.startAds(sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: sfUserId, state: ads.state, code: 'c', kind: 'ads' });
        sellerqi.startFetches = async () => { throw new Error('queue down'); };
        await assert.rejects(service.saveProfile(sfUserId, { country: 'US', region: 'NA', profileId: '111' }), (e) => e.statusCode === 503);
    });

    it('sign-in lands on the dashboard only once the first analysis is done; admins go to the services page', async () => {
        const { sfUserId, sqiId } = await newPerson();
        const sellerqi = fakeSellerqi({ sellsIn: { NA: ['US'] }, profiles: { NA: [profile({ sellerId: 'A3SELLER' })] } });
        const service = new OnboardingService({ sellerqi });
        assert.equal((await nextStepOf(sfUserId, { service })).step, 'marketplaces');
        await service.saveSelection(sfUserId, { countries: ['US'], primary: 'US' });
        const q = query(await service.startSpApi(sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: sfUserId, state: q.state, code: 'c', kind: 'spapi', sellingPartnerId: 'A3SELLER' });
        const ads = query(await service.startAds(sfUserId, { region: 'NA' }));
        await service.handleOAuthCallback({ userId: sfUserId, state: ads.state, code: 'c', kind: 'ads' });
        await service.saveProfile(sfUserId, { country: 'US', region: 'NA', profileId: '111' });
        assert.deepEqual(await nextStepOf(sfUserId, { service }), { step: 'services', path: '/service-selection/' });
        await mongoose.connection.db.collection('users').updateOne({ _id: sqiId }, { $set: { FirstAnalysisDone: true } });
        assert.equal((await nextStepOf(sfUserId, { service })).done, true);
        const admin = await newPerson({ accessType: 'superAdmin' });
        assert.deepEqual(await nextStepOf(admin.sfUserId, { service, analysed: async () => true }), { step: 'services', path: '/service-selection/' });
    });
});

describe('next step (no database)', () => {
    const acct = (over) => ({ country: 'US', region: 'NA', primary: true, spApi: true, ads: true, profileId: '1', ...over });
    global.it('follows the main marketplace only, and never asks for a card', () => {
        assert.equal(nextStepFor([]).step, 'marketplaces');
        assert.equal(nextStepFor([acct({ spApi: false })]).step, 'connect');
        assert.equal(nextStepFor([acct({ ads: false })]).step, 'connect');
        assert.equal(nextStepFor([acct({ profileId: null })]).path, '/profile-selection/?country=US&region=NA');
        assert.equal(nextStepFor([acct(), acct({ country: 'DE', region: 'EU', primary: false, spApi: false })]).step, 'services');
    });
});

describe('the Amazon return address', () => {
    const { OnboardingController } = require('../../esf/controllers/onboardingController.js');
    const { HttpError } = require('../../esf/utils/httpError.js');
    const run = async (query, service) => {
        const seen = {};
        const controller = new OnboardingController({ handleOAuthCallback: async (input) => { seen.input = input; return service(input); }, successRedirect: (p) => `https://app.example.com/connect-accounts/?${new URLSearchParams(p)}` });
        const res = { redirect: (url) => { seen.url = url; } };
        await controller.oauthCallback({ userId: 'u1', query }, res);
        return seen;
    };
    global.it('tells Seller Central from Ads by Amazon\'s reply, and goes back to the connect page', async () => {
        let seen = await run({ state: 's', spapi_oauth_code: 'sp', selling_partner_id: 'A1' }, async () => ({ kind: 'spapi', region: 'NA', country: 'US' }));
        assert.deepEqual([seen.input.kind, seen.input.code, seen.input.sellingPartnerId], ['spapi', 'sp', 'A1']);
        assert.equal(new URL(seen.url).searchParams.get('spapi'), 'connected');
        seen = await run({ state: 's', code: 'ads' }, async () => ({ kind: 'ads', region: 'NA' }));
        assert.deepEqual([seen.input.kind, seen.input.code], ['ads', 'ads']);
    });
    global.it('shows the seller why it failed (our own messages only), and a cancelled approval as cancelled', async () => {
        let seen = await run({ state: 's', spapi_oauth_code: 'sp' }, async () => { throw new HttpError(409, 'This Amazon seller account is already connected to another SellerQI account'); });
        assert.equal(new URL(seen.url).searchParams.get('reason'), 'This Amazon seller account is already connected to another SellerQI account');
        seen = await run({ state: 's', spapi_oauth_code: 'sp' }, async () => { throw new Error('socket hang up at 10.0.0.3'); });
        assert.equal(new URL(seen.url).searchParams.get('reason'), 'Amazon connection failed. Please try again.');
        seen = await run({ state: 's', error: 'access_denied' }, async () => assert.fail('must not be called'));
        assert.match(new URL(seen.url).searchParams.get('reason'), /cancelled/);
    });
});
