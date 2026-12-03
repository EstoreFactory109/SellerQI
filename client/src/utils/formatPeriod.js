/**
 * "3 Nov – 2 Dec" (same year) or "3 Nov 2025 – 2 Dec 2026" (different years) for two YYYY-MM-DD dates.
 * Returns '' when either date is missing or invalid, so callers can simply leave the period out.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year: Number(m[1]), month, day };
}

export function formatPeriod(startDate, endDate) {
  const s = parts(startDate);
  const e = parts(endDate);
  if (!s || !e) return '';
  const sameYear = s.year === e.year;
  const label = (p, withYear) => `${p.day} ${MONTHS[p.month - 1]}${withYear ? ` ${p.year}` : ''}`;
  return `${label(s, !sameYear)} – ${label(e, !sameYear)}`;
}
