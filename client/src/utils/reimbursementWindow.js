/**
 * "Money Amazon Owes You": which reimbursement items count for the Dashboard's date window.
 *
 * Default window  → the Dashboard's own window (the last data pull) when its dates are known and current,
 *                   else the last 30 days from now.
 * A picked range  → the items dated inside that range (7 / 14 days, custom).
 * Shipment discrepancies carry no usable date (one all-time total), so they are always all-time.
 * Refunds never returned are open cases, also counted whatever the window.
 * An item with no usable date counts, as before.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const pad2 = (n) => String(n).padStart(2, '0');
const localYmd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** The items' own day as YYYY-MM-DD, or null when it has none. */
const itemYmd = (value) => {
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : localYmd(d);
};

/** The original rule: dated within the 30 days before `now`. Undated items count. */
const withinLast30Days = (dateValue, now) => {
  if (!dateValue || dateValue === 'N/A' || dateValue === '') return true;
  const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);
  const mmYyyy = String(dateValue).match(/^(\d{1,2})\/(\d{4})$/);
  if (mmYyyy) {
    const month = parseInt(mmYyyy[1], 10);
    const year = parseInt(mmYyyy[2], 10);
    return new Date(year, month, 0) >= thirtyDaysAgo && new Date(year, month - 1, 1) <= now;
  }
  const itemDate = new Date(dateValue);
  if (Number.isNaN(itemDate.getTime())) return true;
  return itemDate >= thirtyDaysAgo && itemDate <= now;
};

/** Dated inside [startDate, endDate] (YYYY-MM-DD, inclusive). Undated items count. */
const withinRange = (dateValue, startDate, endDate) => {
  if (!dateValue || dateValue === 'N/A' || dateValue === '') return true;
  const mmYyyy = String(dateValue).match(/^(\d{1,2})\/(\d{4})$/);
  if (mmYyyy) {
    // A month-only date: counts when any day of that month falls in the range.
    const month = parseInt(mmYyyy[1], 10);
    const year = parseInt(mmYyyy[2], 10);
    const first = `${year}-${pad2(month)}-01`;
    const last = `${year}-${pad2(month)}-${pad2(new Date(year, month, 0).getDate())}`;
    return last >= startDate && first <= endDate;
  }
  const ymd = itemYmd(dateValue);
  if (!ymd) return true;
  return ymd >= startDate && ymd <= endDate;
};

/**
 * @param {object} rawData  state.reimbursement.summary.rawData
 * @param {{ calendarMode?: string, startDate?: string|null, endDate?: string|null, now?: Date }} [window]
 * @returns {{ total: number, parts: { label: string, amount: number }[] }}
 */
/**
 * A Dashboard window is "current" when its last day is within this many days of today. Amazon's data
 * arrives a day or two late, so a healthy account's window ends 1-2 days ago. An account whose data stopped
 * syncing has a window that ended months ago; counting items over THAT window would swap its claims for months-old
 * ones, so it keeps the last-30-days rule. (Mirrored in server MarketplaceComparisonService.)
 */
export const CURRENT_WINDOW_MAX_AGE_DAYS = 3;

const isCurrentWindow = (endYmd, now) => endYmd >= localYmd(new Date(now.getTime() - CURRENT_WINDOW_MAX_AGE_DAYS * DAY_MS));

/**
 * The window rule as a function: `inWindow(dateValue)`, whether a range was picked, and the dates counted (for
 * the label). One rule for the Dashboard card, the Reimbursement page and (mirrored on the server) the
 * all-marketplaces tile.
 *
 * - A picked range (7 / 14 days, custom): the items dated inside it, whatever its age.
 * - Otherwise the Dashboard's own window (the last data pull) when its dates are known and current, so the dates
 *   shown at the top of the page are the dates counted.
 * - Otherwise (dates not known, or the data pull is old): the last 30 days from `now`, as before, and those
 *   dates are the ones reported.
 */
export function reimbursementWindowFilter({ calendarMode = 'default', startDate = null, endDate = null, now = new Date() } = {}) {
  const hasDates = Boolean(startDate && endDate);
  const picked = (calendarMode || 'default') !== 'default' && hasDates;
  const start = hasDates ? String(startDate).slice(0, 10) : null;
  const end = hasDates ? String(endDate).slice(0, 10) : null;
  if (hasDates && (picked || isCurrentWindow(end, now))) {
    return { picked, inWindow: (value) => withinRange(value, start, end), startDate: start, endDate: end };
  }
  return {
    picked: false,
    inWindow: (value) => withinLast30Days(value, now),
    startDate: localYmd(new Date(now.getTime() - 30 * DAY_MS)),
    endDate: localYmd(now),
  };
}

/**
 * @param {object} rawData  state.reimbursement.summary.rawData
 * @param {{ calendarMode?: string, startDate?: string|null, endDate?: string|null, now?: Date }} [window]
 * @returns {{ total: number, parts: { label: string, amount: number }[] }}
 */
export function computeReimbursementBreakdown(rawData, { calendarMode = 'default', startDate = null, endDate = null, now = new Date() } = {}) {
  if (!rawData) return { total: 0, parts: [] };

  const { picked, inWindow } = reimbursementWindowFilter({ calendarMode, startDate, endDate, now });

  // Shipment discrepancies: one all-time total, no dates to filter by.
  const shipmentTotal = rawData?.feeProtector?.backendShipmentItems?.totalExpectedAmount || 0;

  const sumInWindow = (items) => (items || [])
    .filter((item) => inWindow(item.date) && (item.expectedAmount || 0) > 0)
    .reduce((sum, item) => sum + (item.expectedAmount || 0), 0);

  const lostTotal = sumInWindow(rawData?.backendLostInventory?.data);
  const damagedTotal = sumInWindow(rawData?.backendDamagedInventory?.data);
  const disposedTotal = sumInWindow(rawData?.backendDisposedInventory?.data);
  // Refunds where the item never came back: open cases (the same ones the Dashboard's tasks show),
  // counted in every window like shipments.
  const refundsTotal = rawData?.refundsNotReturned?.totalExpectedAmount || 0;

  return {
    total: shipmentTotal + lostTotal + damagedTotal + disposedTotal + refundsTotal,
    parts: [
      { label: picked ? 'shipment discrepancies (all time)' : 'shipment discrepancies', amount: shipmentTotal },
      { label: 'lost inventory', amount: lostTotal },
      { label: 'damaged inventory', amount: damagedTotal },
      { label: 'disposed inventory', amount: disposedTotal },
      { label: 'refunds never returned', amount: refundsTotal },
    ],
  };
}
