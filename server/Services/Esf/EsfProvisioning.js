/**
 * eStore Factory provisions a person's SellerQI account (POST /internal/v1/accounts).
 *
 *   1. The account: found by sfUserId, else an existing SellerQI account with the same email is
 *      linked, else a new one is made (PRO, verified, no password: they sign in at eStore Factory).
 *   2. The Amazon connection eStore Factory holds (same Amazon apps): each SP-API marketplace, and
 *      its Ads profile, is stored on the Seller document exactly as onboarding stores it.
 *   3. The first data fetch (main marketplace first), then the usual daily schedule.
 *
 * Safe to repeat: eStore Factory delivers at least once, and sends it again whenever it changes.
 * Never removes a marketplace. Answers { appUserRef } (the SellerQI user id).
 */
const User = require('../../models/user-auth/userModel.js');
const AccountMember = require('../../models/user-auth/AccountMemberModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const { ensureSellerDoc, upsertMarketplace, isDuplicateSellerId, startFetches } = require('../Onboarding/multiMarketplaceOnboarding.js');
const { regionOf, marketplaceById } = require('../Onboarding/marketplaces.js');
const { UserSchedulingService } = require('../BackgroundJobs/UserSchedulingService.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/;

const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
// The schema wants 2-50 characters; eStore Factory may hold a one-letter or empty name.
const name = (value) => {
    const v = text(value, 50);
    return v.length >= 2 ? v : '--';
};
// The phone is required and unique: a placeholder (asked for later) when eStore Factory has none.
const placeholderPhone = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-13);

/** SellerQI's marketplace for one eStore Factory entry: by marketplace id, else country + region. */
const marketplaceOf = (entry) => {
    const byId = entry?.marketplaceId ? marketplaceById(entry.marketplaceId) : null;
    const country = byId?.country || text(entry?.country, 4).toUpperCase();
    const region = byId?.region || regionOf(country);
    if (!country || !region || (entry?.region && entry.region !== region)) return null;
    return { country, region };
};

const parse = (body) => {
    const user = body?.user || {};
    if (!UUID.test(String(user.sfUserId || ''))) throw new ApiError(400, 'user.sfUserId is required');
    const email = text(user.email, 254).toLowerCase();
    if (!EMAIL.test(email)) throw new ApiError(400, 'user.email is required');
    const amazon = body?.amazon || {};
    return {
        user: { sfUserId: String(user.sfUserId).toLowerCase(), email, firstName: name(user.firstName), lastName: name(user.lastName), phone: text(user.phone, 30) || null },
        spApi: Array.isArray(amazon.spApi) ? amazon.spApi : [],
        ads: Array.isArray(amazon.ads) ? amazon.ads : [],
    };
};

const createUser = async (user) => {
    const base = {
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        sfUserId: user.sfUserId,
        isVerified: true,
        allTermsAndConditionsAgreed: true, // agreed on eStore Factory
        packageType: 'PRO',
        OTP: null,
    };
    const withPhone = (phone, real) => ({
        ...base,
        phone,
        whatsapp: phone,
        ...(real ? {} : { needsPhoneUpdate: true, phoneUpdateReason: 'missing' }),
    });
    try {
        return await User.create(withPhone(user.phone || placeholderPhone(), Boolean(user.phone)));
    } catch (error) {
        // The number is already on another SellerQI account: keep a placeholder, ask them later.
        if (error?.code === 11000 && /phone/.test(String(error.message)) && user.phone) return User.create(withPhone(placeholderPhone(), false));
        throw error;
    }
};

/** The account for this person: theirs, the one with their email (linked now), or a new one. */
const accountFor = async (user) => {
    const linked = await User.findOne({ sfUserId: user.sfUserId }).select('_id email accessType').lean();
    if (linked) return { account: linked, created: false };

    const sameEmail = await User.findOne({ email: user.email }).select('_id email accessType sfUserId').lean();
    if (sameEmail) {
        if (sameEmail.accessType === 'esfUser') throw new ApiError(409, 'That email belongs to an eStore Factory staff login');
        if (sameEmail.sfUserId && sameEmail.sfUserId !== user.sfUserId) throw new ApiError(409, 'That SellerQI account is linked to another eStore Factory person');
        const res = await User.updateOne({ _id: sameEmail._id, sfUserId: null }, { $set: { sfUserId: user.sfUserId } });
        if (!res.matchedCount && !res.modifiedCount) {
            const again = await User.findOne({ _id: sameEmail._id }).select('sfUserId').lean();
            if (again?.sfUserId !== user.sfUserId) throw new ApiError(409, 'That SellerQI account is linked to another eStore Factory person');
        }
        logger.info(`[ESF] linked SellerQI account ${sameEmail._id} to eStore Factory person ${user.sfUserId}`);
        return { account: sameEmail, created: false };
    }
    // That address signs in as a member of another account; it cannot be a login too.
    if (await AccountMember.exists({ email: user.email })) throw new ApiError(409, 'That email is a member of another SellerQI account');

    try {
        const created = await createUser(user);
        logger.info(`[ESF] created SellerQI account ${created._id} for eStore Factory person ${user.sfUserId}`);
        return { account: created.toObject(), created: true };
    } catch (error) {
        // The same message delivered twice at once: the other one made it.
        if (error?.code === 11000) {
            const raced = await User.findOne({ sfUserId: user.sfUserId }).select('_id email accessType').lean();
            if (raced) return { account: raced, created: false };
        }
        throw error;
    }
};

/** Store each SP-API marketplace (and its Ads profile) as onboarding does. Returns the countries stored. */
const storeAmazon = async (userId, spApi, ads) => {
    const seller = await ensureSellerDoc(userId);
    const stored = [];
    let primary = null;
    const grants = new Map(); // region -> what the onboarding checklist keeps for it
    for (const entry of spApi) {
        const where = marketplaceOf(entry);
        if (!where || !text(entry.refreshToken, 4000)) continue;
        const sellingPartnerId = text(entry.sellingPartnerId, 64) || null;
        try {
            await upsertMarketplace(seller._id, where.country, where.region, {
                spiRefreshToken: entry.refreshToken,
                ...(sellingPartnerId ? { selling_partner_id: sellingPartnerId } : {}),
            });
        } catch (error) {
            if (isDuplicateSellerId(error)) throw new ApiError(409, `This Amazon seller account (${where.country}) is already connected to another SellerQI account`);
            throw error;
        }
        stored.push(where);
        if (entry.isPrimary && !primary) primary = where;
        if (!grants.has(where.region)) grants.set(where.region, { spiRefreshToken: entry.refreshToken, sellingPartnerId });
    }
    for (const entry of ads) {
        const where = marketplaceOf(entry);
        if (!where || !stored.some((m) => m.country === where.country && m.region === where.region)) continue;
        if (!text(entry.refreshToken, 4000) || entry.profileId === undefined || entry.profileId === null) continue;
        await upsertMarketplace(seller._id, where.country, where.region, {
            adsRefreshToken: entry.refreshToken,
            ProfileId: String(entry.profileId),
            // Historical name: this field holds the Ads currency (see saveAdsProfiles).
            countryCode: text(entry.currencyCode, 8) || null,
        });
        const grant = grants.get(where.region);
        if (grant && !grant.adsRefreshToken) grant.adsRefreshToken = entry.refreshToken;
    }

    // The onboarding checklist (and the first fetch's priority) read the region approvals and the main marketplace.
    primary = primary || stored[0] || null;
    const hasPrimary = await RegionGrant.exists({ User: userId, primaryCountry: { $ne: null } });
    for (const [region, grant] of grants) {
        const set = { spiRefreshToken: grant.spiRefreshToken, sellingPartnerId: grant.sellingPartnerId, discoveryFailed: true };
        if (grant.adsRefreshToken) set.adsRefreshToken = grant.adsRefreshToken;
        if (!hasPrimary && primary?.region === region) {
            set.primaryCountry = primary.country;
            set.plannedCountries = stored.map((m) => m.country);
        }
        await RegionGrant.updateOne({ User: userId, region }, { $set: set }, { upsert: true });
    }
    if (primary) await User.updateOne({ _id: userId, 'preferredMarketplace.country': null }, { $set: { preferredMarketplace: primary } });
    return stored;
};

const provisionAccount = async (body) => {
    const { user, spApi, ads } = parse(body);
    const { account, created } = await accountFor(user);
    const userId = account._id;

    if (created) {
        try {
            await UserSchedulingService.initializeUserSchedule(userId);
        } catch (error) {
            logger.error(`[ESF] scheduling not set up for ${userId}: ${error.message}`);
        }
    }

    const stored = await storeAmazon(userId, spApi, ads);
    if (stored.length) {
        try {
            await UserSchedulingService.updateUserSellerAccounts(userId);
        } catch (error) {
            logger.error(`[ESF] schedule update failed for ${userId}: ${error.message}`);
        }
        // Throws if the queue is unreachable: eStore Factory then retries, and marketplaces already
        // queued or fetched are left alone the next time.
        await startFetches({ userId, scope: 'all' });
    }
    return { appUserRef: String(userId), created, marketplaces: stored.map((m) => `${m.country}-${m.region}`) };
};

module.exports = { provisionAccount, marketplaceOf };
