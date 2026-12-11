const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
const UNREACHABLE = () => new HttpError(503, 'We could not check your BidBison account just now. Please try again in a moment.', 'BIDBISON_UNREACHABLE');
const bidbisonSelfServeChecker = (deps) => async (user) => {
    const base = deps.internalUrl();
    if (!base)
        return null;
    let response;
    try {
        response = await (deps.fetch ?? fetch)(`${base}/accounts/check`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(deps.timeoutMs ?? 8000),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${deps.mintToken('bidbison', ['accounts:read'])}` },
            body: JSON.stringify({ sfUserId: user.id, email: user.email })
        });
    }
    catch (error) {
        logger.error('BidBison self-serve check failed', error);
        throw UNREACHABLE(); // fail closed: never risk a double charge
    }
    if (!response.ok) {
        logger.error('BidBison self-serve check refused', undefined, { status: response.status });
        throw UNREACHABLE();
    }
    const data = (await response.json().catch(() => ({}))).data;
    if (data?.selfServe === false)
        return { selfServe: false };
    if (data?.selfServe === true) {
        return { selfServe: true, status: String(data.status ?? ''), renewalDate: typeof data.renewalDate === 'number' ? data.renewalDate : null };
    }
    throw UNREACHABLE();
};
const selfServeMessage = (check) => {
    const date = check.renewalDate ? new Date(check.renewalDate * 1000).toISOString().slice(0, 10) : null;
    const ending = check.status === 'canceling' && date ? ` It ends on ${date}.` : '';
    return `You still have a BidBison subscription billed by BidBison directly.${ending} Manage or cancel it in BidBison (or contact support), `
        + 'then start your eStore Factory plan once it has ended, so you are never charged twice.';
};

module.exports = { bidbisonSelfServeChecker, selfServeMessage };
