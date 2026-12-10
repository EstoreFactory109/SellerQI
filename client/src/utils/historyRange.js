/**
 * Account History snapshots that fall inside the date range picked in the top bar.
 *
 * `info` is the list of snapshots ({ Date, TotalNumberOfIssues, ... }). With no range (the picker was
 * never used) every snapshot is returned. Dates are compared by calendar day so a snapshot taken at
 * any hour on the first or last day of the range is kept.
 */
const dayKey = (v) => {
  if (!v) return null;
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? new Date(`${v.slice(0, 10)}T00:00:00`) : new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

export const rangeBounds = (startDate, endDate) => {
  const start = dayKey(startDate);
  const end = dayKey(endDate);
  return start != null && end != null ? { start, end } : null;
};

export const filterHistoryByRange = (info, startDate, endDate) => {
  const list = Array.isArray(info) ? info : [];
  const bounds = rangeBounds(startDate, endDate);
  if (!bounds) return list;
  return list.filter((item) => {
    const k = dayKey(item?.Date);
    return k != null && k >= bounds.start && k <= bounds.end;
  });
};
