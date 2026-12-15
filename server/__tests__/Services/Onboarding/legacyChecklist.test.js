/**
 * Accounts connected before multi-marketplace onboarding have Amazon tokens on their Seller document but no region grant.
 * The checklist must still name their main marketplace and Ads connection, so the eStore Factory pages do not send them
 * back to connect what they already have.
 */
jest.mock('../../../models/user-auth/RegionGrantModel.js', () => ({ find: jest.fn() }));
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({ findOne: jest.fn() }));
jest.mock('../../../Services/BackgroundJobs/integrationQueue.js', () => ({
  addIntegrationJob: jest.fn(),
  getAggregatedJobStatus: jest.fn(async () => ({ found: true, status: 'completed' })),
}));

const RegionGrant = require('../../../models/user-auth/RegionGrantModel.js');
const Seller = require('../../../models/user-auth/sellerCentralModel.js');
const onboarding = require('../../../Services/Onboarding/multiMarketplaceOnboarding.js');

const query = (value) => ({ select: () => ({ lean: async () => value, sort: () => ({ select: () => ({ lean: async () => value }) }) }), sort: () => ({ select: () => ({ lean: async () => value }) }) });

const mockData = (grants, seller) => {
  RegionGrant.find.mockReturnValue(query(grants));
  Seller.findOne.mockReturnValue(query(seller));
};

describe('getChecklist for an account connected before region grants', () => {
  it('uses the connected Seller Central account as the main marketplace, and its Ads token', async () => {
    mockData([], { sellerAccount: [{ country: 'US', region: 'NA', spiRefreshToken: 'x', adsRefreshToken: 'y', ProfileId: '123' }] });
    const checklist = await onboarding.getChecklist('u1');
    expect(checklist.primary).toEqual({ country: 'US', region: 'NA' });
    expect(checklist.marketplaces[0]).toMatchObject({ country: 'US', primary: true, spApi: true, ads: true });
    expect(checklist.regions.find((r) => r.region === 'NA')).toMatchObject({ sellerCentral: true, ads: true });
  });

  it('has no main marketplace when nothing is connected yet', async () => {
    mockData([], { sellerAccount: [{ country: 'US', region: 'NA' }] });
    const checklist = await onboarding.getChecklist('u1');
    expect(checklist.primary).toBeNull();
    expect(checklist.regions.find((r) => r.region === 'NA')).toMatchObject({ sellerCentral: false, ads: false });
  });

  it('keeps the region grant as the main marketplace when there is one', async () => {
    mockData([{ region: 'EU', primaryCountry: 'UK', plannedCountries: ['UK'], spiRefreshToken: 'a' }],
      { sellerAccount: [{ country: 'US', region: 'NA', spiRefreshToken: 'x' }, { country: 'UK', region: 'EU', spiRefreshToken: 'a' }] });
    const checklist = await onboarding.getChecklist('u1');
    expect(checklist.primary).toEqual({ country: 'UK', region: 'EU' });
  });
});
