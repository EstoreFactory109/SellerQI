/** Saving a Seller Central / Ads approval on the seller's marketplace (moved from the old /app/token endpoints). */
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../models/user-auth/userModel.js', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../../../Services/Sp_API/GenerateTokens.js', () => ({ generateRefreshToken: jest.fn(), generateAdsRefreshToken: jest.fn() }));

const assert = require('assert/strict');
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const User = require('../../../models/user-auth/userModel.js');
const { generateRefreshToken, generateAdsRefreshToken } = require('../../../Services/Sp_API/GenerateTokens.js');
const { saveSpApiGrant, saveAdsGrant, agencyClient } = require('../../../Services/Onboarding/amazonGrants.js');

const sellerWith = (accounts) => {
    const doc = { sellerAccount: accounts, save: jest.fn(async () => {}) };
    Seller.findOne.mockReturnValue({ sort: () => Promise.resolve(doc) });
    return doc;
};
const lean = (value) => ({ select: () => ({ lean: () => Promise.resolve(value) }) });

beforeEach(() => {
    jest.clearAllMocks();
    generateRefreshToken.mockResolvedValue({ refreshToken: 'sp-refresh', credentialSet: 'new' });
    generateAdsRefreshToken.mockResolvedValue({ refreshToken: 'ads-refresh' });
});

describe('amazonGrants', () => {
    it('saves the Seller Central token on the matching marketplace and clears an old revocation', async () => {
        const de = { country: 'DE', region: 'EU', spiAuthRevokedAt: new Date(), spiAuthRevokedReason: 'invalid_grant' };
        const doc = sellerWith([{ country: 'UK', region: 'EU' }, de]);
        await saveSpApiGrant({ userId: 'u1', country: 'DE', region: 'EU', authCode: 'code', sellingPartnerId: 'A1' });
        assert.deepEqual([...generateRefreshToken.mock.calls[0]], ['code', 'EU']); // exchanged with the registered address
        assert.equal(de.spiRefreshToken, 'sp-refresh');
        assert.equal(de.spApiCredentials, 'new'); // the set that made the token: a reconnect moves the marketplace to it
        assert.equal(de.selling_partner_id, 'A1');
        assert.equal(de.spiAuthRevokedAt, undefined);
        assert.equal(doc.save.mock.calls.length, 1);
    });

    it('saves the Ads token, and says so when the marketplace or the code is missing', async () => {
        const us = { country: 'US', region: 'NA' };
        sellerWith([us]);
        await saveAdsGrant({ userId: 'u1', country: 'US', region: 'NA', authCode: 'code' });
        assert.equal(us.adsRefreshToken, 'ads-refresh');
        sellerWith([us]);
        await assert.rejects(saveAdsGrant({ userId: 'u1', country: 'CA', region: 'NA', authCode: 'code' }), (e) => e.statusCode === 404);
        await assert.rejects(saveSpApiGrant({ userId: 'u1', country: 'US', region: 'NA', authCode: 'code' }), (e) => e.statusCode === 400);
    });

    it('accepts only an agency\'s own client', async () => {
        const clientId = 'b'.repeat(24);
        await assert.rejects(agencyClient({ adminId: 'o', clientId: 'not-an-id' }), (e) => e.statusCode === 400);
        User.findById.mockReturnValue(lean({ packageType: 'PRO' }));
        await assert.rejects(agencyClient({ adminId: 'o', clientId }), (e) => e.statusCode === 403);
        User.findById.mockReturnValue(lean({ packageType: 'AGENCY' }));
        User.findOne.mockReturnValue(lean(null));
        await assert.rejects(agencyClient({ adminId: 'o', clientId }), (e) => e.statusCode === 404);
        User.findOne.mockReturnValue(lean({ _id: clientId }));
        assert.deepEqual(await agencyClient({ adminId: 'o', clientId }), { _id: clientId });
    });
});
