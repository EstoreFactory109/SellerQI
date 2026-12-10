/**
 * Utility functions for date handling
 */

/**
 * Format an instant as an absolute UTC timestamp: "18/08/2026, 22:02:01 UTC".
 *
 * WHY THIS LIVES HERE. This exact formatter was hand-copied into three pages
 * (Tools/UserLogging, Admin/UserLogDetails, DemoSellerCentralChecker/DemoUserLogging). When the
 * pipeline-progress widget was added it used a RELATIVE label ("started 13h ago") instead, so the
 * same instant was shown two different ways side by side on one page and read as though the two
 * disagreed — they never did; measured across 60 production runs the underlying timestamps differ by
 * at most ~1 second. Sharing one formatter is what stops that recurring.
 *
 * Deliberately UTC, not local: these are server-side pipeline events, and operators comparing them
 * against logs or database queries need the server's clock, not the browser's.
 *
 * @param {string|Date} value
 * @returns {string} formatted timestamp, or 'N/A' when there is nothing to show
 */
export const formatUtcTimestamp = (value) => {
  if (!value) return 'N/A';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'N/A';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}, ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
};

/**
 * Compact "how long ago" label, e.g. "3m ago", "2h 14m ago".
 *
 * Meant to ACCOMPANY formatUtcTimestamp, not replace it: the absolute time is what can be compared
 * against other rows and against logs, while this answers "is this recent?" at a glance.
 *
 * @param {string|Date} value
 * @returns {string|null} null when there is nothing to show
 */
export const formatTimeAgo = (value) => {
  if (!value) return null;
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return null;
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m ago` : `${h}h ago`;
};

/**
 * Parse a date string (YYYY-MM-DD) to a Date object in LOCAL time.
 * 
 * This prevents timezone issues where new Date("2025-11-28") is parsed as UTC
 * and then shifts by a day when displayed in local time.
 * 
 * The issue: JavaScript's new Date("YYYY-MM-DD") interprets the string as UTC midnight,
 * but when displayed, it converts to local time, potentially shifting the date by a day
 * depending on the user's timezone.
 * 
 * @param {string|Date} dateString - Date string in YYYY-MM-DD format or Date object
 * @returns {Date} Date object in local timezone
 * 
 * @example
 * // Database has: "2025-11-28"
 * // Without parseLocalDate: new Date("2025-11-28") → Nov 27 or Nov 29 depending on timezone
 * // With parseLocalDate: parseLocalDate("2025-11-28") → Nov 28 (always correct)
 */
export const parseLocalDate = (dateString) => {
  if (!dateString) return new Date();
  
  // If it's already a Date object, return it
  if (dateString instanceof Date) return dateString;
  
  // Parse YYYY-MM-DD format manually to avoid UTC interpretation
  const parts = dateString.split('-');
  if (parts.length === 3) {
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1; // Months are 0-indexed in JS
    const day = parseInt(parts[2], 10);
    return new Date(year, month, day);
  }
  
  // Fallback: parse with time component to force local interpretation
  return new Date(dateString + 'T00:00:00');
};

/**
 * Format a date to YYYY-MM-DD string in local time
 * @param {Date} date - Date object to format
 * @returns {string} Date string in YYYY-MM-DD format
 */
export const formatDateToYYYYMMDD = (date) => {
  if (!date || !(date instanceof Date)) return '';
  
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Format a date to human-readable string
 * @param {string|Date} date - Date string or Date object
 * @param {object} options - Intl.DateTimeFormat options
 * @returns {string} Formatted date string
 */
export const formatDateDisplay = (date, options = { month: 'short', day: 'numeric', year: 'numeric' }) => {
  const dateObj = typeof date === 'string' ? parseLocalDate(date) : date;
  return dateObj.toLocaleDateString('en-US', options);
};


/**
 * The date range shown at the top of a page, e.g. "Nov 8, 2026 - Dec 7, 2026". One format for the top bar
 * and for page text that names the same window. `fallback` is used when the dates are not known.
 * @param {string} [startDate] - YYYY-MM-DD (a longer ISO string is cut to its date)
 * @param {string} [endDate] - YYYY-MM-DD
 * @param {string} [fallback]
 */
export const formatWindowLabel = (startDate, endDate, fallback = 'Last 30 Days') => {
  if (!startDate || !endDate) return fallback;
  return `${formatDateDisplay(String(startDate).slice(0, 10))} - ${formatDateDisplay(String(endDate).slice(0, 10))}`;
};

/**
 * A note for the default date range when its last day is earlier than yesterday: the data covers the days up
 * to the last data update, so the newest days are not in it yet. Without the note, a range that stops two days
 * back looks like missing data. Returns null when the range already reaches yesterday (or no end date is known).
 * @param {string} [endDate] - YYYY-MM-DD (a longer ISO string is cut to its date)
 * @param {Date} [now]
 * @returns {{ short: string, long: string } | null}
 */
export const dataThroughNote = (endDate, now = new Date()) => {
  if (!endDate) return null;
  const end = String(endDate).slice(0, 10);
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  if (end >= yesterday) return null;
  const day = formatDateDisplay(end, { month: 'short', day: 'numeric' });
  return {
    short: `Data through ${day}`,
    long: `Your data covers the days up to ${day}. The newest days are added at the next data update.`,
  };
};
