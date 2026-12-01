/**
 * Which Ads profile belongs to a seller's marketplace.
 * Pinned: a profile is picked only when it belongs to THIS seller (accountInfo.id = their Selling
 * Partner ID) and is in this country; other sellers' profiles in the same country are never
 * chosen, however many a shared login can see; ambiguity returns null rather than guessing.
 */
const { pickSellerProfile, ownedBySeller, profileSellerId } = require('../../../Services/AmazonAds/pickAdsProfile.js');

const profile = (profileId, countryCode, sellerId, type = 'seller') => ({ profileId, countryCode, currencyCode: 'USD', accountInfo: { id: sellerId, type, name: `n${profileId}` } });
const ME = 'A14Q65RZJVX0SB';

describe('pickSellerProfile', () => {
  const shared = [
    profile(1, 'US', 'SOMEONEELSE1'),
    profile(2, 'US', 'SOMEONEELSE2'),
    profile(3, 'BR', ME),
    profile(4, 'US', ME),
    profile(5, 'CA', ME),
  ];

  it('picks this seller\'s profile in this country, not the first one in the country', () => {
    expect(pickSellerProfile(shared, { country: 'US', sellingPartnerId: ME }).profileId).toBe(4);
    expect(pickSellerProfile(shared, { country: 'CA', sellingPartnerId: ME }).profileId).toBe(5);
  });

  it('picks nothing when the seller has no profile there, even if others do', () => {
    expect(pickSellerProfile(shared, { country: 'DE', sellingPartnerId: ME })).toBeNull();
    expect(pickSellerProfile(shared, { country: 'US', sellingPartnerId: 'NOBODY' })).toBeNull();
  });

  it('picks nothing without a Selling Partner ID', () => {
    expect(pickSellerProfile(shared, { country: 'US', sellingPartnerId: null })).toBeNull();
    expect(pickSellerProfile(shared, { country: 'US', sellingPartnerId: '' })).toBeNull();
  });

  it('treats GB and UK as the same marketplace', () => {
    expect(pickSellerProfile([profile(9, 'GB', ME)], { country: 'UK', sellingPartnerId: ME }).profileId).toBe(9);
  });

  it('a seller and a vendor profile: the single seller one wins; two of the same kind is left to a person', () => {
    expect(pickSellerProfile([profile(1, 'US', ME, 'vendor'), profile(2, 'US', ME, 'seller')], { country: 'US', sellingPartnerId: ME }).profileId).toBe(2);
    expect(pickSellerProfile([profile(1, 'US', ME), profile(2, 'US', ME)], { country: 'US', sellingPartnerId: ME })).toBeNull();
  });

  it('copes with a missing or odd list', () => {
    expect(pickSellerProfile(undefined, { country: 'US', sellingPartnerId: ME })).toBeNull();
    expect(pickSellerProfile([], { country: 'US', sellingPartnerId: ME })).toBeNull();
    expect(ownedBySeller(null, ME)).toEqual([]);
  });

  it('reads a stored profile\'s plain sellerId too', () => {
    expect(profileSellerId({ sellerId: ME })).toBe(ME);
    expect(profileSellerId({})).toBeNull();
  });
});
