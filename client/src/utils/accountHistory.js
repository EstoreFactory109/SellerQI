/**
 * Account History helpers: how each weekly snapshot was counted, what changed between two
 * snapshots, and the wording for Amazon's health rating.
 */

/**
 * From 3 Dec 2026 a snapshot's issue total is the number of open tasks (the Tasks list). Before
 * that it came from the earlier per-check engine, which missed the newer checks (ads, inventory,
 * profitability), so totals on either side of the change are not comparable.
 * No snapshot was saved on 2 or 3 Dec, so this date splits the stored history cleanly.
 */
export const COUNT_CHANGE_DATE = '2026-12-03T00:00:00.000Z';
export const COUNT_VERSION_OPEN_TASKS = 2;

export const CATEGORY_LABELS = {
  ranking: 'Ranking',
  conversion: 'Conversion',
  inventory: 'Inventory',
  profitability: 'Profitability',
  sponsoredAds: 'Ads',
  account: 'Account',
};

/** True when the snapshot's issue total counts open tasks. */
export function countsOpenTasks(entry) {
  if (!entry) return false;
  if (entry.countVersion !== undefined && entry.countVersion !== null) {
    return Number(entry.countVersion) >= COUNT_VERSION_OPEN_TASKS;
  }
  // Saved by the sliced path with another kind of total: not comparable either way.
  if (entry.countVersion === null) return false;
  const t = new Date(entry.Date).getTime();
  return Number.isFinite(t) && t >= new Date(COUNT_CHANGE_DATE).getTime();
}

/**
 * Pure. Snapshots in date order (oldest first), as the API returns them. Returns the index of the
 * first snapshot counted the new way that follows one counted the old way, or -1.
 */
export function countingChangeIndex(entries) {
  const list = Array.isArray(entries) ? entries : [];
  for (let i = 1; i < list.length; i += 1) {
    if (countsOpenTasks(list[i]) && !countsOpenTasks(list[i - 1])) return i;
  }
  return -1;
}

/**
 * Pure. The index in `shown` (a date-range slice of the history, oldest first) of the snapshot where the
 * counting changed, found in the whole history. Found on the whole history so it is still marked when it is
 * the first snapshot in the range (no older one shown to compare with). -1 when it is not in `shown`.
 */
export function countingChangeIndexIn(shown, all) {
  const list = Array.isArray(shown) ? shown : [];
  const whole = [...(Array.isArray(all) && all.length ? all : list)].sort((a, b) => new Date(a.Date) - new Date(b.Date));
  const at = countingChangeIndex(whole);
  if (at < 0) return -1;
  const time = new Date(whole[at].Date).getTime();
  return list.findIndex((entry) => new Date(entry.Date).getTime() === time);
}

/** True when the two snapshots were counted the same way, so their difference means something. */
export function comparable(entry, previous) {
  return !!entry && !!previous && countsOpenTasks(entry) === countsOpenTasks(previous);
}

const hasBreakdown = (entry) => !!(entry && entry.byCategory && typeof entry.byCategory === "object");

/**
 * Pure. What a snapshot was made of and how it moved from the previous one.
 * @returns {{
 *   available: boolean,          // false: saved before breakdowns were recorded
 *   categories: Array<{key, label, count, change: number|null}>,
 *   types: Array<{key, label, category, count, change: number|null}>,
 *   compared: boolean,           // true when change figures are against the previous snapshot
 * }}
 */
export function snapshotDetails(entry, previous) {
  if (!hasBreakdown(entry)) return { available: false, categories: [], types: [], compared: false };
  const compared = hasBreakdown(previous) && comparable(entry, previous);
  const prevCats = compared ? previous.byCategory : {};

  const categories = Object.keys(CATEGORY_LABELS).map((key) => {
    const count = Number(entry.byCategory[key]) || 0;
    return {
      key,
      label: CATEGORY_LABELS[key],
      count,
      change: compared ? count - (Number(prevCats[key]) || 0) : null,
    };
  });

  // Only the top types are saved, so a type's previous count is known when the previous snapshot
  // listed it, or is 0 when that whole category had no open tasks. Otherwise it is left blank.
  const prevTypes = new Map(
    (compared && Array.isArray(previous.topTypes) ? previous.topTypes : [])
      .map((t) => [`${t.category}:${t.errorType}`, Number(t.count) || 0]),
  );
  const types = (Array.isArray(entry.topTypes) ? entry.topTypes : []).map((t) => {
    const key = `${t.category}:${t.errorType}`;
    const count = Number(t.count) || 0;
    let change = null;
    if (compared) {
      if (prevTypes.has(key)) change = count - prevTypes.get(key);
      else if ((Number(prevCats[t.category]) || 0) === 0) change = count;
    }
    return { key, label: t.label || t.errorType, category: CATEGORY_LABELS[t.category] || t.category, count, change };
  });

  return { available: true, categories, types, compared };
}

/** "+3" / "−2" / "no change". */
export function formatChange(n) {
  if (n === null || n === undefined) return '';
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return 'no change';
}

/**
 * Amazon's Account Health Rating buckets, as the app turns them into a percentage
 * (Services/Calculations/AccountHealth.js on the server).
 */
export const AHR_EXPLANATION =
  'This is Amazon’s own Account Health Rating (0–1000), not a score from your issues. '
  + 'We show the band it falls in: 800 and above = 100%, 200–799 = 80% (Healthy), '
  + '100–199 = 50% (At Risk), below 100 = 30% (Unhealthy). '
  + 'It only moves when Amazon’s rating crosses a band, so it can stay the same while your issue count changes.';

/** "80% · rating 336" or "80%" when the rating was not saved. */
export function ratingText(percentage, ahrScore) {
  const pct = `${Number(percentage) || 0}%`;
  const score = Number(ahrScore);
  return ahrScore !== undefined && ahrScore !== null && Number.isFinite(score) ? `${pct} · rating ${score}` : pct;
}
