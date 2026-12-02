/** PUT /app/token/tax-reclaim — the seller's VAT/GST choice per marketplace. */
const mockUpdateOne = jest.fn();
jest.mock('../../models/user-auth/sellerCentralModel.js', () => ({ updateOne: (...a) => mockUpdateOne(...a), findOne: jest.fn() }));
jest.mock('../../middlewares/redisCache.js', () => ({ clearAnalyseCache: jest.fn(async () => {}) }));
jest.mock('../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {} }));

const { setTaxReclaim } = require('../../controllers/user-auth/AccountIntegrationController.js');
const { clearAnalyseCache } = require('../../middlewares/redisCache.js');

const call = async (body) => {
  const res = { statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await setTaxReclaim({ userId: 'u1', body }, res, () => {});
  await new Promise((r) => setImmediate(r));
  return res;
};

beforeEach(() => { mockUpdateOne.mockReset(); });

test('saves yes / no for one marketplace and drops its cached pages', async () => {
  mockUpdateOne.mockResolvedValue({ matchedCount: 1 });
  const res = await call({ country: 'UK', region: 'EU', reclaimsVat: false });
  expect(res.statusCode).toBe(200);
  expect(mockUpdateOne.mock.calls[0][1]).toEqual({ $set: { 'sellerAccount.$[acc].reclaimsVat': false } });
  expect(mockUpdateOne.mock.calls[0][2]).toEqual({ arrayFilters: [{ 'acc.country': 'UK', 'acc.region': 'EU' }] });
  expect(res.body.data).toMatchObject({ reclaimsVat: false, defaultReclaimsVat: true });
  expect(clearAnalyseCache).toHaveBeenCalledWith('u1', 'UK', 'EU');
});

test('null goes back to the country default', async () => {
  mockUpdateOne.mockResolvedValue({ matchedCount: 1 });
  await call({ country: 'US', region: 'NA', reclaimsVat: null });
  expect(mockUpdateOne.mock.calls[0][1]).toEqual({ $unset: { 'sellerAccount.$[acc].reclaimsVat': '' } });
});

test('rejects anything that is not true, false or null, and a marketplace not on the account', async () => {
  expect((await call({ country: 'US', region: 'NA', reclaimsVat: 'yes' })).statusCode).toBe(400);
  mockUpdateOne.mockResolvedValue({ matchedCount: 0 });
  expect((await call({ country: 'JP', region: 'FE', reclaimsVat: true })).statusCode).toBe(404);
});
