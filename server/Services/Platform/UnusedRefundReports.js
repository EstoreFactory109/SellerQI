/**
 * SellerQI's own refund downloads that nothing reads any more (ESF_SKIP_UNUSED_REFUND_REPORTS=true).
 *
 * Once the Reimbursement page, the dashboard card, QMate's recoverable claims (ESF_REFUNZO_REIMBURSEMENTS) and the reimbursement
 * tasks (ESF_REFUNZO_TASKS) come from Refunzo, the ledger summary, the ledger detail and the inbound shipments have no reader left:
 * the old reimbursement calculation and the three old task checks (lost/damaged, inbound shortage, refunds not returned) were the
 * only ones. They are then not asked from Amazon at all.
 *
 * The FBA Reimbursements report is never skipped: the removal-order tasks and QMate's "already paid" answers still read it.
 * The switch acts only while both Refunzo switches are on, since turning either one off needs these reports again.
 */
const logger = require('../../utils/Logger.js');

const KINDS = Object.freeze(['ledger_summary', 'ledger_detail', 'shipments']);
const on = (v) => String(v || '').trim().toLowerCase() === 'true';

/** True when the switch is on and both Refunzo switches are on. */
function active(env = process.env) {
    return on(env.ESF_SKIP_UNUSED_REFUND_REPORTS) && on(env.ESF_REFUNZO_REIMBURSEMENTS) && on(env.ESF_REFUNZO_TASKS);
}

/** True when SellerQI does not download this kind ('ledger_summary' | 'ledger_detail' | 'shipments') itself. */
function skips(kind, where = '', env = process.env) {
    if (!KINDS.includes(kind) || !active(env)) return false;
    logger.info(`[UnusedRefundReports] ${kind}${where ? ` ${where}` : ''}: not read by SellerQI any more, Amazon not asked`);
    return true;
}

module.exports = { KINDS, active, skips };
