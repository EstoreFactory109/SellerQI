import { BRAND } from '../../styles/tokens.js';

/**
 * How loud a "Fix now" should be. Red is for a big problem; anything smaller is amber (Bid Bison's BETA
 * amber), so a thin margin or a small loss does not read as an emergency.
 */
export const HUGE_LOSS = 100; // currency units lost on one product

export const isHugeLoss = (lossAmount) => lossAmount != null && Math.abs(Number(lossAmount)) >= HUGE_LOSS;

export const fixLook = (huge) => (huge
  ? { bg: BRAND.primary, fg: '#fff', bar: BRAND.primary, text: '#F2686C' }
  : { bg: BRAND.warning, fg: '#3F2E00', bar: BRAND.warning, text: BRAND.warning });
