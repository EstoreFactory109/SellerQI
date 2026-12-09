/**
 * Weekly Account History snapshots save what they were made of (open tasks per category and the
 * most common issue types) and Amazon's rating, so the history page can explain a change.
 */
jest.mock('../../../utils/Logger.js', () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }));
jest.mock('../../../config/dbConn.js', () => jest.fn(async () => {}));

let mockStored = null;
const mockSaved = [];
jest.mock('../../../models/user-auth/AccountHistory.js', () => ({
  findOne: async () => mockStored,
  create: async (doc) => { mockSaved.push(doc); return doc; },
}));

const mockBreakdown = jest.fn();
jest.mock('../../../Services/History/snapshotBreakdown.js', () => {
  const actual = jest.requireActual('../../../Services/History/snapshotBreakdown.js');
  return { ...actual, loadSnapshotBreakdown: (...a) => mockBreakdown(...a) };
});

const { breakdownFromRows } = require('../../../Services/History/snapshotBreakdown.js');
const { addAccountHistory, COUNT_VERSION_OPEN_TASKS } = require('../../../Services/History/addAccountHistory.js');
const { calculateAccountHealthPercentage } = require('../../../Services/Calculations/AccountHealth.js');

const UID = '507f1f77bcf86cd799439011';

describe('breakdownFromRows', () => {
  it('sums open tasks per category and merges types that normalise to the same one', () => {
    const rows = [
      { _id: { category: 'sponsoredAds', errorType: 'wasted_spend_keyword' }, count: 45 },
      { _id: { category: 'inventory', errorType: 'replenishment_needed_A' }, count: 3 },
      { _id: { category: 'inventory', errorType: 'replenishment_needed_B' }, count: 4 },
      { _id: { category: 'ranking', errorType: 'title_length' }, count: 2 },
      { _id: { category: 'not_a_category', errorType: 'x' }, count: 9 },
    ];
    const out = breakdownFromRows(rows, {
      normalize: (t) => (t.startsWith('replenishment_needed') ? 'replenishment_needed' : t),
      label: (c, t) => `${c}/${t}`,
    });
    expect(out.byCategory).toEqual({ ranking: 2, conversion: 0, inventory: 7, profitability: 0, sponsoredAds: 45, account: 0 });
    expect(out.topTypes[0]).toEqual({ category: 'sponsoredAds', errorType: 'wasted_spend_keyword', label: 'sponsoredAds/wasted_spend_keyword', count: 45 });
    expect(out.topTypes[1]).toMatchObject({ category: 'inventory', errorType: 'replenishment_needed', count: 7 });
    expect(out.topTypes).toHaveLength(3);
  });

  it('keeps only the top types', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ _id: { category: 'ranking', errorType: `t${i}` }, count: i + 1 }));
    const out = breakdownFromRows(rows, { limit: 5 });
    expect(out.topTypes.map((t) => t.count)).toEqual([20, 19, 18, 17, 16]);
    expect(out.byCategory.ranking).toBe(210);
  });
});

describe('addAccountHistory saves the breakdown and the rating', () => {
  beforeEach(() => { mockSaved.length = 0; mockStored = null; mockBreakdown.mockReset(); });

  it('a new snapshot carries countVersion, ahrScore and the breakdown', async () => {
    mockBreakdown.mockResolvedValue({ byCategory: { ranking: 1 }, topTypes: [{ category: 'ranking', errorType: 'a', label: 'A', count: 1 }] });
    await addAccountHistory(UID, 'US', 'NA', 80, 40, 32, 196, 52, { ahrScore: 336 });
    const entry = mockSaved[0].accountHistory[0];
    expect(entry).toMatchObject({
      HealthScore: '80', TotalNumberOfIssues: 196, countVersion: COUNT_VERSION_OPEN_TASKS, ahrScore: 336,
      byCategory: { ranking: 1 },
    });
    expect(entry.topTypes).toHaveLength(1);
  });

  it('still saves the totals when the breakdown cannot be read', async () => {
    mockBreakdown.mockResolvedValue(null);
    await addAccountHistory(UID, 'US', 'NA', 80, 40, 32, 196, 52);
    const entry = mockSaved[0].accountHistory[0];
    expect(entry.TotalNumberOfIssues).toBe(196);
    expect(entry.byCategory).toBeUndefined();
    expect(entry.ahrScore).toBeUndefined();
  });

  it('a total that is not open tasks is saved as version 0, with no breakdown', async () => {
    await addAccountHistory(UID, 'US', 'NA', 80, 40, 32, 7, 52, { countVersion: 0 });
    const entry = mockSaved[0].accountHistory[0];
    expect(entry.countVersion).toBe(0);
    expect(entry.byCategory).toBeUndefined();
    expect(mockBreakdown).not.toHaveBeenCalled();
  });

  it('does not read the breakdown when the week already has a snapshot', async () => {
    const save = jest.fn();
    mockStored = { accountHistory: [{ Date: new Date(), expireDate: new Date(Date.now() + 86400000) }], save };
    await addAccountHistory(UID, 'US', 'NA', 80, 40, 32, 196, 52, { ahrScore: 336 });
    expect(mockBreakdown).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('adds the weekly snapshot with the breakdown once the last one has expired', async () => {
    mockBreakdown.mockResolvedValue({ byCategory: { account: 2 }, topTypes: [] });
    const save = jest.fn();
    mockStored = { accountHistory: [{ Date: new Date(0), expireDate: new Date(1000) }], save };
    await addAccountHistory(UID, 'US', 'NA', 80, 40, 32, 196, 52, { ahrScore: 200 });
    expect(save).toHaveBeenCalled();
    expect(mockStored.accountHistory[1]).toMatchObject({ ahrScore: 200, byCategory: { account: 2 }, countVersion: 2 });
  });
});

describe('calculateAccountHealthPercentage returns Amazon\'s rating with the band', () => {
  it('includes ahrScore', () => {
    expect(calculateAccountHealthPercentage({ ahrScore: 336 })).toEqual({ status: 'Healthy', Percentage: 80, ahrScore: 336 });
  });
});
