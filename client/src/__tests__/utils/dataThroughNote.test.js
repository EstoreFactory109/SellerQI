import { describe, it, expect } from 'vitest';
import { dataThroughNote } from '../../utils/dateUtils.js';

const at = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0); // midday local, clear of any timezone edge

describe('dataThroughNote', () => {
  it('7 Dec, range ends 5 Dec: names the last day (the report: "Last 30 days" ending two days back)', () => {
    const n = dataThroughNote('2026-12-05', at(2026, 12, 7));
    expect(n.short).toBe('Data through Dec 5');
    expect(n.long).toContain('up to Dec 5');
  });
  it('one day back (ends yesterday) or later: no note', () => {
    expect(dataThroughNote('2026-12-06', at(2026, 12, 7))).toBeNull();
    expect(dataThroughNote('2026-12-07', at(2026, 12, 7))).toBeNull();
  });
  it('no end date known: no note', () => {
    expect(dataThroughNote(null, at(2026, 12, 7))).toBeNull();
    expect(dataThroughNote('', at(2026, 12, 7))).toBeNull();
  });
  it('accepts a full ISO string and crosses a month boundary', () => {
    expect(dataThroughNote('2026-11-29T00:00:00.000Z', at(2026, 12, 2)).short).toBe('Data through Nov 29');
  });
});
