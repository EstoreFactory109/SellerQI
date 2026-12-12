const { appPaymentStatus } = require('../../Services/Billing/bidbisonPlans.js');
const { latestForSf } = require('../../Services/Billing/BidBisonBillingService.js');
const { AppAccountRepository } = require('../repositories/appAccountRepository.js');
const { AmazonConnectionRepository } = require('../repositories/amazonConnectionRepository.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { logger } = require('../utils/logger.js');
const unix = (value) => (value ? Math.floor(new Date(value).getTime() / 1000) : null);
const billingStateOf = (row, seq) => {
    const paymentStatus = appPaymentStatus({ status: row.status, cancelAtPeriodEnd: row.cancelAtPeriodEnd });
    return {
        seq,
        paymentStatus,
        // The day BidBison shows as "renews on" / "trial ends on".
        renewalDate: unix(paymentStatus === 'trialing' ? row.trialEnd ?? row.currentPeriodEnd : row.currentPeriodEnd),
        planKey: row.planKey,
        priceId: row.priceId,
        interval: row.billingInterval,
        stripeSubscriptionId: row.stripeSubscriptionId,
        stripeCustomerId: row.stripeCustomerId,
        stripeStatus: row.status,
        amountCents: row.amountCents,
        currency: row.currency,
        currentPeriodStart: unix(row.currentPeriodStart),
        currentPeriodEnd: unix(row.currentPeriodEnd),
        trialStart: unix(row.trialStart),
        trialEnd: unix(row.trialEnd),
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        canceledAt: unix(row.canceledAt)
    };
};
// Amazon connection, one entry per marketplace (SellerQI's Seller + RegionGrant). Refresh tokens only travel in the signed HTTPS call.
const amazonOf = (accounts) => {
    const connected = accounts.filter((a) => a.spApiRefreshToken);
    return {
        spApi: connected.map((a) => ({
            country: a.country, region: a.region, marketplaceId: a.marketplaceId, isPrimary: a.isPrimary,
            sellingPartnerId: a.sellingPartnerId, refreshToken: a.spApiRefreshToken
        })),
        ads: connected.filter((a) => a.adsRefreshToken && a.adsProfileId).map((a) => ({
            country: a.country, region: a.region, marketplaceId: a.marketplaceId, profileId: a.adsProfileId,
            countryCode: a.adsCountryCode ?? a.country, currencyCode: a.adsCurrencyCode, timezone: a.adsTimezone,
            accountInfoId: a.adsAccountInfoId, accountName: a.adsProfileName, accountType: a.adsAccountType, refreshToken: a.adsRefreshToken
        }))
    };
};
const userOf = (user) => ({ sfUserId: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, phone: user.phone || null });
const bidbisonPayloadBuilders = (deps) => ({
    'account.provision': {
        build: async (row) => {
            if (!row.userId)
                return null;
            const user = await deps.users.findById(row.userId);
            if (!user)
                return null;
            const sub = await deps.billing.latestSubscription(row.userId);
            if (!sub)
                return null;
            const amazon = amazonOf(await deps.amazon.listAccountsWithTokens(row.userId));
            return { path: '/accounts', scope: 'accounts:write', body: { user: userOf(user), billing: billingStateOf(sub, Number(row.seq)), amazon } };
        },
        // BidBison answers { data: { appUserRef } }: from now on the person can be sent into BidBison.
        onAccepted: async (row, response) => {
            if (!row.userId)
                return;
            const data = response?.data;
            const ref = data?.appUserRef === undefined || data?.appUserRef === null ? null : String(data.appUserRef).slice(0, 64);
            await deps.appAccounts.markReady(row.userId, 'bidbison', ref);
            logger.info('BidBison account is ready', { userId: row.userId, appUserRef: ref });
        }
    },
    'billing.state': {
        build: async (row) => {
            if (!row.userId)
                return null;
            const sub = await deps.billing.latestSubscription(row.userId);
            if (!sub)
                return null;
            return { path: '/billing-state', scope: 'billing:write', body: { sfUserId: row.userId, billing: billingStateOf(sub, Number(row.seq)) } };
        }
    }
});
const defaultBidbisonPayloadBuilders = () => bidbisonPayloadBuilders({
    users: new UserRepository(),
    amazon: new AmazonConnectionRepository(),
    billing: { latestSubscription: (sfUserId) => latestForSf(sfUserId) },
    appAccounts: new AppAccountRepository()
});

module.exports = { billingStateOf, amazonOf, bidbisonPayloadBuilders, defaultBidbisonPayloadBuilders };
