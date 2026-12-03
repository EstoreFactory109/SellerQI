import { describe, it, expect } from 'vitest';
import { healthDataMissing, healthWord, healthSummary } from '../../utils/healthLabels.js';

describe('health labels', () => {
  it('one word and one sentence per level', () => {
    expect([healthWord('good'), healthWord('watch'), healthWord('fix')]).toEqual(['healthy', 'fair', 'at risk']);
    expect(healthSummary('watch')).toMatch(/^Fair/);
    expect(healthSummary('fix')).toMatch(/^At risk/);
  });
  it('"Data Not Found" (0%) is no data, not "struggling"', () => {
    expect(healthDataMissing('Data Not Found', 0)).toBe(true);
    expect(healthWord('fix', true)).toBe('not available yet');
    expect(healthSummary('fix', true)).toMatch(/No account health data/);
  });
  it('a real low score is not "missing"', () => {
    expect(healthDataMissing('At Risk', 30)).toBe(false);
    expect(healthDataMissing('Healthy', 100)).toBe(false);
  });
});
