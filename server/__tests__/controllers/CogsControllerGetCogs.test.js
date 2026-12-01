/**
 * GET /api/cogs — the Dashboard's Gross Profit reads it.
 * Pinned: it reads only the user's sellerCentral id and the first marketplace's countryCode
 * (lean, no populate — the whole Seller document made it slow), asks CogsService for that
 * country, and answers exactly as before in every case.
 */
jest.mock('../../Services/Finance/CogsService', () => ({ getCogs: jest.fn() }));
jest.mock('../../models/user-auth/userModel', () => ({ findById: jest.fn() }));
jest.mock('../../models/user-auth/sellerCentralModel', () => ({ findById: jest.fn() }));

const CogsService = require('../../Services/Finance/CogsService');
const User = require('../../models/user-auth/userModel');
const Seller = require('../../models/user-auth/sellerCentralModel');
const { getCogs } = require('../../controllers/finance/CogsController');

const query = (value) => {
  const q = { select: jest.fn(() => q), lean: async () => value, populate: jest.fn(() => { throw new Error('populate is not used any more'); }) };
  return q;
};
const call = async () => {
  const res = { statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await getCogs({ userId: 'u1' }, res);
  return res;
};

beforeEach(() => { CogsService.getCogs.mockResolvedValue({ success: true, data: { cogsValues: { A1: 3 } } }); });

it('reads only what it needs and returns CogsService\'s answer for the first marketplace', async () => {
  const userQ = query({ _id: 'u1', sellerCentral: 's1' });
  const sellerQ = query({ _id: 's1', sellerAccount: [{ countryCode: 'UK' }, { countryCode: 'US' }] });
  User.findById.mockReturnValue(userQ);
  Seller.findById.mockReturnValue(sellerQ);
  const res = await call();
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ success: true, data: { cogsValues: { A1: 3 } } });
  expect(CogsService.getCogs).toHaveBeenCalledWith('u1', 'UK');
  expect(userQ.select).toHaveBeenCalledWith('sellerCentral');
  expect(sellerQ.select).toHaveBeenCalledWith('sellerAccount.countryCode');
});

it('defaults the country to US, as before', async () => {
  User.findById.mockReturnValue(query({ sellerCentral: 's1' }));
  Seller.findById.mockReturnValue(query({ sellerAccount: [{}] }));
  await call();
  expect(CogsService.getCogs).toHaveBeenCalledWith('u1', 'US');
});

it('keeps the same errors: no user / no seller link / missing seller doc, and no marketplaces', async () => {
  User.findById.mockReturnValue(query(null));
  expect((await call()).body).toEqual({ success: false, message: 'Seller account not found' });
  User.findById.mockReturnValue(query({ sellerCentral: null }));
  expect((await call()).body).toEqual({ success: false, message: 'Seller account not found' });
  User.findById.mockReturnValue(query({ sellerCentral: 's1' }));
  Seller.findById.mockReturnValue(query(null));
  expect((await call()).body).toEqual({ success: false, message: 'Seller account not found' });
  Seller.findById.mockReturnValue(query({ sellerAccount: [] }));
  const res = await call();
  expect(res.statusCode).toBe(400);
  expect(res.body).toEqual({ success: false, message: 'No seller marketplace found' });
});
