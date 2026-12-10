import { getCurrencySymbolForCode } from './amazonAllowedCountries.js';
import { formatCurrencyWithLocale, NOT_AVAILABLE } from './currencyUtils.js';

/**
 * Money on the Review Requests page, in the same format as the rest of the app
 * ("$17.00", not "17.00 USD"). '—' when the amount is missing.
 * @param {number|string|null|undefined} amount
 * @param {string} [currencyCode] ISO code from Amazon, e.g. "USD"
 */
export function formatOrderMoney(amount, currencyCode) {
  if (amount === null || amount === undefined || amount === '') return NOT_AVAILABLE;
  const n = Number(amount);
  if (!Number.isFinite(n)) return NOT_AVAILABLE;
  return formatCurrencyWithLocale(n, currencyCode ? getCurrencySymbolForCode(currencyCode) : '$', 2);
}

/** The Items cell: the real count, or '—' until it is known (the server sends null). */
export function formatItemCount(itemCount) {
  return Number.isFinite(itemCount) ? String(itemCount) : NOT_AVAILABLE;
}

/**
 * The badge in "Can Request Review". A closed window says so ("Window closed") instead of
 * "Not eligible yet", which wrongly suggests the order will become eligible later.
 * @param {{eligibilityState?: string, canRequestReview?: boolean, windowClosed?: boolean}} order
 * @returns {{label: string, tone: 'good'|'neutral'}}
 */
export function eligibilityBadge(order) {
  const state = order?.eligibilityState || (order?.canRequestReview ? 'eligible' : 'ineligible');
  if (state === 'eligible') return { label: 'Can be sent', tone: 'good' };
  if (order?.windowClosed) return { label: 'Window closed', tone: 'neutral' };
  if (state === 'unchecked') return { label: 'Not checked yet', tone: 'neutral' };
  return { label: 'Not eligible yet', tone: 'neutral' };
}
