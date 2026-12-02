/**
 * The costs routes work on ONE marketplace: the one getLocation resolved (X-Marketplace, else the
 * session's) — no longer "the first marketplace of the account".
 */
jest.mock('../../Services/Finance/CogsService', () => ({
  getCogsForMarketplace: jest.fn(),
  upsertCogs: jest.fn(),
  bulkUpdateCogs: jest.fn(),
  deleteCogs: jest.fn(),
  deleteAllCogs: jest.fn(),
}));
jest.mock('../../Services/Finance/CogsProductsService', () => ({
  listCostProducts: jest.fn(),
  applyCostRows: jest.fn(),
  invalidateProductsCache: jest.fn(),
}));
jest.mock('../../middlewares/redisCache', () => ({ clearAnalyseCache: jest.fn(async () => {}) }));
jest.mock('../../utils/Logger', () => ({ info: () => {}, warn: () => {}, error: () => {} }));

const CogsService = require('../../Services/Finance/CogsService');
const { clearAnalyseCache } = require('../../middlewares/redisCache');
const Products = require('../../Services/Finance/CogsProductsService');
const c = require('../../controllers/finance/CogsController');

const run = async (handler, req) => {
  const res = { statusCode: null, body: null, status(code) { this.statusCode = code; return this; }, json(b) { this.body = b; return this; } };
  await handler({ userId: 'u1', country: 'UK', region: 'EU', query: {}, body: {}, params: {}, ...req }, res);
  return res;
};

beforeEach(() => jest.clearAllMocks());

describe('cogs controller', () => {
  it('reads the costs of the request\'s marketplace', async () => {
    CogsService.getCogsForMarketplace.mockResolvedValue({ success: true, data: { cogsValues: { A1: 3 } } });
    const res = await run(c.getCogs, {});
    expect(CogsService.getCogsForMarketplace).toHaveBeenCalledWith('u1', 'UK', 'EU');
    expect(res.body.data.cogsValues).toEqual({ A1: 3 });
  });

  it('saves into the request\'s marketplace', async () => {
    CogsService.upsertCogs.mockResolvedValue({ success: true });
    await run(c.saveCogs, { body: { asin: 'B1', sku: 'S1', cogs: '4.5' } });
    expect(CogsService.upsertCogs).toHaveBeenCalledWith('u1', { country: 'UK', region: 'EU' }, 'B1', 'S1', 4.5);
    expect(clearAnalyseCache).toHaveBeenCalledWith('u1', 'UK', 'EU');
  });

  it('bulk save drops negative and non-numeric values', async () => {
    CogsService.bulkUpdateCogs.mockResolvedValue({ success: true });
    await run(c.bulkSaveCogs, { body: { cogsValues: { A: '2', B: '-1', C: 'x', D: 0 } } });
    expect(CogsService.bulkUpdateCogs).toHaveBeenCalledWith('u1', { country: 'UK', region: 'EU' }, { A: 2, D: 0 });
  });

  it('delete works on the request\'s marketplace', async () => {
    CogsService.deleteCogs.mockResolvedValue({ success: true });
    await run(c.deleteCogs, { params: { asin: 'B1' } });
    expect(CogsService.deleteCogs).toHaveBeenCalledWith('u1', { country: 'UK', region: 'EU' }, 'B1');
    CogsService.deleteAllCogs.mockResolvedValue({ success: true });
    await run(c.deleteAllCogs, {});
    expect(CogsService.deleteAllCogs).toHaveBeenCalledWith('u1', { country: 'UK', region: 'EU' });
  });

  it('refuses when no marketplace could be resolved', async () => {
    const res = await run(c.getCogs, { country: undefined, region: undefined });
    expect(res.statusCode).toBe(400);
    expect(CogsService.getCogsForMarketplace).not.toHaveBeenCalled();
  });

  it('products: scope=all asks for every marketplace, else just this one', async () => {
    Products.listCostProducts.mockResolvedValue({ marketplaces: [] });
    await run(c.getCostProducts, { query: { scope: 'all' } });
    expect(Products.listCostProducts).toHaveBeenLastCalledWith('u1', { all: true, country: 'UK', region: 'EU' });
    await run(c.getCostProducts, {});
    expect(Products.listCostProducts).toHaveBeenLastCalledWith('u1', { all: false, country: 'UK', region: 'EU' });
  });

  it('upload: answers the service\'s result, and 400 for a bad request', async () => {
    Products.applyCostRows.mockResolvedValue({ updated: 2, unchanged: 0, skipped: [], changedMarketplaces: [{ country: 'US', region: 'NA' }] });
    const ok = await run(c.bulkUploadCogs, { body: { rows: [{}] } });
    expect(ok.body).toEqual({ success: true, data: { updated: 2, unchanged: 0, skipped: [] } });
    expect(clearAnalyseCache).toHaveBeenCalledWith('u1', 'US', 'NA');
    Products.applyCostRows.mockRejectedValue(Object.assign(new Error('At most 1000 rows per request'), { status: 400 }));
    const bad = await run(c.bulkUploadCogs, { body: { rows: [] } });
    expect(bad.statusCode).toBe(400);
  });
});
