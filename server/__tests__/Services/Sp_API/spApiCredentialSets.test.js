// Two SP-API credential sets: old (every connection so far) and new (new connections and reconnects). A refresh token
// only works with the set that made it, so each token carries spApiCredentials and every refresh uses that set.
// The database parts run against a real MongoDB (in memory); they are skipped when there is no mongod to start.
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../../../utils/authCache.js', () => ({ setToken: jest.fn(), invalidateToken: jest.fn(async () => {}), getToken: jest.fn() }));

const assert = require('assert/strict');
const mongoose = require('mongoose');
const axios = require('axios');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../../models/user-auth/RegionGrantModel.js');
const spApi = require('../../../Services/Sp_API/config.js');
const { credentialSetForToken, clearCredentialSetCache } = require('../../../Services/Sp_API/credentialSets.js');
const { generateAccessToken, generateRefreshToken } = require('../../../Services/Sp_API/GenerateTokens.js');
const { consentUrl } = require('../../../Services/Onboarding/amazonConsent.js');
const { amazonOf, listAccountsWithTokens } = require('../../../Services/Platform/AmazonConnection.js');
const { markExistingAsOld } = require('../../../scripts/migrations/markSpApiCredentialsOld.js');

const OLD = { SPAPI_CLIENT_ID: 'old-id', SPAPI_CLIENT_SECRET: 'old-secret', AMAZON_SP_API_APPLICATION_ID: 'amzn1.sp.solution.old' };
const NEW = { SPAPI_NEW_CLIENT_ID: 'new-id', SPAPI_NEW_CLIENT_SECRET: 'new-secret' };
const KEYS = [...Object.keys(OLD), ...Object.keys(NEW), 'SPAPI_NEW_APPLICATION_ID', 'SPAPI_NEW_BETA', 'AMAZON_SP_API_BETA'];
const setEnv = (values) => { for (const k of KEYS) delete process.env[k]; Object.assign(process.env, values); };
const sentClientId = (call = 0) => new URLSearchParams(String(axios.post.mock.calls[call][1])).get('client_id');

let replset;
let ready = false;
const dbIt = (name, fn) => it(name, async () => { if (ready) await fn(); });

beforeAll(async () => {
    try {
        replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
        await mongoose.connect(replset.getUri('sp_api_credential_sets_test'));
        ready = true;
    } catch (error) {
        console.warn(`SKIPPING SP-API credential set database tests: no MongoDB (${String(error.message).split('\n')[0]})`);
    }
}, 120000);
afterAll(async () => { await mongoose.disconnect(); await replset?.stop(); setEnv({}); });
beforeEach(async () => {
    jest.clearAllMocks();
    clearCredentialSetCache();
    axios.post.mockResolvedValue({ data: { access_token: 'at', refresh_token: 'rt-fresh' } });
    if (ready) await Promise.all([Seller.deleteMany({}), RegionGrant.deleteMany({})]);
});

describe('which set', () => {
    it('new connections use the old set until the new id and secret are both set', () => {
        setEnv(OLD);
        assert.equal(spApi.setForNewConnections(), 'old');
        setEnv({ ...OLD, SPAPI_NEW_CLIENT_ID: 'new-id' });
        assert.equal(spApi.setForNewConnections(), 'old');
        setEnv({ ...OLD, ...NEW });
        assert.equal(spApi.setForNewConnections(), 'new');
    });

    it('the new set keeps the old application id unless it has its own', () => {
        setEnv({ ...OLD, ...NEW });
        assert.equal(spApi.credentialSet('new').applicationId, 'amzn1.sp.solution.old');
        assert.equal(spApi.credentialSet('new').clientId, 'new-id');
        process.env.SPAPI_NEW_APPLICATION_ID = 'amzn1.sp.solution.new';
        assert.equal(spApi.credentialSet('new').applicationId, 'amzn1.sp.solution.new');
        assert.equal(spApi.credentialSet('old').clientId, 'old-id');
        // The module's default shape is still the old set, for the scripts that import it.
        assert.equal(spApi.clientId, 'old-id');
    });

    it('a consent link uses the application id of the set for new connections', () => {
        setEnv({ ...OLD, ...NEW, SPAPI_NEW_APPLICATION_ID: 'amzn1.sp.solution.new' });
        assert.match(consentUrl({ kind: 'spapi', region: 'NA', country: 'US', state: 's' }), /application_id=amzn1\.sp\.solution\.new/);
        setEnv(OLD);
        assert.match(consentUrl({ kind: 'spapi', region: 'NA', country: 'US', state: 's' }), /application_id=amzn1\.sp\.solution\.old/);
    });

    it('a code is swapped with the set for new connections, and the result says which', async () => {
        setEnv({ ...OLD, ...NEW });
        const tokens = await generateRefreshToken('code', 'NA', 'https://dashboard.example.com/auth/callback');
        assert.equal(sentClientId(), 'new-id');
        assert.equal(tokens.credentialSet, 'new');
        setEnv(OLD);
        assert.equal((await generateRefreshToken('code', 'NA')).credentialSet, 'old');
        assert.equal(sentClientId(1), 'old-id');
    });

    it('BidBison is told which set made each token', () => {
        const out = amazonOf([
            { country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', spApiRefreshToken: 'a', spApiCredentials: 'new' },
            { country: 'UK', region: 'EU', marketplaceId: 'A1F83G8C2ARO7P', spApiRefreshToken: 'b', spApiCredentials: 'old' },
        ]);
        assert.deepEqual(out.spApi.map((e) => e.credentials), ['new', 'old']);
    });

    it("a moved customer's BidBison token goes back to BidBison marked bidbison, and is not sent to Refunzo", () => {
        const accounts = [
            { country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', spApiRefreshToken: 'a', spApiCredentials: 'bidbison' },
            { country: 'UK', region: 'EU', marketplaceId: 'A1F83G8C2ARO7P', spApiRefreshToken: 'b', spApiCredentials: 'new' },
        ];
        assert.deepEqual(amazonOf(accounts).spApi.map((e) => e.credentials), ['bidbison', 'new']);
        assert.deepEqual(amazonOf(accounts, { app: 'refunzo' }).spApi.map((e) => e.country), ['UK']);
    });

    it("BidBison's own client is a third set, used only for tokens marked bidbison", () => {
        process.env.BIDBISON_SPAPI_CLIENT_ID = 'bb-id';
        process.env.BIDBISON_SPAPI_CLIENT_SECRET = 'bb-secret';
        process.env.BIDBISON_SPAPI_APPLICATION_ID = 'bb-app';
        assert.deepEqual(spApi.SETS, ['old', 'new', 'bidbison']);
        assert.equal(spApi.setOf('bidbison'), 'bidbison');
        assert.equal(spApi.setOf('something else'), 'old');
        assert.deepEqual(spApi.credentialSet('bidbison'), { set: 'bidbison', clientId: 'bb-id', clientSecret: 'bb-secret', applicationId: 'bb-app', beta: false });
        assert.equal(spApi.bidbisonConfigured(), true);
        assert.notEqual(spApi.setForNewConnections(), 'bidbison');
        delete process.env.BIDBISON_SPAPI_CLIENT_SECRET;
        assert.equal(spApi.bidbisonConfigured(), false);
    });
});

describe('refreshing a token uses the set that made it', () => {
    dbIt('old, unmarked and new tokens each go to Amazon with their own client id', async () => {
        setEnv({ ...OLD, ...NEW });
        const user = new mongoose.Types.ObjectId();
        await Seller.create({ User: user, selling_partner_id: String(new mongoose.Types.ObjectId()), sellerAccount: [
            { country: 'US', region: 'NA', spiRefreshToken: 'tok-old', spApiCredentials: 'old' },
            { country: 'UK', region: 'EU', spiRefreshToken: 'tok-unmarked' },
            { country: 'JP', region: 'FE', spiRefreshToken: 'tok-new', spApiCredentials: 'new' },
        ] });
        await RegionGrant.create({ User: user, region: 'NA', spiRefreshToken: 'tok-grant-only', spApiCredentials: 'new' });

        await generateAccessToken(String(user), 'tok-old');
        await generateAccessToken(String(user), 'tok-unmarked');
        await generateAccessToken(String(user), 'tok-new');
        await generateAccessToken(String(user), 'tok-grant-only');
        await generateAccessToken(String(user), 'tok-unknown');
        assert.deepEqual([0, 1, 2, 3, 4].map(sentClientId), ['old-id', 'old-id', 'new-id', 'new-id', 'old-id']);
    });

    dbIt('the shared finance token call switches to the new set for a new token, even when given the old one', async () => {
        setEnv({ ...OLD, ...NEW });
        await Seller.create({ User: new mongoose.Types.ObjectId(), selling_partner_id: String(new mongoose.Types.ObjectId()), sellerAccount: [{ country: 'US', region: 'NA', spiRefreshToken: 'tok-new', spApiCredentials: 'new' }] });
        assert.equal(await credentialSetForToken(null, 'tok-new'), 'new');
        const own = await require('../../../Services/Sp_API/credentialSets.js').credentialsForToken(null, 'tok-new');
        assert.equal(own.clientId, 'new-id');
    });
});

describe('marking existing connections as old', () => {
    dbIt('marks only tokens without a marker, and only when told to apply', async () => {
        await Seller.create({ User: new mongoose.Types.ObjectId(), selling_partner_id: String(new mongoose.Types.ObjectId()), sellerAccount: [
            { country: 'US', region: 'NA', spiRefreshToken: 'a' },
            { country: 'CA', region: 'NA', spiRefreshToken: 'b', spApiCredentials: 'new' },
            { country: 'MX', region: 'NA' },
        ] });
        await RegionGrant.create({ User: new mongoose.Types.ObjectId(), region: 'EU', spiRefreshToken: 'c' });

        assert.deepEqual(await markExistingAsOld(), { marketplaces: 1, regionGrants: 1, applied: false });
        assert.equal((await Seller.findOne().lean()).sellerAccount[0].spApiCredentials, undefined);

        await markExistingAsOld({ apply: true });
        const accounts = (await Seller.findOne().lean()).sellerAccount;
        assert.deepEqual(accounts.map((a) => a.spApiCredentials), ['old', 'new', undefined]);
        assert.equal((await RegionGrant.findOne().lean()).spApiCredentials, 'old');
        assert.deepEqual(await markExistingAsOld(), { marketplaces: 0, regionGrants: 0, applied: false });
    });
});

describe('Seller ID sent to BidBison and Refunzo', () => {
    dbIt("an older connection with no grant sends the account entry's real Seller ID; a uuid placeholder is never sent", async () => {
        const user = new mongoose.Types.ObjectId();
        await Seller.create({ User: user, selling_partner_id: String(new mongoose.Types.ObjectId()), sellerAccount: [
            { country: 'US', region: 'NA', selling_partner_id: 'A1B2C3D4E5F6G7', spiRefreshToken: 'tok-us' },
            { country: 'UK', region: 'EU', spiRefreshToken: 'tok-uk' },
        ] });
        const accounts = await listAccountsWithTokens(user);
        assert.equal(accounts.find((a) => a.country === 'US').sellingPartnerId, 'A1B2C3D4E5F6G7');
        assert.equal(accounts.find((a) => a.country === 'UK').sellingPartnerId, null);
        assert.deepEqual(amazonOf(accounts, { app: 'refunzo' }).spApi.map((e) => [e.country, e.sellingPartnerId]),
            [['US', 'A1B2C3D4E5F6G7'], ['UK', null]]);
    });

    dbIt("the grant's Seller ID still wins over the account entry's", async () => {
        const user = new mongoose.Types.ObjectId();
        await Seller.create({ User: user, selling_partner_id: String(new mongoose.Types.ObjectId()), sellerAccount: [
            { country: 'US', region: 'NA', selling_partner_id: 'AENTRY0000001', spiRefreshToken: 'tok-us' },
        ] });
        await RegionGrant.create({ User: user, region: 'NA', sellingPartnerId: 'AGRANT0000001' });
        assert.equal((await listAccountsWithTokens(user))[0].sellingPartnerId, 'AGRANT0000001');
    });
});

