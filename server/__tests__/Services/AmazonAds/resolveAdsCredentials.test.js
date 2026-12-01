/**
 * The Ads credentials behind the pause-keyword / negative-keyword actions.
 * Pinned: a saved ProfileId is used as it is; without one, only this seller's own profile is
 * resolved — never another seller's profile in the same country (an Ads login can see many);
 * and with no match it refuses instead of guessing.
 */
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../Services/AmazonAds/GenerateToken.js', () => ({ generateAdsAccessToken: async () => 'access' }));
jest.mock('../../../Services/AmazonAds/GenerateProfileId.js', () => ({ getProfileById: jest.fn() }));

const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const { getProfileById } = require('../../../Services/AmazonAds/GenerateProfileId.js');
const { resolveAdsCredentials } = require('../../../Services/AmazonAds/resolveAdsCredentials.js');

const ME = 'A14Q65RZJVX0SB';
const account = (over = {}) => ({ country: 'US', region: 'NA', adsRefreshToken: 'r', selling_partner_id: ME, ...over });
const profile = (profileId, sellerId, countryCode = 'US') => ({ profileId, countryCode, accountInfo: { id: sellerId, type: 'seller' } });
const OTHERS_FIRST = [profile(111, 'SOMEONEELSE'), profile(222, 'SOMEONEELSE2'), profile(333, ME)];

beforeEach(() => { Seller.findOne.mockReset(); getProfileById.mockReset(); });

it('uses the saved profile without asking Amazon', async () => {
  Seller.findOne.mockResolvedValue({ sellerAccount: [account({ ProfileId: '999' })] });
  expect(await resolveAdsCredentials('u1', 'US', 'NA')).toEqual({ accessToken: 'access', profileId: '999', region: 'NA' });
  expect(getProfileById).not.toHaveBeenCalled();
});

it('with none saved, picks the profile that belongs to this seller, not the first in the country', async () => {
  Seller.findOne.mockResolvedValue({ sellerAccount: [account()] });
  getProfileById.mockResolvedValue(OTHERS_FIRST);
  expect((await resolveAdsCredentials('u1', 'US', 'NA')).profileId).toBe('333');
});

it('refuses rather than use another seller\'s profile', async () => {
  Seller.findOne.mockResolvedValue({ sellerAccount: [account({ selling_partner_id: 'NOT-IN-THE-LIST' })] });
  getProfileById.mockResolvedValue(OTHERS_FIRST);
  await expect(resolveAdsCredentials('u1', 'US', 'NA')).rejects.toThrow(/Could not find this account's Amazon Ads profile for US/);
});

it('still reports the usual problems', async () => {
  Seller.findOne.mockResolvedValue({ sellerAccount: [account({ adsRefreshToken: '' })] });
  await expect(resolveAdsCredentials('u1', 'US', 'NA')).rejects.toThrow(/not connected/);
  Seller.findOne.mockResolvedValue({ sellerAccount: [] });
  await expect(resolveAdsCredentials('u1', 'US', 'NA')).rejects.toThrow(/No seller account/);
  Seller.findOne.mockResolvedValue({ sellerAccount: [account()] });
  getProfileById.mockResolvedValue([]);
  await expect(resolveAdsCredentials('u1', 'US', 'NA')).rejects.toThrow(/No Amazon Ads profile/);
});
