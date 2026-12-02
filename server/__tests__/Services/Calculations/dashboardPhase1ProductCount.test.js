/**
 * Phase 1's distinct product count reads each product's ASIN. The query once loaded only the status,
 * so the count was always 0 and the Dashboard said "0 products in this marketplace" next to
 * products that sold.
 */
const SELLER = {
  sellerAccount: [{ country: 'US', region: 'NA', products: [
    { asin: 'B001', status: 'Active' }, { asin: 'b001', status: 'Inactive' }, { asin: 'B002', status: 'Active' }, { asin: 'B003', status: 'Incomplete' },
  ] }],
};
let selected = '';
jest.mock('../../../models/user-auth/sellerCentralModel.js', () => ({
  findOne: () => ({ select: (fields) => { selected = fields; return { lean: async () => SELLER } } }),
}));
jest.mock('../../../models/system/IssueSummaryModel.js', () => ({ getIssueSummary: async () => null }));
jest.mock('../../../models/system/DataFetchTrackingModel.js', () => ({
  findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => null }) }) }),
}));
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));

const { getDashboardPhase1 } = require('../../../Services/Calculations/DashboardSummaryService.js');

test('loads the ASIN and counts each product once', async () => {
  const res = await getDashboardPhase1('507f1f77bcf86cd799439011', 'US', 'NA');
  expect(selected).toMatch(/sellerAccount\.products\.asin/);
  expect(res.data).toMatchObject({ totalProductCount: 4, activeProductCount: 2, uniqueProductCount: 3 });
});
