/**
 * Account Health wording, in ONE place. The Dashboard banner and the Account Health card used to
 * word the same status differently ("at risk" vs "Fair", "struggling" vs "At risk"), and a
 * "Data Not Found" 0% read as "struggling".
 *
 * Status levels: 'good' | 'watch' | 'fix' (the StatusPill levels the Dashboard already uses).
 */

/** True when Amazon's health data has not arrived yet (the server sends status "Data Not Found", 0%). */
export function healthDataMissing(statusRaw, percentage) {
  const s = String(statusRaw || '').trim().toLowerCase();
  return s === 'data not found' || (!Number(percentage) && (s === '' || s === 'poor' || s === 'unknown'));
}

/** Short word used in the Dashboard banner sentence: "Your account is <word> (80%)". */
export function healthWord(level, missing = false) {
  if (missing) return 'not available yet';
  return level === 'good' ? 'healthy' : level === 'watch' ? 'fair' : 'at risk';
}

/** One-line summary used on the Account Health card and in the export. */
export function healthSummary(level, missing = false) {
  if (missing) return 'No account health data yet - it appears after the first sync.';
  return level === 'good'
    ? 'Healthy — a few things need attention.'
    : level === 'watch'
      ? 'Fair — several things need attention.'
      : 'At risk — action needed soon.';
}
