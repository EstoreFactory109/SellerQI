/**
 * The same marketplace must give the same "products" and "listings" numbers wherever they are shown:
 * Dashboard phase 1, the issue summary, the account history and the shared definition itself.
 */
var PRODUCTS = [
  { asin: 'B001', status: 'Active', quantity: 4 },
  { asin: 'b001', status: 'Active', quantity: 0 }, // same product, second listing, different case
  { asin: 'B002', status: 'Inactive' },
  { asin: 'B003', status: 'Incomplete' },
  { asin: 'B004', status: 'Active', quantity: 2 },
];
const mockSeller = () => ({ sellerAccount: [{ country: 'US', region: 'NA', products: PRODUCTS }] });

jest.mock('../../models/user-auth/sellerCentralModel.js', () => ({
  findOne: () => ({ select: () => ({ lean: async () => mockSeller() }) }),
}));
jest.mock('../../models/system/IssueSummaryModel.js', () => ({ getIssueSummary: async () => null }));
jest.mock('../../models/system/DataFetchTrackingModel.js', () => ({
  findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }),
}));
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const saved = [];
jest.mock('../../models/user-auth/AccountHistory.js', () => ({
  findOne: async () => null,
  create: async (doc) => { saved.push(doc); return doc; },
}));
jest.mock('../../config/dbConn.js', () => jest.fn(async () => {}));

const { summarizeProducts } = require('../../shared/productCounts.js');
const { getDashboardPhase1 } = require('../../Services/Calculations/DashboardSummaryService.js');
const { countActiveProducts } = require('../../Services/Calculations/IssueSummaryService.js');
const { addAccountHistory } = require('../../Services/History/addAccountHistory.js');

describe('one definition of products and listings', () => {
  const truth = summarizeProducts(PRODUCTS);

  it('the shared definition: 4 products, 5 listings, 2 active products', () => {
    expect(truth).toMatchObject({ products: 4, listings: 5, activeProducts: 2 });
  });

  it('Dashboard phase 1 agrees', async () => {
    const { data } = await getDashboardPhase1('507f1f77bcf86cd799439011', 'US', 'NA');
    expect(data.uniqueProductCount).toBe(truth.products);
    expect(data.totalProductCount).toBe(truth.listings);
    expect(data.activeProductCount).toBe(truth.activeProducts);
  });

  it('the issue summary counts active products once each, whatever the entry shape', () => {
    expect(countActiveProducts(['B001', 'b001', 'B004'])).toBe(truth.activeProducts);
    expect(countActiveProducts([{ asin: 'B001' }, { asin: 'b001' }, { asin: 'B004' }])).toBe(truth.activeProducts);
    expect(countActiveProducts(undefined)).toBe(0);
  });

  it('account history stores distinct products and the listing count separately', async () => {
    await addAccountHistory('507f1f77bcf86cd799439011', 'US', 'NA', 80, truth.products, 1, 3, truth.listings);
    const entry = saved[0].accountHistory[0];
    expect(entry.TotalProducts).toBe(truth.products);
    expect(entry.TotalListings).toBe(truth.listings);
  });
});
