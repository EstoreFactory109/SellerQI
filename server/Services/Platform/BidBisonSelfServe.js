/**
 * Asks BidBison whether a person still pays BidBison directly (POST <BidBison internal>/accounts/check), so they are
 * never charged twice. Fails closed: when BidBison cannot answer, a new eStore Factory BidBison plan is refused.
 * Skipped (null) while APP_BIDBISON_INTERNAL_URL is unset.
 */
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const unreachable = () => Object.assign(new ApiError(503, 'We could not check your BidBison account just now. Please try again in a moment.'), { code: 'BIDBISON_UNREACHABLE' });

/** deps: { internalUrl(), mintToken(app, scopes), fetch?, timeoutMs? } -> async ({ sfUserId, email }) => { selfServe, status?, renewalDate? } | null */
const bidbisonSelfServeChecker = (deps) => async ({ sfUserId, email }) => {
    const base = deps.internalUrl();
    if (!base) return null;
    let response;
    try {
        response = await (deps.fetch ?? fetch)(`${base}/accounts/check`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(deps.timeoutMs ?? 8000),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${deps.mintToken('bidbison', ['accounts:read'])}` },
            body: JSON.stringify({ sfUserId, email }),
        });
    } catch (error) {
        logger.error(`[Platform] BidBison self-serve check failed: ${error.message}`);
        throw unreachable();
    }
    if (!response.ok) {
        logger.error(`[Platform] BidBison self-serve check refused: HTTP ${response.status}`);
        throw unreachable();
    }
    const data = (await response.json().catch(() => ({}))).data;
    if (data?.selfServe === false) return { selfServe: false };
    if (data?.selfServe === true) {
        return { selfServe: true, status: String(data.status ?? ''), renewalDate: typeof data.renewalDate === 'number' ? data.renewalDate : null };
    }
    throw unreachable();
};

module.exports = { bidbisonSelfServeChecker };
