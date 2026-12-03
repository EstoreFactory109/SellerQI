import { describe, it, expect } from 'vitest';
import { openTasksForAsin, buildProductTaskRows, rankingAttributeKey, splitTaskError } from '../../utils/productTaskRows.js';

const T = (o) => ({ taskId: `t${Math.random()}`, asin: 'B0AAA', status: 'pending', errorCategory: 'ranking', errorType: 'titleresult_too_short', error: 'Title | Character Limit: too short', solution: 'Make it longer', ...o });

describe('openTasksForAsin', () => {
  const tasks = [T({ taskId: 'a' }), T({ taskId: 'b', asin: ' b0aaa ' }), T({ taskId: 'c', asin: 'B0BBB' }), T({ taskId: 'r', status: 'resolved' }), T({ taskId: 'd' })];
  it('returns the open tasks of that product only, ignoring ASIN case and spaces', () => {
    expect(openTasksForAsin(tasks, ['d'], 'B0AAA').map((t) => t.taskId)).toEqual(['a', 'b']);
  });
  it('excludes resolved ones and tasks the seller just completed', () => {
    expect(openTasksForAsin(tasks, new Set(['a', 'b', 'd']), 'b0aaa')).toEqual([]);
  });
  it('is empty without an ASIN or tasks', () => {
    expect(openTasksForAsin(tasks, [], '')).toEqual([]);
    expect(openTasksForAsin(undefined, [], 'B0AAA')).toEqual([]);
  });
});

describe('splitTaskError', () => {
  it('splits the heading from the message', () => {
    expect(splitTaskError('Title | Word Repetition: repeats game', 'x')).toEqual({ heading: 'Title | Word Repetition', message: 'repeats game' });
  });
  it('falls back to the humanised type when there is no heading', () => {
    expect(splitTaskError('plain text', 'weeks_of_cover')).toEqual({ heading: 'Weeks of cover', message: 'plain text' });
  });
});

describe('buildProductTaskRows', () => {
  it('groups tasks by category and keeps ads, profitability and account tasks', () => {
    const rows = buildProductTaskRows([
      T({ errorCategory: 'ranking' }), T({ errorCategory: 'conversion', errorType: 'missing_video', error: 'Video | Missing: no video' }),
      T({ errorCategory: 'inventory', errorType: 'weeks_of_cover' }), T({ errorCategory: 'profitability', errorType: 'low_margin' }),
      T({ errorCategory: 'sponsoredAds', errorType: 'product_acos_above_breakeven' }), T({ errorCategory: 'account', errorType: 'PolicyViolations' }),
    ], { sku: 'S1', title: 'Widget' });
    expect(Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length]))).toEqual({ ranking: 1, conversion: 1, inventory: 1, profitability: 1, sponsoredAds: 1, account: 1 });
    expect(rows.conversion[0]).toMatchObject({ issueHeading: 'Video | Missing', message: 'no video', sku: 'S1', title: 'Widget' });
  });
  it('gives ranking rows the attribute and applied state the Fix it editor needs', () => {
    const rows = buildProductTaskRows([T({ errorType: 'backend_keywords_char_limit' }), T({ errorType: 'titleresult_too_short' })], { fixedAttributes: { generic_keyword: { fixed: true } } });
    expect(rows.ranking.map((r) => [r.attributeKey, r.isFixed])).toEqual([['backend', true], ['title', false]]);
  });
  it('maps every ranking prefix', () => {
    expect(['titleresult_x', 'bulletpoints_x', 'description_x', 'backend_keywords_x', 'listing_errors'].map(rankingAttributeKey)).toEqual(['title', 'bulletpoints', 'description', 'backend', 'title']);
  });
});
