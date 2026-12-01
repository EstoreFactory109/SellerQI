/**
 * GET /app/profile/getProfileId — the list the "choose your Ads profile" pages show.
 * Pinned: when some profiles belong to this seller only those are offered, this marketplace's
 * first and marked; a single one is saved automatically (once, never over a saved one); with
 * none matching the list is left as Amazon sent it. A temporary Amazon failure is a 503 (retry),
 * never the 404 that the page shows as a final "no profiles"; a rejected connection is a 409
 * (not a 401, which the client would treat as an expired login).
 */
jest.mock('../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../Services/AmazonAds/GenerateProfileId.js', () => ({ fetchAdsProfiles: jest.fn() }));
jest.mock('../../Services/AmazonAds/GenerateToken.js', () => ({ generateAdsAccessToken: jest.fn() }));
jest.mock('../../utils/authCache.js', () => ({ getToken: jest.fn(), invalidateToken: jest.fn() }));

const Seller = require('../../models/user-auth/sellerCentralModel.js');
const { fetchAdsProfiles } = require('../../Services/AmazonAds/GenerateProfileId.js');
const { generateAdsAccessToken } = require('../../Services/AmazonAds/GenerateToken.js');
const authCache = require('../../utils/authCache.js');
// What Amazon sends back, in the shape fetchAdsProfiles returns.
const amazonReturns = (profiles) => fetchAdsProfiles.mockResolvedValue({ ok: true, profiles });
const { getProfileId } = require('../../controllers/user-auth/profileIdController.js');

const ME = 'A14Q65RZJVX0SB';
const profile = (profileId, sellerId, countryCode = 'US') => ({ profileId, countryCode, currencyCode: 'USD', accountInfo: { id: sellerId, type: 'seller', name: `p${profileId}` } });
const sellerDoc = (acc = {}) => ({ _id: 'sc1', sellerAccount: [{ country: 'US', region: 'NA', adsRefreshToken: 'r', selling_partner_id: ME, ...acc }] });
// asyncHandler does not return its promise, so wait for the response itself.
const call = () => new Promise((resolve, reject) => {
  const res = {
    statusCode: null,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve(this); return this; },
  };
  getProfileId({ region: 'NA', country: 'US', userId: 'u1' }, res, reject);
});

beforeEach(() => {
  Seller.findOne.mockReset(); Seller.updateOne.mockReset(); fetchAdsProfiles.mockReset();
  Seller.updateOne.mockResolvedValue({ modifiedCount: 1 });
  generateAdsAccessToken.mockResolvedValue('access');
  authCache.getToken.mockResolvedValue(null);
  authCache.invalidateToken.mockResolvedValue();
});

it('offers only this seller\'s profiles (this marketplace first) and saves the single match', async () => {
  Seller.findOne.mockReturnValue({ sort: async () => sellerDoc() });
  amazonReturns([profile(1, 'OTHER'), profile(2, 'OTHER2'), profile(3, ME, 'BR'), profile(4, ME, 'US')]);
  const res = await call();
  expect(res.statusCode).toBe(200);
  expect(res.body.data.map((p) => [p.profileId, p.matchesSeller])).toEqual([[4, true], [3, false]]);
  expect(res.body.autoSelected).toEqual({ profileId: '4', currencyCode: 'USD' });
  expect(Seller.updateOne).toHaveBeenCalledWith(
    { _id: 'sc1' },
    { $set: { 'sellerAccount.$[acc].ProfileId': '4', 'sellerAccount.$[acc].countryCode': 'USD' } },
    expect.objectContaining({ arrayFilters: [expect.objectContaining({ 'acc.country': 'US', 'acc.region': 'NA' })] })
  );
});

it('never replaces a profile that is already saved', async () => {
  Seller.findOne.mockReturnValue({ sort: async () => sellerDoc({ ProfileId: '777' }) });
  amazonReturns([profile(4, ME)]);
  const res = await call();
  expect(Seller.updateOne).not.toHaveBeenCalled();
  expect(res.body.autoSelected).toBeUndefined();
});

it('does not save when two of the seller\'s own profiles are in this marketplace', async () => {
  Seller.findOne.mockReturnValue({ sort: async () => sellerDoc() });
  amazonReturns([profile(4, ME), profile(5, ME)]);
  const res = await call();
  expect(Seller.updateOne).not.toHaveBeenCalled();
  expect(res.body.data.every((p) => p.matchesSeller)).toBe(true);
});

it('leaves the list as Amazon sent it when none belong to this seller, and saves nothing', async () => {
  Seller.findOne.mockReturnValue({ sort: async () => sellerDoc() });
  amazonReturns([profile(1, 'OTHER'), profile(2, 'OTHER2')]);
  const res = await call();
  expect(res.body.data.map((p) => p.profileId)).toEqual([1, 2]);
  expect(res.body.data.some((p) => p.matchesSeller)).toBe(false);
  expect(Seller.updateOne).not.toHaveBeenCalled();
});

it('still says so when the account has no Ads profiles at all', async () => {
  Seller.findOne.mockReturnValue({ sort: async () => sellerDoc() });
  amazonReturns([]);
  expect((await call()).statusCode).toBe(404);
});

describe('when Amazon misbehaves', () => {
  beforeEach(() => { Seller.findOne.mockReturnValue({ sort: async () => sellerDoc() }); });

  it('a temporary failure (rate limit, slow, down) is a 503 to retry, never "no profiles"', async () => {
    fetchAdsProfiles.mockResolvedValue({ ok: false, status: 429, retryable: true });
    const res = await call();
    expect(res.statusCode).toBe(503);
    fetchAdsProfiles.mockResolvedValue({ ok: false, status: null, retryable: true });
    expect((await call()).statusCode).toBe(503);
  });

  it('caches by the refresh token, so repeated loads share Amazon\'s answer', async () => {
    amazonReturns([profile(4, ME)]);
    await call();
    expect(fetchAdsProfiles).toHaveBeenCalledWith('access', 'NA', { cacheFor: 'r' });
  });

  it('reuses a cached access token, and retries once with a fresh one if Amazon rejects it', async () => {
    authCache.getToken.mockResolvedValue('old-token');
    fetchAdsProfiles
      .mockResolvedValueOnce({ ok: false, status: 401, retryable: false })
      .mockResolvedValueOnce({ ok: true, profiles: [profile(4, ME)] });
    const res = await call();
    expect(res.statusCode).toBe(200);
    expect(authCache.invalidateToken).toHaveBeenCalledWith('ads', 'r');
    expect(fetchAdsProfiles.mock.calls.map((c) => c[0])).toEqual(['old-token', 'access']);
  });

  it('a connection Amazon will not accept asks for a reconnect (409, never a login-expired 401)', async () => {
    fetchAdsProfiles.mockResolvedValue({ ok: false, status: 401, retryable: false });
    expect((await call()).statusCode).toBe(409);
    const revoked = Object.assign(new Error('invalid'), { code: 'invalid_grant', statusCode: 401 });
    generateAdsAccessToken.mockRejectedValue(revoked);
    expect((await call()).statusCode).toBe(409);
  });

  it('no access token for another reason is a 502, not "no profiles"', async () => {
    generateAdsAccessToken.mockRejectedValue(Object.assign(new Error('timeout'), { statusCode: 500 }));
    expect((await call()).statusCode).toBe(502);
  });
});
