// Where a person goes after signing in: back into onboarding where they stopped, or, once that is done, SellerQI's dashboard.
const { env } = require('../config/env.js');
const { logger } = require('../utils/logger.js');
// `nextStep` is the onboarding service's answer ({ path, done }); injected so this stays testable.
const landingPath = async (sfUserId, nextStep = (id) => require('./onboardingService.js').nextStepOf(id)) => {
    try {
        const step = await nextStep(sfUserId);
        return step.done ? env.dashboardUrl : step.path;
    }
    catch (error) {
        // A failed lookup must not turn a successful sign-in into an error page: the services page sorts it out.
        logger.error('Could not work out where to send the person after sign-in', error, { userId: sfUserId });
        return '/service-selection/';
    }
};

module.exports = { landingPath };
