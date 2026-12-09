/**
 * Wrong addresses and nameless products: what counts as an ASIN, and what a row shows when it has no title.
 */
import { describe, it, expect } from 'vitest';
import { isAsin } from '../../utils/asin.js';
import { displayProductName, isPlaceholderName, missingTitleLabel } from '../../utils/productName.js';

describe('isAsin', () => {
  it('accepts a 10-character ASIN in any case', () => {
    expect(isAsin('B0DG2CXKNZ')).toBe(true);
    expect(isAsin('b0dkjpzq5k')).toBe(true);
    expect(isAsin(' B0DG2CXKNZ ')).toBe(true);
    expect(isAsin('0123456789')).toBe(true);
  });

  it('rejects page names and other ids', () => {
    expect(isAsin('reimbursement')).toBe(false); // 13 letters
    expect(isAsin('REIMBURSEMENT')).toBe(false);
    expect(isAsin('tasks')).toBe(false);
    expect(isAsin('B0DG2CXKN')).toBe(false); // 9
    expect(isAsin('B0DG2CXKNZ1')).toBe(false); // 11
    expect(isAsin('B0DG-CXKNZ')).toBe(false);
    expect(isAsin('')).toBe(false);
    expect(isAsin(undefined)).toBe(false);
  });
});

describe('product names', () => {
  it('shows the real title', () => {
    expect(displayProductName('Christian Card Games Bundle', 'B0DG2CXKNZ')).toBe('Christian Card Games Bundle');
    expect(displayProductName('  Blue mug  ', 'A1')).toBe('Blue mug');
  });

  it('says the title is missing instead of inventing a name', () => {
    expect(displayProductName(null, 'B0DG2CXKNZ')).toBe('Title missing (B0DG2CXKNZ)');
    expect(displayProductName('   ', 'B0DKJPZQ5K')).toBe('Title missing (B0DKJPZQ5K)');
    expect(displayProductName(undefined, undefined)).toBe('Title missing');
    expect(missingTitleLabel('X')).toBe('Title missing (X)');
  });

  it('recognises placeholders so a later real name can replace them', () => {
    expect(isPlaceholderName('Title missing (B0DG2CXKNZ)')).toBe(true);
    expect(isPlaceholderName('Product B0DG2CXKNZ')).toBe(true);
    expect(isPlaceholderName('')).toBe(true);
    expect(isPlaceholderName(null)).toBe(true);
    expect(isPlaceholderName('Product Launch Planner')).toBe(false);
    expect(isPlaceholderName('Christian Card Games Bundle')).toBe(false);
  });
});
