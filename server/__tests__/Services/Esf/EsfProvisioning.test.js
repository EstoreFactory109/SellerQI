/**
 * eStore Factory provisions a SellerQI account.
 * Pinned: a new person gets a verified PRO account with no password (a placeholder phone when
 * none, or when theirs is taken); an existing SellerQI account with the same email is linked, not
 * duplicated, unless it is staff or linked to someone else; each SP-API marketplace and its Ads
 * profile is stored as onboarding stores it, the main one recorded; the first fetch starts; a
 * repeat changes nothing new.
 */
const mockDb = { users: [], members: [], grants: [], marketplaces: [], fetches: 0, scheduled: [] };
let mockDuplicatePhoneOnce = false;

const mockMatch = (row, filter) => Object.entries(filter).every(([key, value]) => {
  if (key === 'preferredMarketplace.country') return (row.preferredMarketplace?.country ?? null) === value;
  if (value && typeof value === 'object' && '$ne' in value) return (row[key] ?? null) !== value.$ne;
  return (row[key] ?? null) === value;
});
const mockLean = (value) => ({ select: () => ({ lean: async () => (value ? { ...value } : null) }), lean: async () => value });

jest.mock('../../../models/user-auth/userModel.js', () => ({
  findOne: (filter) => mockLean(mockDb.users.find((u) => mockMatch(u, filter))),
  updateOne: async (filter, update) => {
    const u = mockDb.users.find((x) => mockMatch(x, filter));
    if (u) Object.assign(u, update.$set);
    return { matchedCount: u ? 1 : 0, modifiedCount: u ? 1 : 0 };
  },
  create: async (doc) => {
    if (mockDuplicatePhoneOnce) { mockDuplicatePhoneOnce = false; throw Object.assign(new Error('E11000 duplicate key phone_1'), { code: 11000 }); }
    const row = { _id: `u${mockDb.users.length + 1}`, accessType: 'user', ...doc };
    mockDb.users.push(row);
    return { ...row, toObject: () => ({ ...row }) };
  },
}));
jest.mock('../../../models/user-auth/AccountMemberModel.js', () => ({ exists: async ({ email }) => mockDb.members.includes(email) }));
jest.mock('../../../models/user-auth/RegionGrantModel.js', () => ({
  exists: async () => mockDb.grants.some((g) => g.primaryCountry),
  updateOne: async (filter, update) => {
    let g = mockDb.grants.find((x) => x.User === filter.User && x.region === filter.region);
    if (!g) { g = { User: filter.User, region: filter.region }; mockDb.grants.push(g); }
    Object.assign(g, update.$set);
  },
}));
jest.mock('../../../Services/Onboarding/multiMarketplaceOnboarding.js', () => ({
  ensureSellerDoc: async (userId) => ({ _id: `seller-${userId}` }),
  upsertMarketplace: async (sellerId, country, region, fields) => {
    let m = mockDb.marketplaces.find((x) => x.sellerId === sellerId && x.country === country && x.region === region);
    if (!m) { m = { sellerId, country, region }; mockDb.marketplaces.push(m); }
    Object.assign(m, fields);
  },
  isDuplicateSellerId: () => false,
  startFetches: async () => { mockDb.fetches += 1; return { started: [] }; },
}));
jest.mock('../../../Services/BackgroundJobs/UserSchedulingService.js', () => ({
  UserSchedulingService: {
    initializeUserSchedule: async (id) => { mockDb.scheduled.push(`init:${id}`); },
    updateUserSellerAccounts: async (id) => { mockDb.scheduled.push(`update:${id}`); },
  },
}));
jest.mock('../../../Services/Onboarding/marketplaces.js', () => ({
  regionOf: (c) => ({ US: 'NA', CA: 'NA', UK: 'EU', DE: 'EU', JP: 'FE' }[c] || null),
  marketplaceById: (id) => ({ ATVPDKIKX0DER: { country: 'US', region: 'NA' }, A1F83G8C2ARO7P: { country: 'UK', region: 'EU' } }[id] || null),
}));

const { provisionAccount } = require('../../../Services/Esf/EsfProvisioning.js');

const SF = '11111111-1111-4111-8111-111111111111';
const payload = (over = {}) => ({
  user: { sfUserId: SF, email: 'Ada@Example.com', firstName: 'Ada', lastName: 'L', phone: '+15551234567', ...over.user },
  amazon: {
    spApi: [
      { country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', isPrimary: false, sellingPartnerId: 'A1', refreshToken: 'Atzr|na' },
      { country: 'UK', region: 'EU', marketplaceId: 'A1F83G8C2ARO7P', isPrimary: true, sellingPartnerId: 'A1', refreshToken: 'Atzr|eu' },
    ],
    ads: [
      { country: 'UK', region: 'EU', marketplaceId: 'A1F83G8C2ARO7P', profileId: 123456, currencyCode: 'GBP', refreshToken: 'Atzr|ads-eu' },
      { country: 'DE', region: 'EU', profileId: 999, currencyCode: 'EUR', refreshToken: 'Atzr|ads-de' }, // no SP-API for DE: skipped
    ],
    ...over.amazon,
  },
});

beforeEach(() => {
  mockDb.users = []; mockDb.members = []; mockDb.grants = []; mockDb.marketplaces = []; mockDb.fetches = 0; mockDb.scheduled = [];
  mockDuplicatePhoneOnce = false;
});

it('makes a verified PRO account with no password, stores the marketplaces and starts the first fetch', async () => {
  const out = await provisionAccount(payload());
  expect(out).toEqual({ appUserRef: 'u1', created: true, marketplaces: ['US-NA', 'UK-EU'] });
  expect(mockDb.users[0]).toMatchObject({
    sfUserId: SF, email: 'ada@example.com', firstName: 'Ada', lastName: '--', phone: '+15551234567', whatsapp: '+15551234567',
    isVerified: true, packageType: 'PRO', allTermsAndConditionsAgreed: true, preferredMarketplace: { country: 'UK', region: 'EU' },
  });
  expect(mockDb.users[0].password).toBeUndefined();
  expect(mockDb.marketplaces).toEqual([
    { sellerId: 'seller-u1', country: 'US', region: 'NA', spiRefreshToken: 'Atzr|na', selling_partner_id: 'A1' },
    { sellerId: 'seller-u1', country: 'UK', region: 'EU', spiRefreshToken: 'Atzr|eu', selling_partner_id: 'A1', adsRefreshToken: 'Atzr|ads-eu', ProfileId: '123456', countryCode: 'GBP' },
  ]);
  expect(mockDb.grants.find((g) => g.region === 'EU')).toMatchObject({ primaryCountry: 'UK', plannedCountries: ['US', 'UK'], adsRefreshToken: 'Atzr|ads-eu' });
  expect(mockDb.grants.find((g) => g.region === 'NA').primaryCountry).toBeUndefined();
  expect(mockDb.scheduled).toEqual(['init:u1', 'update:u1']);
  expect(mockDb.fetches).toBe(1);
});

it('a repeat finds the same account and makes nothing new', async () => {
  await provisionAccount(payload());
  const again = await provisionAccount(payload());
  expect(again).toMatchObject({ appUserRef: 'u1', created: false });
  expect(mockDb.users).toHaveLength(1);
  expect(mockDb.marketplaces).toHaveLength(2);
  expect(mockDb.scheduled.filter((s) => s.startsWith('init'))).toHaveLength(1);
});

it('links an existing SellerQI account with the same email instead of making another', async () => {
  mockDb.users.push({ _id: 'old', email: 'ada@example.com', accessType: 'user', sfUserId: null });
  expect(await provisionAccount(payload())).toMatchObject({ appUserRef: 'old', created: false });
  expect(mockDb.users).toHaveLength(1);
  expect(mockDb.users[0].sfUserId).toBe(SF);
});

it('never links staff, or an account already linked to someone else; a member\'s email cannot be a login', async () => {
  mockDb.users.push({ _id: 'staff', email: 'ada@example.com', accessType: 'esfUser', sfUserId: null });
  await expect(provisionAccount(payload())).rejects.toMatchObject({ statusCode: 409 });
  mockDb.users = [{ _id: 'x', email: 'ada@example.com', accessType: 'user', sfUserId: '22222222-2222-4222-8222-222222222222' }];
  await expect(provisionAccount(payload())).rejects.toMatchObject({ statusCode: 409 });
  mockDb.users = [];
  mockDb.members = ['ada@example.com'];
  await expect(provisionAccount(payload())).rejects.toMatchObject({ statusCode: 409 });
});

it('no phone, or one already on another account: a placeholder they are asked to replace', async () => {
  await provisionAccount(payload({ user: { phone: null } }));
  expect(mockDb.users[0]).toMatchObject({ needsPhoneUpdate: true, phoneUpdateReason: 'missing' });
  mockDb.users = [];
  mockDuplicatePhoneOnce = true;
  await provisionAccount(payload());
  expect(mockDb.users[0].phone).not.toBe('+15551234567');
  expect(mockDb.users[0].needsPhoneUpdate).toBe(true);
});

it('no Amazon connection yet: the account only, no fetch', async () => {
  const out = await provisionAccount(payload({ amazon: { spApi: [], ads: [] } }));
  expect(out.marketplaces).toEqual([]);
  expect(mockDb.fetches).toBe(0);
});

it('refuses a message without a person or email', async () => {
  await expect(provisionAccount({ user: { email: 'a@b.co' } })).rejects.toMatchObject({ statusCode: 400 });
  await expect(provisionAccount({ user: { sfUserId: SF, email: 'nope' } })).rejects.toMatchObject({ statusCode: 400 });
});
