import { describe, it, expect } from 'vitest';
import { formatPeriod } from '../../utils/formatPeriod.js';

describe('formatPeriod', () => {
  it('same year: day and month only', () => {
    expect(formatPeriod('2026-11-03', '2026-12-02')).toBe('3 Nov – 2 Dec');
  });
  it('different years: shows the years', () => {
    expect(formatPeriod('2025-12-20', '2026-01-18')).toBe('20 Dec 2025 – 18 Jan 2026');
  });
  it('accepts full ISO timestamps', () => {
    expect(formatPeriod('2026-11-03T00:00:00.000Z', '2026-12-02T23:59:59Z')).toBe('3 Nov – 2 Dec');
  });
  it('is empty when a date is missing or invalid', () => {
    expect(formatPeriod(null, '2026-12-02')).toBe('');
    expect(formatPeriod('2026-13-40', '2026-12-02')).toBe('');
    expect(formatPeriod(undefined, undefined)).toBe('');
  });
});
