import { describe, it, expect } from 'vitest';
import { resolveLatestSelectableDate } from '../../utils/calendarBounds.js';

const TODAY = new Date(2026, 11, 2); // 2 Dec 2026

describe('resolveLatestSelectableDate', () => {
  it('is the default window end, even when a shorter range is applied', () => {
    expect(resolveLatestSelectableDate({ defaultEndDate: '2026-11-30', appliedEndDate: '2026-11-10', calendarMode: 'custom', today: TODAY })).toBe('2026-11-30');
  });
  it('without a default end it uses the applied end only when that range is the default one', () => {
    expect(resolveLatestSelectableDate({ appliedEndDate: '2026-11-30', calendarMode: 'default', today: TODAY })).toBe('2026-11-30');
    expect(resolveLatestSelectableDate({ appliedEndDate: '2026-11-10', calendarMode: 'custom', today: TODAY })).toBe('2026-12-01');
  });
  it('falls back to yesterday', () => {
    expect(resolveLatestSelectableDate({ today: TODAY })).toBe('2026-12-01');
  });
  it('never falls below the applied end', () => {
    expect(resolveLatestSelectableDate({ defaultEndDate: '2026-11-20', appliedEndDate: '2026-11-25', calendarMode: 'custom', today: TODAY })).toBe('2026-11-25');
  });
  it('accepts ISO timestamps', () => {
    expect(resolveLatestSelectableDate({ defaultEndDate: '2026-11-30T00:00:00.000Z', today: TODAY })).toBe('2026-11-30');
  });
});
