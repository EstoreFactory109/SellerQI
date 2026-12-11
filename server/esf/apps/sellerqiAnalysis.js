// What the services page shows while SellerQI runs a person's first analysis: the same data SellerQI's own analyse-account page
// reads (User.FirstAnalysisDone and the onboarding checklist), now read in-process because SellerQI is this backend.
const User = require('../../models/user-auth/userModel.js');
const { getChecklist } = require('../../Services/Onboarding/multiMarketplaceOnboarding.js');
const { logger } = require('../utils/logger.js');
const STATUSES = new Set(['ready', 'preparing', 'queued', 'failed', 'not_started', 'unknown']);
const text = (value) => (typeof value === 'string' && value ? value.slice(0, 200) : null);
// The marketplace list is extra: if it cannot be read, the answer still says whether the analysis is done.
const marketplacesFor = async (userId, checklist) => {
    try {
        const list = (await checklist(userId))?.marketplaces || [];
        return list.slice(0, 50).map((m) => ({
            country: String(m.country || '').slice(0, 8),
            region: String(m.region || '').slice(0, 8),
            primary: Boolean(m.primary),
            status: STATUSES.has(m.fetch?.status) ? m.fetch.status : 'unknown',
            phase: text(m.fetch?.phase),
            description: text(m.fetch?.description)
        }));
    }
    catch (error) {
        logger.warn('SellerQI marketplace list unavailable', { message: error?.message });
        return [];
    }
};
const sellerqiAnalysisReader = ({ model = User, checklist = getChecklist } = {}) => async (sfUserId) => {
    const user = await model.findOne({ sfUserId }).select('_id FirstAnalysisDone').lean();
    if (!user)
        return { state: 'provisioning' };
    return { state: user.FirstAnalysisDone === true ? 'ready' : 'analysing', marketplaces: await marketplacesFor(user._id, checklist) };
};

module.exports = { sellerqiAnalysisReader };
