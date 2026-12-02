/**
 * The latest day the Calendar lets you pick (and the day "Last 7 / 14 days" count back from): the
 * last day we have data for — NOT the end of whatever range is applied right now.
 *
 * The Calendar used to take this from the applied range's end date. After picking, say, 1–10 Nov the
 * limit became 10 Nov, so the range could never be extended or re-picked past it, and "Last 7 days"
 * counted back from 10 Nov instead of the latest data.
 *
 * Priority:
 *   1. the default window's end (phase 1 of the Dashboard / the profitability page's default window)
 *   2. the applied end date, when the applied range IS the default one
 *   3. yesterday (nothing is ever settled for today)
 * The applied end date is always selectable (it was valid when applied), so the limit never falls
 * below it.
 *
 * @param {object} args
 * @param {string|null} [args.defaultEndDate]  default window's end (YYYY-MM-DD)
 * @param {string|null} [args.appliedEndDate]  end of the range applied now
 * @param {string}      [args.calendarMode]    mode of the applied range
 * @param {Date}        [args.today]
 * @returns {string} YYYY-MM-DD
 */
const ymd = (v) => (v && String(v).length >= 10 ? String(v).slice(0, 10) : null);
const pad2 = (n) => String(n).padStart(2, '0');
const toYmd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

export function resolveLatestSelectableDate({ defaultEndDate = null, appliedEndDate = null, calendarMode = 'default', today = new Date() } = {}) {
  const applied = ymd(appliedEndDate);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  let latest = ymd(defaultEndDate)
    || ((calendarMode || 'default') === 'default' ? applied : null)
    || toYmd(yesterday);
  if (applied && applied > latest) latest = applied;
  return latest;
}
