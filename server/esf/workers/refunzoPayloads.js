const { AppAccountRepository } = require('../repositories/appAccountRepository.js');
const { AmazonConnectionRepository } = require('../repositories/amazonConnectionRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { REFUNZO_APP } = require('../services/refunzoBillingService.js');
const { logger } = require('../utils/logger.js');
const { amazonOf } = require('./bidbisonPayloads.js');
const refunzoPayloadBuilders = (deps) => ({
    // The person and their Amazon connection. Refunzo creates (or links) the person, stores a token per region and starts the first fetch.
    'account.provision': {
        build: async (row) => {
            if (!row.userId)
                return null;
            const user = await deps.users.findById(row.userId);
            if (!user)
                return null;
            const { spApi } = amazonOf(await deps.amazon.listAccountsWithTokens(row.userId));
            return {
                path: '/accounts', scope: 'accounts:write',
                body: { user: { sfUserId: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, phone: user.phone || null }, amazon: { spApi } }
            };
        },
        onAccepted: async (row, response) => {
            if (!row.userId)
                return;
            const data = response?.data;
            const ref = data?.appUserRef === undefined || data?.appUserRef === null ? null : String(data.appUserRef).slice(0, 64);
            await deps.appAccounts.markReady(row.userId, REFUNZO_APP, ref);
            logger.info('Refunzo account is ready', { userId: row.userId, appUserRef: ref });
        }
    },
    // Whether the person's commission is paid up. `payment_failed` = Refunzo pauses the account; `active` = it resumes it.
    // The state is read now (not when the row was written), so `seq` only has to stop an old message overwriting a newer one.
    'billing.state': {
        build: async (row) => {
            if (!row.userId)
                return null;
            const state = await deps.billing.billingState(row.userId);
            return { path: '/billing-state', scope: 'billing:write', body: { sfUserId: row.userId, seq: Number(row.seq), ...state } };
        }
    }
});
const defaultRefunzoPayloadBuilders = (billing) => refunzoPayloadBuilders({
    users: new UserRepository(),
    amazon: new AmazonConnectionRepository(),
    appAccounts: new AppAccountRepository(),
    billing
});

module.exports = { refunzoPayloadBuilders, defaultRefunzoPayloadBuilders };
