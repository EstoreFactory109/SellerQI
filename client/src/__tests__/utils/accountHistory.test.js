/**
 * Account History: the counting change on 3 Dec 2026, what one snapshot was made of compared with
 * the week before, and the wording for Amazon's health rating.
 */
import { describe, it, expect } from 'vitest';
import {
  countsOpenTasks,
  countingChangeIndex,
  countingChangeIndexIn,
  comparable,
  snapshotDetails,
  formatChange,
  ratingText,
} from '../../utils/accountHistory.js';

const old1 = { Date: '2026-11-24T10:00:00Z', TotalNumberOfIssues: 97 };
const old2 = { Date: '2026-12-01T21:00:00Z', TotalNumberOfIssues: 99 };
const new1 = { Date: '2026-12-07T19:13:00Z', TotalNumberOfIssues: 196 };
const new2 = {
  Date: '2026-12-14T19:00:00Z', TotalNumberOfIssues: 190, countVersion: 2,
  byCategory: { ranking: 50, conversion: 25, inventory: 34, profitability: 4, sponsoredAds: 75, account: 2 },
  topTypes: [
    { category: 'sponsoredAds', errorType: 'wasted_spend_keyword', label: 'Keywords spending money with zero sales', count: 49 },
    { category: 'ranking', errorType: 'backend_keywords_char_limit', label: 'Backend keywords over the limit', count: 10 },
    { category: 'conversion', errorType: 'no_video', label: 'No video', count: 5 },
  ],
};
const new3 = {
  Date: '2026-12-21T19:00:00Z', TotalNumberOfIssues: 180, countVersion: 2,
  byCategory: { ranking: 45, conversion: 25, inventory: 30, profitability: 0, sponsoredAds: 78, account: 2 },
  topTypes: [
    { category: 'sponsoredAds', errorType: 'wasted_spend_keyword', label: 'Keywords spending money with zero sales', count: 52 },
    { category: 'ranking', errorType: 'backend_keywords_char_limit', label: 'Backend keywords over the limit', count: 6 },
    { category: 'conversion', errorType: 'few_images', label: 'Too few images', count: 4 },
  ],
};

describe('how a snapshot was counted', () => {
  it('uses countVersion when saved, otherwise the date of the change', () => {
    expect(countsOpenTasks(old2)).toBe(false);
    expect(countsOpenTasks(new1)).toBe(true);
    expect(countsOpenTasks({ ...new1, countVersion: 1 })).toBe(false);
    expect(countsOpenTasks({ ...new1, countVersion: 0 })).toBe(false); // sliced path: not open tasks
    expect(countsOpenTasks({ ...new1, countVersion: null })).toBe(false);
    expect(countsOpenTasks(new2)).toBe(true);
  });

  it('finds the first snapshot counted the new way', () => {
    expect(countingChangeIndex([old1, old2, new1, new2])).toBe(2);
    expect(countingChangeIndex([new1, new2])).toBe(-1);
    expect(countingChangeIndex([old1, old2])).toBe(-1);
    expect(countingChangeIndex(undefined)).toBe(-1);
  });

  it('finds the change in the whole history, also when it opens the chosen range', () => {
    const all = [new2, old1, new1, old2]; // any order
    expect(countingChangeIndexIn([new1, new2], all)).toBe(0);
    expect(countingChangeIndexIn([old2, new1, new2], all)).toBe(1);
    expect(countingChangeIndexIn([new2, new3], all)).toBe(-1);
    expect(countingChangeIndexIn([old1, old2, new1], undefined)).toBe(2);
    expect(countingChangeIndexIn(undefined, all)).toBe(-1);
  });

  it('only snapshots counted the same way are comparable', () => {
    expect(comparable(new1, old2)).toBe(false);
    expect(comparable(old2, old1)).toBe(true);
    expect(comparable(new2, new1)).toBe(true);
    expect(comparable(new1, null)).toBe(false);
  });
});

describe('snapshotDetails', () => {
  it('a snapshot saved before breakdowns has none', () => {
    expect(snapshotDetails(new1, old2)).toEqual({ available: false, categories: [], types: [], compared: false });
  });

  it('shows counts without changes when the week before has no breakdown', () => {
    const d = snapshotDetails(new2, new1);
    expect(d.available).toBe(true);
    expect(d.compared).toBe(false);
    expect(d.categories.find((c) => c.key === 'sponsoredAds')).toEqual({ key: 'sponsoredAds', label: 'Ads', count: 75, change: null });
    expect(d.types.every((t) => t.change === null)).toBe(true);
  });

  it('shows what rose or fell from the week before', () => {
    const d = snapshotDetails(new3, new2);
    expect(d.compared).toBe(true);
    const cat = Object.fromEntries(d.categories.map((c) => [c.key, c.change]));
    expect(cat).toEqual({ ranking: -5, conversion: 0, inventory: -4, profitability: -4, sponsoredAds: 3, account: 0 });
    const types = Object.fromEntries(d.types.map((t) => [t.key, t.change]));
    expect(types['sponsoredAds:wasted_spend_keyword']).toBe(3);
    expect(types['ranking:backend_keywords_char_limit']).toBe(-4);
    // Not in last week's top list and its category had tasks: previous count unknown.
    expect(types['conversion:few_images']).toBeNull();
    expect(d.types[0]).toMatchObject({ label: 'Keywords spending money with zero sales', category: 'Ads', count: 52 });
  });

  it('a type in a category that had no open tasks last week is all new', () => {
    const prev = { ...new2, byCategory: { ...new2.byCategory, conversion: 0 }, topTypes: [] };
    const d = snapshotDetails(new3, prev);
    expect(d.types.find((t) => t.key === 'conversion:few_images').change).toBe(4);
  });
});

describe('wording', () => {
  it('formatChange', () => {
    expect(formatChange(3)).toBe('+3');
    expect(formatChange(-2)).toBe('−2');
    expect(formatChange(0)).toBe('no change');
    expect(formatChange(null)).toBe('');
  });

  it('ratingText shows Amazon\'s rating next to the band when it was saved', () => {
    expect(ratingText('80', 336)).toBe('80% · rating 336');
    expect(ratingText(80, undefined)).toBe('80%');
    expect(ratingText(80, null)).toBe('80%');
  });
});
