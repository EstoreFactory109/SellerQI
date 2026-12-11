/**
 * What eStore Factory's services page shows while SellerQI runs a person's first analysis.
 *
 * It is the same information SellerQI's own analyse-account page reads
 * (/app/check-first-analysis-status and /app/onboarding/marketplaces), looked up by eStore
 * Factory's user id instead of SellerQI's session cookie:
 *   firstAnalysisDone  User.FirstAnalysisDone, set by completeFirstAnalysis when the first audit lands
 *   marketplaces       each connected marketplace and where its fetch is (ready, preparing, ...)
 *
 * No SellerQI user for that id yet means the account push has not landed: 404 ESF_NOT_PROVISIONED,
 * which eStore Factory shows as "setting up". The marketplace list is extra: if it cannot be read
 * the answer still says whether the analysis is done, with an empty list.
 */
const User = require('../../models/user-auth/userModel.js');
const { getChecklist } = require('../Onboarding/multiMarketplaceOnboarding.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const SF_USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const marketplacesFor = async (userId) => {
    try {
        const checklist = await getChecklist(userId);
        return (checklist?.marketplaces || []).map((m) => ({
            country: m.country,
            region: m.region,
            primary: Boolean(m.primary),
            status: m.fetch?.status || 'unknown',
            phase: m.fetch?.phase || null,
            description: m.fetch?.description || null,
        }));
    } catch (error) {
        logger.warn(`[ESF analysis] marketplace list unavailable for ${userId}: ${error.message}`);
        return [];
    }
};

const analysisFor = async (rawSfUserId) => {
    const sfUserId = String(rawSfUserId || '').trim().toLowerCase();
    if (!SF_USER_ID.test(sfUserId)) throw new ApiError(400, 'Invalid eStore Factory user id');
    const user = await User.findOne({ sfUserId }).select('_id FirstAnalysisDone').lean();
    if (!user) throw new ApiError(404, 'ESF_NOT_PROVISIONED');
    return {
        firstAnalysisDone: user.FirstAnalysisDone === true,
        marketplaces: await marketplacesFor(user._id),
    };
};

module.exports = { analysisFor };
