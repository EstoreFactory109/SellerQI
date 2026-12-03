/**
 * Which open tasks make up the Dashboard's "Fees at Risk" figure.
 *
 *  - aged inventory surcharge: the long-term storage fee task of each product Amazon estimates a
 *    surcharge for (its amount is that product's estimate);
 *  - storage utilization surcharge: the account's storage-utilization task;
 *  - low-inventory fee: the low-inventory-fee task of each product paying it (counted, no dollar amount).
 *
 * Small amounts below the task threshold have no task, so they are returned separately and the page can
 * say so instead of leaving a gap between the card and the highlighted rows.
 */
import { openTasksOf } from './taskUrgency.js';

const norm = (v) => String(v ?? '').trim().toUpperCase();

/**
 * @param {Array} tasks all tasks
 * @param {Set|Array} completedIds ids done by the seller or resolved
 * @param {object|null} fees the /dashboard/fees-at-risk payload
 * @returns {{ matches: Map<string, {kind: 'aged'|'storage'|'lowFee', amount: number}>, taskAmount: number, noTaskAmount: number, total: number }}
 */
export function feesAtRiskTaskMatches(tasks, completedIds, fees) {
  const matches = new Map();
  const open = openTasksOf(Array.isArray(tasks) ? tasks : [], completedIds instanceof Set ? completedIds : new Set(completedIds || []));
  const agedByAsin = new Map((fees?.agedSurcharge?.items || []).map((i) => [norm(i.asin), Number(i.amount) || 0]));
  const lowFeeAsins = new Set((fees?.lowInventoryFee?.asins || []).map(norm));
  const storageAmount = Number(fees?.storageUtilization?.amount) || 0;

  let taskAmount = 0;
  for (const t of open) {
    if (t.errorType === 'long_term_storage_fees' && agedByAsin.has(norm(t.asin))) {
      const amount = agedByAsin.get(norm(t.asin));
      matches.set(t.taskId, { kind: 'aged', amount });
      taskAmount += amount;
    } else if (t.errorType === 'storage_utilization_risk' && storageAmount > 0) {
      matches.set(t.taskId, { kind: 'storage', amount: storageAmount });
      taskAmount += storageAmount;
    } else if (t.errorType === 'low_inventory_fee_risk' && lowFeeAsins.has(norm(t.asin))) {
      matches.set(t.taskId, { kind: 'lowFee', amount: 0 });
    }
  }
  const total = (Number(fees?.agedSurcharge?.amount) || 0) + storageAmount;
  const round = (n) => Math.round(n * 100) / 100;
  return { matches, taskAmount: round(taskAmount), noTaskAmount: round(Math.max(0, total - taskAmount)), total: round(total) };
}
