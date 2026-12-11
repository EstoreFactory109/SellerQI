// The Amazon steps of the eStore Factory pages (choose marketplaces, connect Seller Central, connect Ads, choose the Ads
// profile), done with SellerQI's own onboarding (Services/Onboarding/multiMarketplaceOnboarding.js). The Amazon tokens are
// stored once, in SellerQI's RegionGrant and Seller documents; nothing Amazon-related is kept in esf_ collections.
//
// How the page steps map onto SellerQI:
//   choose marketplaces  → RegionGrant.primaryCountry / plannedCountries on the main marketplace's region
//   Seller Central back  → connectSellerCentral, then confirmMarketplaces for the chosen marketplaces Amazon allows
//   Ads back             → connectAds (keeps the region's Ads profiles on its RegionGrant)
//   choose profile       → saveAdsProfiles, then startFetches (the first analysis)
// There is no card step: a card is asked for only when the person buys something.
const { z } = require('zod');
const { env } = require('../config/env.js');
const { UserRepository } = require('../repositories/userRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { logger } = require('../utils/logger.js');
const { countryBelongsToRegion, getMarketplace, isRegion, MARKETPLACES, REGION_NAMES } = require('../onboarding/marketplaces.js');
const { sellerCentralConsentUrl, adsConsentUrl } = require('../onboarding/amazonConsent.js');

const EXPIRED_MESSAGE = 'This Amazon connection link has expired or was already used. Please start again.';
const countrySchema = z.string().transform((v) => v.toUpperCase()).refine((v) => Boolean(getMarketplace(v)), 'Unsupported marketplace');
const nameOf = (country) => getMarketplace(country)?.name || country;

// SellerQI's pieces, loaded on first use (they pull in its queues and Amazon clients).
const defaultSellerqi = () => {
    const onboarding = require('../../Services/Onboarding/multiMarketplaceOnboarding.js');
    const states = require('../../Services/Onboarding/oauthState.js');
    const { ownedBySeller } = require('../../Services/AmazonAds/pickAdsProfile.js');
    return {
        connectSellerCentral: onboarding.connectSellerCentral,
        confirmMarketplaces: onboarding.confirmMarketplaces,
        connectAds: onboarding.connectAds,
        saveAdsProfiles: onboarding.saveAdsProfiles,
        startFetches: onboarding.startFetches,
        createState: states.createState,
        consumeState: states.consumeState,
        ownedBySeller
    };
};
const models = () => ({
    RegionGrant: require('../../models/user-auth/RegionGrantModel.js'),
    Seller: require('../../models/user-auth/sellerCentralModel.js')
});

// SellerQI's own errors (ApiError) carry a status and a message written for the seller; pass those on.
const asHttpError = (error) => {
    if (error && !(error instanceof HttpError) && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500)
        return new HttpError(error.statusCode, error.message);
    return error;
};

// Where a seller should be after signing in. Gated on the MAIN marketplace only: other marketplaces and regions are
// optional extras added later from the connect page.
const nextStepFor = (accounts) => {
    if (!accounts.length)
        return { step: 'marketplaces', path: '/marketplace-selection/' };
    const main = accounts.find((account) => account.primary) ?? accounts[0];
    if (!main.spApi || !main.ads)
        return { step: 'connect', path: '/connect-accounts/' };
    if (!main.profileId)
        return { step: 'profile', path: `/profile-selection/?country=${encodeURIComponent(main.country)}&region=${encodeURIComponent(main.region)}` };
    return { step: 'services', path: '/service-selection/' };
};

class OnboardingService {
    constructor({ users = new UserRepository(), sellerqi, db } = {}) {
        this.users = users;
        this._sellerqi = sellerqi;
        this._db = db;
    }
    get sellerqi() { return (this._sellerqi ??= defaultSellerqi()); }
    get db() { return (this._db ??= models()); }

    async person(sfUserId) {
        const user = await this.users.findById(sfUserId);
        if (!user)
            throw new HttpError(401, 'Unauthorized');
        return user;
    }

    // The seller's marketplaces, as the pages show them: everything they chose, plus anything already connected.
    async accounts(sqiUserId) {
        const { RegionGrant, Seller } = this.db;
        const [grants, seller] = await Promise.all([
            RegionGrant.find({ User: sqiUserId }).select('+spiRefreshToken +adsRefreshToken').lean(),
            Seller.findOne({ User: sqiUserId }).sort({ createdAt: -1 })
                .select('sellerAccount.country sellerAccount.region sellerAccount.spiRefreshToken sellerAccount.ProfileId').lean()
        ]);
        const grantFor = new Map(grants.map((g) => [g.region, g]));
        const primaryGrant = grants.find((g) => g.primaryCountry);
        const connected = (seller?.sellerAccount || []).filter((a) => a?.country && a?.region && getMarketplace(a.country));
        const countries = [...new Set([...(primaryGrant?.plannedCountries || []), ...(primaryGrant ? [primaryGrant.primaryCountry] : []), ...connected.map((a) => a.country)])]
            .filter((country) => getMarketplace(country));
        return countries.map((country) => {
            const marketplace = getMarketplace(country);
            const account = connected.find((a) => a.country === country && a.region === marketplace.region);
            const grant = grantFor.get(marketplace.region);
            const profile = account?.ProfileId ? (grant?.adsProfiles || []).find((p) => String(p.profileId) === String(account.ProfileId)) : null;
            return {
                country,
                region: marketplace.region,
                marketplaceId: marketplace.marketplaceId,
                primary: country === primaryGrant?.primaryCountry,
                spApi: Boolean(account?.spiRefreshToken),
                ads: Boolean(grant?.adsRefreshToken),
                profileId: account?.ProfileId ? String(account.ProfileId) : null,
                profileName: profile?.name || null,
                currencyCode: profile?.currencyCode || null
            };
        });
    }

    async nextStepOf(sfUserId) {
        const user = await this.person(sfUserId);
        // Admins manage the apps, they don't sell: straight to the app launcher.
        if (user.role === 'admin')
            return { step: 'services', path: '/service-selection/' };
        return nextStepFor(await this.accounts(user.sellerqiUserId));
    }
    // Kept under its old name for the controller.
    nextStep(sfUserId) { return this.nextStepOf(sfUserId); }

    async checklist(sfUserId) {
        const user = await this.person(sfUserId);
        const accounts = await this.accounts(user.sellerqiUserId);
        return { next: user.role === 'admin' ? { step: 'services', path: '/service-selection/' } : nextStepFor(accounts), marketplaces: MARKETPLACES, accounts };
    }

    // Choose marketplaces: no Amazon call. Kept on the main marketplace's RegionGrant, where SellerQI keeps it.
    async saveSelection(sfUserId, input) {
        const data = z.object({
            countries: z.array(countrySchema).min(1, 'Select at least one marketplace.').max(MARKETPLACES.length),
            primary: countrySchema
        }).parse(input);
        const selected = [...new Set(data.countries)];
        if (!selected.includes(data.primary))
            throw new HttpError(400, 'Your main marketplace must be one of the selected marketplaces.');
        const user = await this.person(sfUserId);
        const userId = user.sellerqiUserId;
        const existing = await this.accounts(userId);
        // A connected marketplace is never dropped (it holds a live Amazon approval), and a connected main one stays main.
        const kept = existing.filter((a) => a.spApi).map((a) => a.country);
        const fixedPrimary = existing.find((a) => a.primary && a.spApi)?.country;
        const primary = fixedPrimary ?? data.primary;
        const planned = [...new Set([primary, ...selected, ...kept])];
        const { RegionGrant } = this.db;
        const region = getMarketplace(primary).region;
        await RegionGrant.updateMany({ User: userId, region: { $ne: region }, primaryCountry: { $ne: null } }, { $set: { primaryCountry: null, plannedCountries: [] } });
        await RegionGrant.updateOne({ User: userId, region }, { $set: { primaryCountry: primary, plannedCountries: planned } }, { upsert: true });
        logger.info('Marketplaces selected', { userId: sfUserId, countries: planned.join(','), primary });
        return this.checklist(sfUserId);
    }

    // Starts the Seller Central approval for ONE region (Amazon approves per region; one approval covers every chosen
    // marketplace in it). Returns the Amazon consent page to send the browser to.
    async startSpApi(sfUserId, input) {
        const data = z.object({ region: z.string().optional(), country: countrySchema.optional() }).parse(input);
        const region = data.region || (data.country ? getMarketplace(data.country)?.region : undefined);
        if (!region || !isRegion(region))
            throw new HttpError(400, 'Choose an Amazon region to connect.');
        if (data.country && !countryBelongsToRegion(data.country, region))
            throw new HttpError(400, 'That marketplace is not in this Amazon region.');
        const user = await this.person(sfUserId);
        const inRegion = (await this.accounts(user.sellerqiUserId)).filter((a) => a.region === region);
        if (!inRegion.length)
            throw new HttpError(400, 'Select your marketplaces in this region first.');
        const country = inRegion.find((a) => a.country === data.country)?.country ?? inRegion.find((a) => a.primary)?.country ?? inRegion[0].country;
        const state = await this.createState(user.sellerqiUserId, 'spapi', region);
        logger.info('Seller Central connection started', { userId: sfUserId, region });
        return sellerCentralConsentUrl({ country, region, state });
    }

    async startAds(sfUserId, input) {
        const data = z.object({ region: z.string(), country: countrySchema.optional() }).parse(input);
        if (!isRegion(data.region))
            throw new HttpError(400, 'Unsupported Amazon region.');
        if (data.country && !countryBelongsToRegion(data.country, data.region))
            throw new HttpError(400, 'That marketplace is not in this Amazon region.');
        const user = await this.person(sfUserId);
        const state = await this.createState(user.sellerqiUserId, 'ads', data.region);
        logger.info('Amazon Ads connection started', { userId: sfUserId, region: data.region });
        return adsConsentUrl({ region: data.region, state });
    }

    async createState(userId, kind, region) {
        try {
            return await this.sellerqi.createState({ userId: String(userId), kind, region });
        }
        catch (error) {
            throw asHttpError(error);
        }
    }

    // Amazon came back. Seller Central answers with spapi_oauth_code, Ads with code; the region comes from the stored state,
    // never from the browser.
    async handleOAuthCallback({ userId: sfUserId, state, code, kind, sellingPartnerId }) {
        const user = await this.person(sfUserId);
        const userId = String(user.sellerqiUserId);
        const pending = await this.sellerqi.consumeState(state, { userId, kind });
        if (!pending || !isRegion(pending.region))
            throw new HttpError(400, EXPIRED_MESSAGE);
        try {
            if (kind === 'spapi')
                return await this.finishSellerCentral(user, pending.region, code, sellingPartnerId);
            await this.sellerqi.connectAds({ userId, region: pending.region, authCode: code, redirectUri: env.amazon.redirectUri });
            logger.info('Amazon Ads connected', { userId: sfUserId, region: pending.region });
            return { kind: 'ads', region: pending.region };
        }
        catch (error) {
            throw asHttpError(error);
        }
    }

    async finishSellerCentral(user, region, code, sellingPartnerId) {
        const userId = String(user.sellerqiUserId);
        await this.sellerqi.connectSellerCentral({ userId, region, authCode: code, sellingPartnerId, redirectUri: env.amazon.redirectUri });
        const { RegionGrant } = this.db;
        const [grant, primaryGrant] = await Promise.all([
            RegionGrant.findOne({ User: userId, region }).lean(),
            RegionGrant.findOne({ User: userId, primaryCountry: { $ne: null } }).lean()
        ]);
        const chosen = (await this.accounts(userId)).filter((a) => a.region === region);
        // Only marketplaces this Amazon account sells in can be added (all of the region when Amazon could not say).
        const allowed = new Set(grant?.discoveryFailed ? MARKETPLACES.filter((m) => m.region === region).map((m) => m.code) : (grant?.participations || []).map((p) => p.country));
        const primary = primaryGrant?.primaryCountry;
        if (primary && getMarketplace(primary)?.region === region && !allowed.has(primary)) {
            // Let them choose another main marketplace.
            await RegionGrant.updateOne({ _id: primaryGrant._id }, { $set: { primaryCountry: null } });
            throw new HttpError(400, `This Amazon account does not sell in ${nameOf(primary)}. Choose another main marketplace and connect again.`);
        }
        const wanted = chosen.map((a) => a.country).filter((country) => allowed.has(country));
        if (!wanted.length)
            throw new HttpError(400, `This Amazon account does not sell in the marketplaces you chose in ${REGION_NAMES[region] || region}.`);
        await this.sellerqi.confirmMarketplaces({ userId, region, countries: wanted });
        const dropped = chosen.map((a) => a.country).filter((country) => !allowed.has(country));
        if (dropped.length && primaryGrant)
            await RegionGrant.updateOne({ _id: primaryGrant._id }, { $pull: { plannedCountries: { $in: dropped } } });
        logger.info('Seller Central connected', { userId: user.id, region, marketplaces: wanted.join(','), notSoldIn: dropped.join(',') });
        return { kind: 'spapi', region, country: wanted[0] };
    }

    // The Ads profiles a marketplace can use: the ones Amazon listed when Ads was connected, only this seller's own when
    // Amazon says which those are (an Ads login can hold other sellers' profiles).
    async profileChoices(userId, country, region) {
        if (!isRegion(region))
            throw new HttpError(400, 'Unsupported Amazon region.');
        if (!countryBelongsToRegion(country, region))
            throw new HttpError(400, 'That marketplace is not in this Amazon region.');
        const account = (await this.accounts(userId)).find((a) => a.country === country && a.region === region);
        if (!account?.spApi)
            throw new HttpError(404, 'That marketplace is not connected yet.');
        if (!account.ads)
            throw new HttpError(400, 'Amazon Ads is not connected for this marketplace.');
        const grant = await this.db.RegionGrant.findOne({ User: userId, region }).lean();
        const all = grant?.adsProfiles || [];
        const owned = this.sellerqi.ownedBySeller(all, grant?.sellingPartnerId);
        return (owned.length ? owned : all).map((p) => ({
            profileId: String(p.profileId),
            countryCode: p.countryCode,
            currencyCode: p.currencyCode || null,
            name: p.name || null,
            type: p.type || null,
            timezone: p.timezone || null,
            accountInfoId: p.sellerId || null
        }));
    }

    async profiles(sfUserId, input) {
        const data = z.object({ country: countrySchema, region: z.string() }).parse(input);
        const user = await this.person(sfUserId);
        const profiles = await this.profileChoices(user.sellerqiUserId, data.country, data.region);
        return profiles.sort((a, b) => Number(b.countryCode === data.country) - Number(a.countryCode === data.country));
    }

    // Saves the profile (it must be one offered above: never trust the browser), then starts the first analysis.
    async saveProfile(sfUserId, input) {
        const data = z.object({ country: countrySchema, region: z.string(), profileId: z.string().min(1).max(64) }).parse(input);
        const user = await this.person(sfUserId);
        const userId = String(user.sellerqiUserId);
        const choices = await this.profileChoices(userId, data.country, data.region);
        if (!choices.some((p) => p.profileId === data.profileId))
            throw new HttpError(400, 'That Ads profile does not belong to your Amazon Ads login.');
        try {
            await this.sellerqi.saveAdsProfiles({ userId, region: data.region, mapping: [{ country: data.country, profileId: data.profileId }] });
        }
        catch (error) {
            throw asHttpError(error);
        }
        logger.info('Ads profile saved', { userId: sfUserId, country: data.country, region: data.region });
        try {
            const { started } = await this.sellerqi.startFetches({ userId, scope: 'all' });
            if (started.length)
                logger.info('First analysis started', { userId: sfUserId, marketplaces: started.join(',') });
        }
        catch (error) {
            logger.error('Could not start the first analysis', error);
            throw new HttpError(503, 'Your profile is saved, but we could not start preparing your data. Please try again in a minute.');
        }
        return { message: 'Profile saved.' };
    }

    successRedirect(params) {
        const url = new URL(env.onboardingSuccessRedirect);
        for (const [key, value] of Object.entries(params))
            if (value)
                url.searchParams.set(key, value);
        return url.toString();
    }
}

// Where to send a person after they sign in. Onboarding is finished (`done`: the dashboard) once the Amazon steps are
// done AND SellerQI's first analysis is ready; until then the services page shows its progress.
const analysisDone = async (sfUserId) => {
    const User = require('../../models/user-auth/userModel.js');
    return (await User.findOne({ sfUserId }).select('FirstAnalysisDone').lean())?.FirstAnalysisDone === true;
};
const nextStepOf = async (sfUserId, { service = new OnboardingService(), analysed = analysisDone } = {}) => {
    const step = await service.nextStepOf(sfUserId);
    if (step.step !== 'services')
        return step;
    const user = await service.users.findById(sfUserId);
    return user?.role !== 'admin' && (await analysed(sfUserId)) ? { ...step, done: true } : step;
};

module.exports = { OnboardingService, nextStepFor, nextStepOf, asHttpError };
