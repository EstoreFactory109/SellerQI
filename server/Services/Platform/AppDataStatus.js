/**
 * Asks BidBison or Refunzo whether a person's first Amazon fetch has arrived (POST <app internal>/accounts/data-status),
 * so the services page keeps "Open tool" locked until there is data to show. -> { state: 'loading'|'ready'|'delayed', done, total, amazon? },
 * or null when the app cannot answer (the caller keeps it locked and asks again later). Skipped (null) while the app's
 * internal URL (APP_<APP>_INTERNAL_URL) is unset. `amazon` (Refunzo): 'ok' | 'reconnect' (none of the person's connections works there
 * any more) | 'none' (no connection there yet); the services page then asks them to connect Amazon again.
 */
const logger = require('../../utils/Logger.js');

const STATES = new Set(['loading', 'ready', 'delayed']);
const AMAZON = new Set(['ok', 'reconnect', 'none']);
const NAMES = { bidbison: 'BidBison', refunzo: 'Refunzo' };

/** deps: { internalUrl(), mintToken(app, scopes), fetch?, timeoutMs? } -> async (sfUserId) => status | null */
const appDataStatusChecker = (app) => (deps) => async (sfUserId) => {
    const base = deps.internalUrl();
    if (!base || !sfUserId) return null;
    const name = NAMES[app] || app;
    try {
        const response = await (deps.fetch ?? fetch)(`${base}/accounts/data-status`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(deps.timeoutMs ?? 8000),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${deps.mintToken(app, ['accounts:read'])}` },
            body: JSON.stringify({ sfUserId }),
        });
        if (!response.ok) {
            logger.warn(`[Platform] ${name} data status refused: HTTP ${response.status}`);
            return null;
        }
        const data = (await response.json().catch(() => ({}))).data;
        if (!data || !STATES.has(data.state)) return null;
        const status = { state: data.state, done: Number(data.done) || 0, total: Number(data.total) || 0 };
        if (AMAZON.has(data.amazon)) status.amazon = data.amazon;
        return status;
    } catch (error) {
        logger.warn(`[Platform] ${name} data status failed: ${error.message}`);
        return null;
    }
};

module.exports = { appDataStatusChecker, APP_NAMES: NAMES };
