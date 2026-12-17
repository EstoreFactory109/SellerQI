/**
 * Multi-marketplace onboarding: the rules that decide what gets connected.
 *
 * The database flow (atomic upserts, checklist) is exercised against a real local MongoDB
 * separately; these cover the decisions: which state is accepted, which marketplaces an approval
 * can add, how Ads profiles are matched, and who sees the new flow.
 */

const mockStore = new Map();
jest.mock('../../../config/redisConn.js', () => ({
  getRedisClient: () => ({
    setEx: jest.fn(async (key, _ttl, value) => { mockStore.set(key, value); }),
    getDel: jest.fn(async (key) => { const v = mockStore.get(key) ?? null; mockStore.delete(key); return v; }),
    get: jest.fn(async (key) => mockStore.get(key) ?? null),
  }),
}));
jest.mock('../../../models/user-auth/RegionGrantModel.js', () => ({
  findOne: jest.fn(), find: jest.fn(), updateOne: jest.fn(), exists: jest.fn(),
}));

const RegionGrant = require('../../../models/user-auth/RegionGrantModel.js');
const { createState, consumeState, peekState } = require('../../../Services/Onboarding/oauthState.js');
const { supportedParticipations } = require('../../../Services/Sp_API/MarketplaceParticipations.js');
const marketplaces = require('../../../Services/Onboarding/marketplaces.js');
const onboarding = require('../../../Services/Onboarding/multiMarketplaceOnboarding.js');

describe('OAuth state', () => {
  beforeEach(() => mockStore.clear());

  it('is accepted once, for the user and kind it was made for, and carries the region', async () => {
    const state = await createState({ userId: 'u1', kind: 'spapi', region: 'EU', primaryCountry: 'UK', plannedCountries: ['UK', 'US'] });
    const trip = {
      userId: 'u1', kind: 'spapi', region: 'EU', flow: 'onboarding', country: null, basePath: '', adminId: null,
      primaryCountry: 'UK', plannedCountries: ['UK', 'US'], returnTo: null,
    };
    expect(await peekState(state)).toEqual(trip); // reading it does not spend it
    expect(await consumeState(state, { userId: 'u1', kind: 'spapi' })).toEqual(trip);
    expect(await consumeState(state, { userId: 'u1', kind: 'spapi' })).toBeNull();
  });

  it('is refused for another user, and is spent by the attempt', async () => {
    const state = await createState({ userId: 'u1', kind: 'spapi', region: 'NA' });
    expect(await consumeState(state, { userId: 'u2', kind: 'spapi' })).toBeNull();
    expect(await consumeState(state, { userId: 'u1', kind: 'spapi' })).toBeNull();
  });

  it('is refused for the other kind of connection', async () => {
    const state = await createState({ userId: 'u1', kind: 'ads', region: 'NA' });
    expect(await consumeState(state, { userId: 'u1', kind: 'spapi' })).toBeNull();
  });

  it('remembers a connect-screen trip: the marketplace, and only a dashboard path it recognises', async () => {
    const id = 'a'.repeat(24);
    const agency = await createState({ userId: id, kind: 'spapi', region: 'EU', flow: 'connect', country: 'de', basePath: `/agency/Acme%20Co/client/${id}` });
    expect(await peekState(agency)).toMatchObject({ flow: 'connect', country: 'DE', basePath: `/agency/Acme%20Co/client/${id}` });
    const staff = await createState({ userId: id, kind: 'ads', region: 'NA', flow: 'connect', basePath: `/esf/client/${id}` });
    expect((await peekState(staff)).basePath).toBe(`/esf/client/${id}`);
    const outside = await createState({ userId: id, kind: 'ads', region: 'NA', flow: 'whatever', basePath: 'https://evil.example/x' });
    expect(await peekState(outside)).toMatchObject({ flow: 'onboarding', basePath: '' });
  });

  it('checks the agency owner when the trip was started by one', async () => {
    const state = await createState({ userId: 'c1', kind: 'ads', region: 'NA', flow: 'agency-ads', adminId: 'owner1' });
    expect(await consumeState(state, { userId: 'c1', kind: 'ads', adminId: 'owner2' })).toBeNull();
    const again = await createState({ userId: 'c1', kind: 'ads', region: 'NA', flow: 'agency-ads', adminId: 'owner1' });
    expect(await consumeState(again, { userId: 'c1', kind: 'ads', adminId: 'owner1' })).toMatchObject({ flow: 'agency-ads', adminId: 'owner1' });
  });

  it('rejects anything that is not a state we could have minted', async () => {
    expect(await peekState('../../etc')).toBeNull();
    expect(await consumeState('../../etc', { userId: 'u1', kind: 'spapi' })).toBeNull();
    expect(await consumeState(undefined, { userId: 'u1', kind: 'spapi' })).toBeNull();
  });
});

describe('marketplace catalogue', () => {
  it('knows every pipeline marketplace and its region', () => {
    expect(marketplaces.regionOf('uk')).toBe('EU');
    expect(marketplaces.regionOf('IE')).toBe('EU');
    expect(marketplaces.regionOf('BR')).toBe('NA');
    expect(marketplaces.regionOf('JP')).toBe('FE');
    expect(marketplaces.countriesInRegion('NA').sort()).toEqual(['BR', 'CA', 'MX', 'US']);
    for (const m of marketplaces.MARKETPLACES) expect(marketplaces.REGIONS).toContain(m.region);
  });

  it("maps Amazon's GB to SellerQI's UK", () => {
    expect(marketplaces.fromAmazonCountryCode('GB')).toBe('UK');
    expect(marketplaces.fromAmazonCountryCode('de')).toBe('DE');
  });
});

describe('supportedParticipations', () => {
  const p = (marketplaceId, isParticipating = true, name = 'x') => ({ marketplaceId, isParticipating, name });

  it('keeps participating marketplaces we support, in the approved region, by marketplace id', () => {
    const result = supportedParticipations([
      p('A1F83G8C2ARO7P', true, 'Amazon.co.uk'), // UK
      p('A1PA6795UKMFR9'),                        // DE
      p('A13V1IB3VIYZZH', false),                 // FR, not participating
      p('A21TJRUUN4KGV'),                         // IN — EU region
      p('ATVPDKIKX0DER'),                         // US — another region
      p('UNKNOWN123'),                            // a marketplace we do not support
    ], 'EU');
    expect(result.map((r) => r.country)).toEqual(['UK', 'DE', 'IN']);
    expect(result[0]).toMatchObject({ marketplaceId: 'A1F83G8C2ARO7P', region: 'EU', name: 'Amazon.co.uk' });
  });

  it('lists a marketplace once even if Amazon repeats it', () => {
    expect(supportedParticipations([p('A1F83G8C2ARO7P'), p('A1F83G8C2ARO7P')], 'EU')).toHaveLength(1);
  });
});

describe('proposeProfileMapping', () => {
  const profile = (profileId, countryCode, type = 'seller') => ({ profileId, countryCode, type });

  it('matches each marketplace to its one seller profile', () => {
    const mapping = onboarding.proposeProfileMapping(['UK', 'DE'], [profile('1', 'UK'), profile('2', 'DE')]);
    expect(mapping.map((m) => m.profileId)).toEqual(['1', '2']);
  });

  it('prefers the seller profile over a vendor one in the same country', () => {
    const [uk] = onboarding.proposeProfileMapping(['UK'], [profile('1', 'UK', 'vendor'), profile('2', 'UK', 'seller')]);
    expect(uk.profileId).toBe('2');
  });

  it('leaves the choice to the seller when there is none or several', () => {
    const mapping = onboarding.proposeProfileMapping(['UK', 'DE'], [profile('1', 'UK'), profile('2', 'UK')]);
    expect(mapping[0]).toMatchObject({ profileId: null });
    expect(mapping[0].candidates).toHaveLength(2);
    expect(mapping[1]).toMatchObject({ profileId: null, candidates: [] });
  });
});

describe('a single Ads profile is picked by itself', () => {
  const Seller = require('../../../models/user-auth/sellerCentralModel.js');
  const p = (profileId, countryCode, currencyCode = 'GBP') => ({ profileId, countryCode, currencyCode, type: 'seller' });
  const lean = (value) => ({ select: () => ({ lean: async () => value }) });
  let updates;
  beforeEach(() => {
    updates = [];
    jest.spyOn(Seller, 'updateOne').mockImplementation(async (filter, update, opts) => { updates.push({ filter, update, opts }); });
  });
  afterEach(() => jest.restoreAllMocks());
  const setup = (adsProfiles, accounts) => {
    RegionGrant.findOne.mockReturnValue(lean({ adsRefreshToken: 'ads-rt', adsProfiles, sellingPartnerId: null }));
    jest.spyOn(Seller, 'findOne').mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => ({ _id: 'seller1', sellerAccount: accounts }) }) }) });
  };
  const linkedTo = (country) => updates.filter((u) => u.update.$set && u.opts?.arrayFilters?.[0]['acct.country'] === country).map((u) => u.update.$set);

  it('links a marketplace with exactly one profile, with its token and currency', async () => {
    setup([p('1', 'UK')], [{ country: 'UK', region: 'EU' }]);
    expect(await onboarding.applySingleProfiles('u1', 'EU')).toEqual(['UK']);
    expect(linkedTo('UK')).toEqual([{
      'sellerAccount.$[acct].adsRefreshToken': 'ads-rt',
      'sellerAccount.$[acct].ProfileId': '1',
      'sellerAccount.$[acct].countryCode': 'GBP',
    }]);
  });

  it('leaves two or more profiles, and no profile, for the seller', async () => {
    setup([p('1', 'UK'), p('2', 'UK')], [{ country: 'UK', region: 'EU' }, { country: 'DE', region: 'EU' }]);
    expect(await onboarding.applySingleProfiles('u1', 'EU')).toEqual([]);
    expect(updates).toHaveLength(0);
  });

  it('never changes a marketplace that already has a profile, nor another region', async () => {
    setup([p('1', 'UK'), p('3', 'DE', 'EUR'), p('9', 'US', 'USD')],
      [{ country: 'UK', region: 'EU', ProfileId: '7' }, { country: 'DE', region: 'EU' }, { country: 'US', region: 'NA' }]);
    expect(await onboarding.applySingleProfiles('u1', 'EU')).toEqual(['DE']);
    expect(linkedTo('UK')).toEqual([]);
    expect(linkedTo('US')).toEqual([]);
    expect(linkedTo('DE')[0]['sellerAccount.$[acct].ProfileId']).toBe('3');
  });

  it('does nothing before Ads is connected', async () => {
    RegionGrant.findOne.mockReturnValue(lean(null));
    expect(await onboarding.applySingleProfiles('u1', 'EU')).toEqual([]);
    expect(updates).toHaveLength(0);
  });
});

describe('needsProfileChoice', () => {
  const checklist = (mapping, linked = []) => ({
    regions: [{ region: 'EU', adsMapping: mapping }],
    marketplaces: linked.map((country) => ({ country, region: 'EU', ads: true })),
  });
  const two = [{ profileId: '1' }, { profileId: '2' }];

  it('is true only while a marketplace without a profile has two or more to pick from', () => {
    expect(onboarding.needsProfileChoice(checklist([{ country: 'UK', candidates: two }]), 'EU')).toBe(true);
    expect(onboarding.needsProfileChoice(checklist([{ country: 'UK', candidates: two }], ['UK']), 'EU')).toBe(false);
    expect(onboarding.needsProfileChoice(checklist([{ country: 'UK', candidates: [{ profileId: '1' }] }, { country: 'DE', candidates: [] }], ['UK']), 'EU')).toBe(false);
    expect(onboarding.needsProfileChoice(checklist([{ country: 'UK', candidates: two }]), 'NA')).toBe(false);
  });
});

describe('proposeProfileMapping with a shared Ads login', () => {
  const owned = (profileId, countryCode, sellerId, type = 'seller') => ({ profileId, countryCode, type, sellerId });
  const ME = 'A14Q65RZJVX0SB';

  it('proposes this seller\'s profile when the login also holds other sellers\' in the same country', () => {
    const profiles = [owned('1', 'US', 'OTHER1'), owned('2', 'US', 'OTHER2'), owned('3', 'US', ME), owned('4', 'CA', ME)];
    const mapping = onboarding.proposeProfileMapping(['US', 'CA'], profiles, ME);
    expect(mapping.map((m) => m.profileId)).toEqual(['3', '4']);
    expect(mapping[0].candidates.map((c) => c.profileId)).toEqual(['3']); // others are never offered
  });

  it('offers nothing proposed (and nobody else\'s profiles) when the seller\'s own are ambiguous', () => {
    const profiles = [owned('1', 'US', 'OTHER1'), owned('3', 'US', ME), owned('5', 'US', ME)];
    const [us] = onboarding.proposeProfileMapping(['US'], profiles, ME);
    expect(us.profileId).toBeNull();
    expect(us.candidates.map((c) => c.profileId)).toEqual(['3', '5']);
  });

  it('falls back to the old rule for profiles stored before sellerId was kept', () => {
    const profiles = [{ profileId: '1', countryCode: 'UK', type: 'seller' }];
    expect(onboarding.proposeProfileMapping(['UK'], profiles, ME)[0].profileId).toBe('1');
  });
});

describe('who gets the new flow', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('every self-serve seller by default', () => {
    delete process.env.MULTI_MARKETPLACE_ONBOARDING_ENABLED;
    delete process.env.MULTI_MARKETPLACE_ONBOARDING_USERS;
    expect(onboarding.isEnabledFor({ email: 'a@b.com' })).toBe(true);
    process.env.MULTI_MARKETPLACE_ONBOARDING_ENABLED = 'true';
    expect(onboarding.isEnabledFor({ email: 'a@b.com' })).toBe(true);
  });

  it('never agency or ESF clients', () => {
    delete process.env.MULTI_MARKETPLACE_ONBOARDING_ENABLED;
    expect(onboarding.isEnabledFor({ email: 'a@b.com', isAgencyClient: true })).toBe(false);
    expect(onboarding.isEnabledFor({ email: 'a@b.com', agencyId: 'x' })).toBe(false);
    expect(onboarding.isEnabledFor({ email: 'a@b.com', isEsfClient: true })).toBe(false);
    expect(onboarding.isEnabledFor(null)).toBe(false);
  });

  it('switched off with =false, except allow-listed emails (case-insensitive)', () => {
    process.env.MULTI_MARKETPLACE_ONBOARDING_ENABLED = 'FALSE';
    process.env.MULTI_MARKETPLACE_ONBOARDING_USERS = 'Tester@Example.com, other@x.com';
    expect(onboarding.isEnabledFor({ email: 'someone@else.com' })).toBe(false);
    expect(onboarding.isEnabledFor({ email: 'tester@example.com' })).toBe(true);
  });
});

describe('confirmMarketplaces refuses what the approval cannot cover', () => {
  const grant = (fields) => RegionGrant.findOne.mockReturnValue({
    select: () => ({ lean: async () => ({ spiRefreshToken: 'rt', participations: [{ country: 'UK' }, { country: 'DE' }], ...fields }) }),
  });

  it('a region that has not been approved', async () => {
    RegionGrant.findOne.mockReturnValue({ select: () => ({ lean: async () => null }) });
    await expect(onboarding.confirmMarketplaces({ userId: 'u1', region: 'EU', countries: ['UK'] }))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('a marketplace Amazon did not report for this approval', async () => {
    grant({});
    await expect(onboarding.confirmMarketplaces({ userId: 'u1', region: 'EU', countries: ['UK', 'FR'] }))
      .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('FR') });
  });

  it('unticking the main marketplace', async () => {
    grant({ primaryCountry: 'UK' });
    await expect(onboarding.confirmMarketplaces({ userId: 'u1', region: 'EU', countries: ['DE'] }))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('an empty selection', async () => {
    grant({});
    await expect(onboarding.confirmMarketplaces({ userId: 'u1', region: 'EU', countries: [] }))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('an unknown region', async () => {
    await expect(onboarding.confirmMarketplaces({ userId: 'u1', region: 'XX', countries: ['UK'] }))
      .rejects.toMatchObject({ statusCode: 400 });
  });
});
