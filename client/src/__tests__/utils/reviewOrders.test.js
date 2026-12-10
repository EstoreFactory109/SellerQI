import { describe, it, expect } from 'vitest';
import { formatOrderMoney, formatItemCount, eligibilityBadge } from '../../utils/reviewOrders.js';

describe('formatOrderMoney', () => {
  it('uses the same format as the rest of the app', () => {
    expect(formatOrderMoney(17, 'USD')).toBe('$17.00');
    expect(formatOrderMoney(16.95, 'USD')).toBe('$16.95');
    expect(formatOrderMoney(1234.5, 'USD')).toBe('$1,234.50');
    expect(formatOrderMoney(20, 'GBP')).toBe('£20.00');
  });
  it('shows a dash when there is no amount, and keeps a real 0', () => {
    expect(formatOrderMoney(null, 'USD')).toBe('—');
    expect(formatOrderMoney(undefined)).toBe('—');
    expect(formatOrderMoney(0, 'USD')).toBe('$0.00');
  });
});

describe('formatItemCount', () => {
  it('shows the count, or a dash when it is not known yet', () => {
    expect(formatItemCount(3)).toBe('3');
    expect(formatItemCount(null)).toBe('—');
    expect(formatItemCount(undefined)).toBe('—');
  });
});

describe('eligibilityBadge', () => {
  it('says "Window closed" for a closed window, never "Not eligible yet"', () => {
    expect(eligibilityBadge({ eligibilityState: 'ineligible', windowClosed: true }).label).toBe('Window closed');
    expect(eligibilityBadge({ eligibilityState: 'unchecked', windowClosed: true }).label).toBe('Window closed');
  });
  it('keeps the other labels', () => {
    expect(eligibilityBadge({ eligibilityState: 'eligible' })).toEqual({ label: 'Can be sent', tone: 'good' });
    expect(eligibilityBadge({ eligibilityState: 'unchecked' }).label).toBe('Not checked yet');
    expect(eligibilityBadge({ eligibilityState: 'ineligible' }).label).toBe('Not eligible yet');
  });
});
