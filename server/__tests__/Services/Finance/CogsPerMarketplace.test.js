/**
 * Costs belong to ONE marketplace ({ userId, country, region }); documents written before that
 * (keyed by a currency-style countryCode) are adopted by the marketplace they belong to — never by
 * another marketplace that merely shares the currency.
 */
const docs = [];
const matches = (d, q) => Object.entries(q).every(([k, v]) => {
  if (k === '$and') return v.every((c) => matches(d, c));
  if (k === '$or') return v.some((c) => matches(d, c));
  if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(d[k]);
  if (v && typeof v === 'object' && '$exists' in v) return v.$exists ? d[k] !== undefined : d[k] === undefined;
  if (v === null) return d[k] === null || d[k] === undefined;
  return d[k] === v;
});

jest.mock('../../../models/finance/CogsModel', () => {
  function Cogs(init) {
    Object.assign(this, { _id: Math.random(), cogsEntries: [], ...init });
    this.save = async () => { if (!docs.includes(this)) docs.push(this); return this; };
  }
  Cogs.findOne = async (q) => docs.find((d) => matches(d, q)) || null;
  Cogs.deleteOne = async ({ _id }) => { const i = docs.findIndex((d) => d._id === _id); if (i >= 0) docs.splice(i, 1); };
  return Cogs;
});
jest.mock('../../../utils/Logger', () => ({ info: () => {}, warn: () => {}, error: () => {} }));

const CogsService = require('../../../Services/Finance/CogsService.js');

const legacy = (over) => {
  const d = { _id: Math.random(), userId: 'u1', cogsEntries: [{ asin: 'B1', cogs: 5 }], save: async () => d, ...over };
  docs.push(d);
  return d;
};

beforeEach(() => { docs.length = 0; });

describe('costs per marketplace', () => {
  it('two marketplaces keep separate costs for the same ASIN', async () => {
    await CogsService.upsertCogs('u1', { country: 'US', region: 'NA' }, 'B1', 'S1', 4);
    await CogsService.upsertCogs('u1', { country: 'UK', region: 'EU' }, 'B1', 'S1', 3);
    expect((await CogsService.getCogsForMarketplace('u1', 'US', 'NA')).data.cogsValues).toEqual({ B1: 4 });
    expect((await CogsService.getCogsForMarketplace('u1', 'UK', 'EU')).data.cogsValues).toEqual({ B1: 3 });
    expect(docs).toHaveLength(2);
  });

  it('new documents are keyed by the marketplace country', async () => {
    await CogsService.upsertCogs('u1', { country: 'DE', region: 'EU' }, 'B1', null, 2);
    expect(docs[0]).toMatchObject({ country: 'DE', region: 'EU', countryCode: 'DE' });
  });

  it('a legacy document keyed by the currency is adopted by its own marketplace', async () => {
    const old = legacy({ countryCode: 'USD', country: null, region: null });
    const got = await CogsService.getCogsForMarketplace('u1', 'US', 'NA');
    expect(got.data.cogsValues).toEqual({ B1: 5 });
    await CogsService.bulkUpdateCogs('u1', { country: 'US', region: 'NA' }, { B2: 7 });
    expect(docs).toHaveLength(1);
    expect(old).toMatchObject({ country: 'US', region: 'NA', countryCode: 'US' });
    expect(old.cogsEntries.map((e) => e.asin).sort()).toEqual(['B1', 'B2']);
  });

  it('a euro marketplace does not take another euro marketplace\'s costs', async () => {
    legacy({ countryCode: 'EUR', country: 'DE', region: 'EU' });
    const fr = await CogsService.getCogsForMarketplace('u1', 'FR', 'EU');
    expect(fr.data.cogsValues).toEqual({});
    expect((await CogsService.getCogsForMarketplace('u1', 'DE', 'EU')).data.cogsValues).toEqual({ B1: 5 });
  });

  it('ignores negative and non-numeric values in a bulk update', async () => {
    await CogsService.bulkUpdateCogs('u1', { country: 'US', region: 'NA' }, { A: 2, B: -1, C: 'x' });
    expect((await CogsService.getCogsForMarketplace('u1', 'US', 'NA')).data.cogsValues).toEqual({ A: 2 });
  });

  it('deleting one ASIN or all costs only touches that marketplace', async () => {
    await CogsService.upsertCogs('u1', { country: 'US', region: 'NA' }, 'B1', null, 4);
    await CogsService.upsertCogs('u1', { country: 'UK', region: 'EU' }, 'B1', null, 3);
    await CogsService.deleteCogs('u1', { country: 'US', region: 'NA' }, 'B1');
    expect((await CogsService.getCogsForMarketplace('u1', 'US', 'NA')).data.cogsValues).toEqual({});
    expect((await CogsService.getCogsForMarketplace('u1', 'UK', 'EU')).data.cogsValues).toEqual({ B1: 3 });
    await CogsService.deleteAllCogs('u1', { country: 'UK', region: 'EU' });
    expect((await CogsService.getCogsForMarketplace('u1', 'UK', 'EU')).data.cogsValues).toEqual({});
  });

  it('no marketplace means no costs, not another marketplace\'s', async () => {
    await CogsService.upsertCogs('u1', { country: 'US', region: 'NA' }, 'B1', null, 4);
    expect((await CogsService.getCogsForMarketplace('u1', undefined, undefined)).data.cogsValues).toEqual({});
  });
});
