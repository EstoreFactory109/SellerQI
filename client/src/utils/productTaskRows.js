/**
 * The issue rows on the Product Details page are the product's OPEN TASKS, the same list the Tasks
 * page and the sidebar badge count (utils/taskUrgency.js openTasksOf). They used to come from the
 * older per-check data, which is cached for an hour and has no ads, profitability or account issues.
 */
import { openTasksOf } from './taskUrgency.js';

const norm = (v) => String(v ?? '').trim().toUpperCase();

/** The open tasks of ONE product (ASIN compared trimmed and upper-case). */
export function openTasksForAsin(tasks, completedIds, asin) {
  const key = norm(asin);
  if (!key) return [];
  const completed = completedIds instanceof Set ? completedIds : new Set(completedIds || []);
  return openTasksOf((Array.isArray(tasks) ? tasks : []).filter((t) => norm(t?.asin) === key), completed);
}

const RANKING_ATTRIBUTE_BY_PREFIX = [
  ['titleresult_', 'title'],
  ['bulletpoints_', 'bulletpoints'],
  ['description_', 'description'],
  ['backend_keywords_', 'backend'],
];

/** Which listing attribute a ranking task is about (drives the "Fix it" editor). */
export function rankingAttributeKey(errorType) {
  const t = String(errorType || '');
  for (const [prefix, key] of RANKING_ATTRIBUTE_BY_PREFIX) if (t.startsWith(prefix)) return key;
  return 'title';
}

const humanize = (type) => String(type || '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().replace(/^./, (c) => c.toUpperCase());

/** "Title | Word Repetition: Your title repeats..." -> { heading, message } */
export function splitTaskError(error, errorType) {
  const text = String(error || '').trim();
  const i = text.indexOf(': ');
  if (i > 0 && i < 80) return { heading: text.slice(0, i), message: text.slice(i + 2) };
  return { heading: humanize(errorType), message: text };
}

const ATTRIBUTE_FIXED_KEY = { title: 'title', description: 'description', bulletpoints: 'bulletpoints', backend: 'generic_keyword' };

/**
 * @param {Array} tasks open tasks of one product
 * @param {{ sku?: string, title?: string, fixedAttributes?: object }} product
 * @returns {{ ranking: Array, conversion: Array, inventory: Array, profitability: Array, sponsoredAds: Array, account: Array }}
 */
export function buildProductTaskRows(tasks, { sku = '', title = 'N/A', fixedAttributes = {} } = {}) {
  const out = { ranking: [], conversion: [], inventory: [], profitability: [], sponsoredAds: [], account: [] };
  for (const t of Array.isArray(tasks) ? tasks : []) {
    const group = out[t?.errorCategory];
    if (!group) continue;
    const { heading, message } = splitTaskError(t.error, t.errorType);
    const row = { taskId: t.taskId, asin: t.asin, sku, title, issueHeading: heading, message, solution: t.solution || '', errorType: t.errorType };
    if (t.errorCategory === 'ranking') {
      row.attributeKey = rankingAttributeKey(t.errorType);
      row.isFixed = !!fixedAttributes?.[ATTRIBUTE_FIXED_KEY[row.attributeKey]]?.fixed;
    }
    group.push(row);
  }
  return out;
}
