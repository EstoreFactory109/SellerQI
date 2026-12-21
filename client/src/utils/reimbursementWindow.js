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

  const filter = reimbursementWindowFilter({ calendarMode, startDate, endDate, now });
  if (rawData.source === 'refunzo') return refunzoBreakdown(rawData, filter);
  const { picked, inWindow } = filter;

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

/**
 * Refunzo mode (`rawData.source === 'refunzo'`): the amounts are Refunzo's own findings, never more than Refunzo has.
 * Every category, shipments included, is counted by the day the claim happened (an item's `date`), inside the same
 * window as every other card; a claim with no day (lost inventory, a shipment whose name has no date) is an open
 * balance and counts in every window. Each block carries `days: { 'YYYY-MM-DD': [total, count, claimTotal] }` and
 * `open: [total, count, claimTotal]`, so the sums are exact even when the item list is cut at 5,000. Only claims
 * worth something count (claimTotal), as before.
 */
export const REFUNZO_CATEGORIES = [
  { key: 'shipment', label: 'shipment discrepancies', block: (r) => r?.feeProtector?.backendShipmentItems },
  { key: 'lost', label: 'lost inventory', block: (r) => r?.backendLostInventory },
  { key: 'damaged', label: 'damaged inventory', block: (r) => r?.backendDamagedInventory },
  { key: 'disposed', label: 'disposed inventory', block: (r) => r?.backendDisposedInventory },
  { key: 'missing', label: 'missing inventory', block: (r) => r?.backendMissingInventory },
  { key: 'underpaid', label: 'underpaid reimbursements', block: (r) => r?.backendUnderpaid },
];

/**
 * Claims money and count of one Refunzo block for [startDate, endDate]: the claims that happened on a day inside it, plus the open balances
 * (claims with no day: lost, a shipment whose name has no date), which count in every window.
 */
export function refunzoDaysTotal(block, startDate, endDate) {
  const open = Array.isArray(block?.open) ? block.open : [0, 0, 0];
  let amount = Number(open[2]) || 0;
  let count = Number(open[1]) || 0;
  for (const [day, v] of Object.entries(block?.days || {})) {
    if (day < startDate || day > endDate || !Array.isArray(v)) continue;
    amount += Number(v[2]) || 0;
    count += Number(v[1]) || 0;
  }
  return { amount: Math.round(amount * 100) / 100, count };
}

/** Refunzo mode: every category's estimated money over the last 12 months (365 days up to `now`), open balances included. */
export function refunzoTwelveMonths(rawData, now = new Date()) {
  if (!rawData) return 0;
  const start = localYmd(new Date(now.getTime() - 365 * DAY_MS));
  const end = localYmd(now);
  const sum = REFUNZO_CATEGORIES.reduce((s, c) => s + refunzoDaysTotal(c.block(rawData), start, end).amount, 0);
  return Math.round(sum * 100) / 100;
}

function refunzoBreakdown(rawData, { startDate, endDate }) {
  const parts = REFUNZO_CATEGORIES.map((c) => {
    const { amount, count } = refunzoDaysTotal(c.block(rawData), startDate, endDate);
    return { key: c.key, label: c.label, amount, count };
  });
  const total = Math.round(parts.reduce((sum, p) => sum + p.amount, 0) * 100) / 100;
  return { total, parts, source: 'refunzo', status: rawData?.refunzo?.status || 'ok' };
}

/** Where a seller connects or reconnects Amazon (forwards to eStore Factory's Amazon page under common login). */
export const AMAZON_CONNECTION_PATH = '/seller-central-checker/settings?tab=account-integration';

/** Refunzo mode, nothing to show yet: what to tell the seller, by `refunzo.status`. 'ok' needs no message. */
export const REIMBURSEMENT_PROMPTS = {
  not_connected: {
    short: 'Connect Amazon',
    long: 'Connect your Amazon account so we can find your reimbursements.',
    action: 'Connect Amazon',
  },
  reconnect: {
    short: 'Reconnect Amazon',
    long: 'Amazon stopped giving us access. Reconnect your Amazon account so we can keep finding your reimbursements.',
    action: 'Reconnect Amazon',
  },
  loading: {
    short: 'Still checking',
    long: 'We are still going through your Amazon reports for reimbursements. This usually takes a few hours after you connect.',
  },
  unavailable: {
    short: 'Not available now',
    long: 'Reimbursements could not be loaded right now. Please try again in a few minutes.',
  },
};
