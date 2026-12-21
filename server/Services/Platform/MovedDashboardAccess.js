/**
 * The eStore Factory dashboard for customers moved from BidBison.
 *
 * Their Amazon connections are already in BidBison. The move (scripts/migrations/linkBidBisonAccounts.js) copies them
 * here, into MovedConnection, without starting anything: SellerQI fetches nothing for them on its own. The services
 * page asks "Want your eStore Factory dashboard too?"; only on yes (`accept`) are the connections written where
 * SellerQI reads them (RegionGrant + Seller.sellerAccount, as the onboarding does) and the first fetch started.
 * Nobody is asked to connect Amazon again.
 */
const MovedConnection = require('../../models/platform/MovedConnectionModel.js');
const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');
const { marketplaceById, fromAmazonCountryCode } = require('../Onboarding/marketplaces.js');
const spApiCredentials = require('../Sp_API/config.js');
const { ApiError } = require('../../utils/ApiError.js');
const logger = require('../../utils/Logger.js');

const CREDENTIALS = ['old', 'new', 'bidbison'];
// A "yes" still marked as being written after this long crashed half way: it may be tried again (every write repeats safely).
const STALE_ACTIVATING_MS = 5 * 60 * 1000;

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);

/**
 * Pure: BidBison's connections (POST <BidBison internal>/accounts/connections) as MovedConnection marketplaces.
 * One entry per marketplace SellerQI supports that has a Seller Central token (SellerQI fetches nothing without it);
 * its Ads profile joins it. Everything else is listed in `skipped` with the reason.
 */
function toMarketplaces(connections) {
    const spApi = Array.isArray(connections?.spApi) ? connections.spApi : [];
    const ads = Array.isArray(connections?.ads) ? connections.ads : [];
    const adsOf = new Map();
    for (const ad of ads) if (ad?.marketplaceId && text(ad.refreshToken) && text(ad.profileId) && !adsOf.has(ad.marketplaceId)) adsOf.set(ad.marketplaceId, ad);

    const marketplaces = [];
    const skipped = [];
    const seen = new Set();
    for (const sp of spApi) {
        const known = marketplaceById(sp?.marketplaceId);
        if (!known) { skipped.push({ country: String(sp?.marketplaceId || ''), reason: 'marketplace not supported here' }); continue; }
        if (seen.has(known.marketplaceId) || !text(sp.refreshToken)) continue;
        seen.add(known.marketplaceId);
        const ad = adsOf.get(known.marketplaceId);
        marketplaces.push({
            country: known.country,
            region: known.region,
            marketplaceId: known.marketplaceId,
            primary: sp.isPrimary === true,
            sellingPartnerId: text(sp.sellingPartnerId),
            sellerName: text(sp.sellerName),
            spiRefreshToken: text(sp.refreshToken),
            spApiCredentials: CREDENTIALS.includes(sp.credentials) ? sp.credentials : 'bidbison',
            spNeedsReconnect: sp.needsReconnect === true,
            adsRefreshToken: ad ? text(ad.refreshToken) : null,
            adsProfile: ad ? {
                profileId: String(ad.profileId),
                countryCode: fromAmazonCountryCode(ad.countryCode) || known.country,
                currencyCode: text(ad.currencyCode),
                name: text(ad.accountName),
                type: text(ad.accountType),
                sellerId: text(ad.accountInfoId),
                timezone: text(ad.timezone),
            } : undefined,
            adsNeedsReconnect: ad ? ad.needsReconnect === true : false,
        });
    }
    for (const ad of ads) {
        const known = marketplaceById(ad?.marketplaceId);
        if (known && !seen.has(known.marketplaceId)) skipped.push({ country: known.country, reason: 'Amazon Ads without Seller Central' });
    }
    // Exactly one main marketplace: BidBison's, else the first.
    if (marketplaces.length && !marketplaces.some((m) => m.primary)) marketplaces[0].primary = true;
    let primarySeen = false;
    for (const m of marketplaces) { if (m.primary && primarySeen) m.primary = false; if (m.primary) primarySeen = true; }
    return { marketplaces, skipped };
}

const summaryOf = (marketplaces) => marketplaces.map((m) => ({
    country: m.country, region: m.region, primary: m.primary, ads: Boolean(m.adsRefreshToken && m.adsProfile?.profileId),
}));

/** True when the person already has a Seller Central connection in SellerQI (then nothing is copied or offered). */
async function hasOwnConnection(userId) {
    const [seller, grant] = await Promise.all([
        // $elemMatch: one marketplace with a token is enough ($nin on the array field itself would fail when ANY entry has none).
        Seller.exists({ User: userId, sellerAccount: { $elemMatch: { spiRefreshToken: { $nin: [null, ''] } } } }),
        RegionGrant.exists({ User: userId, spiRefreshToken: { $nin: [null, ''] } }),
    ]);
    return Boolean(seller || grant);
}

/**
 * Keeps a moved customer's connections for later (the move script). Starts nothing.
 * @returns 'stored' | 'none' (nothing usable) | 'has_own' (already connected here) | 'accepted' (already turned on)
 */
async function storeConnections({ userId, appUserRef, connections }) {
    const current = await MovedConnection.findOne({ userId }).select('status').lean();
    if (current && ['accepted', 'activating'].includes(current.status)) return 'accepted';
    if (await hasOwnConnection(userId)) return 'has_own';
    const { marketplaces, skipped } = toMarketplaces(connections);
    if (!marketplaces.length) return 'none';
    await MovedConnection.updateOne(
        { userId, status: { $nin: ['accepted', 'activating'] } },
        { $set: { appUserRef: appUserRef ? String(appUserRef) : null, status: 'offered', marketplaces, summary: summaryOf(marketplaces), skipped, copiedAt: new Date() } },
        { upsert: true }
    );
    return 'stored';
}

/**
 * Whether the copied connections of a customer moved from Refunzo still work there. They came from Refunzo, so once Refunzo says
 * none of the person's connections works (Amazon refuses it, or it could not be renewed), using them here would fail too.
 * true = they no longer work; false = they work, or Refunzo could not say (then the offer stays as before).
 */
async function refunzoCopyBroken(userId) {
    const User = require('../../models/user-auth/userModel.js');
    const user = await User.findById(userId).select('movedFrom').lean();
    if (user?.movedFrom !== 'refunzo') return false;
    const { AppLaunchService } = require('./AppLaunchService.js');
    const answer = await new AppLaunchService().deps.appDataStatus(userId, 'refunzo');
    return answer?.amazon === 'reconnect';
}

/**
 * What the services page shows: { offer, status, marketplaces } (offer = ask "Want your dashboard too?"). A customer moved from
 * Refunzo whose copied connection no longer works is not offered it (status 'reconnect'): the page asks them to connect Amazon.
 * deps.refunzoCopyBroken is for tests.
 */
async function offerFor(userId, deps = {}) {
    const doc = await MovedConnection.findOne({ userId }).select('status summary connected skipped').lean();
    if (!doc) return { offer: false, status: null, marketplaces: [] };
    if (doc.status === 'offered' && await hasOwnConnection(userId)) return { offer: false, status: 'has_own', marketplaces: [] };
    if (doc.status === 'offered' && await (deps.refunzoCopyBroken || refunzoCopyBroken)(userId)) return { offer: false, status: 'reconnect', marketplaces: [] };
    return {
        offer: doc.status === 'offered',
        status: doc.status,
        marketplaces: doc.summary || [],
        connected: doc.connected || [],
        skipped: doc.skipped || [],
    };
}

/** Starts the first fetches; a queue error is logged, not thrown (the connections are written; it is started again on the next yes or by the daily run). */
async function startSafely(onboarding, userId) {
    try {
        return (await onboarding.startFetches({ userId, scope: 'all' })).started || [];
    } catch (error) {
        logger.error(`[MovedDashboard] first fetch could not start for ${userId}: ${error.message}`);
        return [];
    }
}

/**
 * The customer said yes: write their connections where SellerQI reads them and start the first fetch.
 * Answers { status: 'accepted', connected, skipped, started }.
 */
async function accept(userId, deps = {}) {
    const onboarding = deps.onboarding || require('../Onboarding/multiMarketplaceOnboarding.js');
    // The dashboard is on: BidBison and Refunzo keep fetching this person's accounts where eStore Factory serves them
    // (ServedAccounts.js; a Lite plan is served nowhere). Never throws.
    const served = deps.markServed || ((id) => require('./ServedAccounts.js').markServed(id));
    const scheduling = deps.scheduling || require('../BackgroundJobs/UserSchedulingService.js').UserSchedulingService;

    const now = Date.now();
    const doc = await MovedConnection.findOneAndUpdate(
        { userId, $or: [{ status: 'offered' }, { status: 'activating', updatedAt: { $lt: new Date(now - STALE_ACTIVATING_MS) } }] },
        { $set: { status: 'activating' } },
        { new: true }
    ).select('+marketplaces').lean();
    if (!doc) {
        const current = await MovedConnection.findOne({ userId }).select('status connected skipped').lean();
        // Already on: asking again only (re)starts any first fetch that is not running (safe to repeat).
        if (current?.status === 'accepted') {
            return { status: 'accepted', connected: current.connected || [], skipped: current.skipped || [], started: await startSafely(onboarding, userId) };
        }
        if (current?.status === 'activating') throw new ApiError(409, 'Your dashboard is already being turned on.');
        throw new ApiError(404, 'There is no Amazon connection to use. Please connect your Amazon account.');
    }
    const back = () => MovedConnection.updateOne({ userId, status: 'activating' }, { $set: { status: 'offered' } });

    try {
        if (doc.marketplaces.some((m) => m.spApiCredentials === 'bidbison') && !spApiCredentials.bidbisonConfigured()) {
            throw new ApiError(503, 'Your dashboard cannot be turned on yet. Please try again later.');
        }
        // Connected here already (by themselves, or a "yes" that stopped after writing): only make sure fetching runs.
        if (await hasOwnConnection(userId)) {
            const started = await startSafely(onboarding, userId);
            await MovedConnection.updateOne({ userId }, { $set: { status: 'accepted', acceptedAt: new Date(), marketplaces: [] } });
            await served(userId);
            return { status: 'accepted', connected: [], skipped: [], started };
        }

        const seller = await onboarding.ensureSellerDoc(userId);
        const connected = [];
        const skipped = [...(doc.skipped || [])];
        const usable = doc.marketplaces.filter((m) => {
            if (m.spNeedsReconnect) { skipped.push({ country: m.country, reason: 'Seller Central needs reconnecting' }); return false; }
            return true;
        });
        // The main marketplace's region first, so it is the one the dashboard opens on.
        const regions = [...new Set(usable.sort((a, b) => Number(b.primary) - Number(a.primary)).map((m) => m.region))];
        const primaryTaken = Boolean(await RegionGrant.exists({ User: userId, primaryCountry: { $ne: null } }));

        for (const region of regions) {
            const inRegion = usable.filter((m) => m.region === region);
            const lead = inRegion.find((m) => m.primary) || inRegion[0];
            const withAds = inRegion.filter((m) => m.adsRefreshToken && !m.adsNeedsReconnect && m.adsProfile?.profileId);
            const grant = {
                sellingPartnerId: lead.sellingPartnerId || null,
                spiRefreshToken: lead.spiRefreshToken,
                spApiCredentials: lead.spApiCredentials,
                participations: inRegion.map((m) => ({ country: m.country, marketplaceId: m.marketplaceId, name: m.country })),
                discoveryFailed: false,
                ...(withAds.length ? { adsRefreshToken: withAds[0].adsRefreshToken, adsProfiles: withAds.map((m) => m.adsProfile) } : {}),
            };
            const primary = inRegion.find((m) => m.primary);
            if (primary && !primaryTaken) {
                grant.primaryCountry = primary.country;
                grant.plannedCountries = [...new Set([primary.country, ...usable.map((m) => m.country)])];
            }
            await RegionGrant.updateOne({ User: userId, region }, { $set: grant }, { upsert: true });

            for (const m of inRegion) {
                const ads = m.adsRefreshToken && !m.adsNeedsReconnect && m.adsProfile?.profileId;
                try {
                    await onboarding.upsertMarketplace(seller._id, m.country, region, {
                        spiRefreshToken: m.spiRefreshToken,
                        spApiCredentials: m.spApiCredentials,
                        ...(m.sellingPartnerId ? { selling_partner_id: m.sellingPartnerId } : {}),
                        // countryCode holds the Ads currency (historical name, see saveAdsProfiles).
                        ...(ads ? { adsRefreshToken: m.adsRefreshToken, ProfileId: m.adsProfile.profileId, countryCode: m.adsProfile.currencyCode } : {}),
                    });
                    connected.push(m.country);
                    if (m.adsRefreshToken && !ads) skipped.push({ country: m.country, reason: 'Amazon Ads needs reconnecting' });
                } catch (error) {
                    if (error?.code === 11000) skipped.push({ country: m.country, reason: 'This Amazon account is already connected to another account' });
                    else throw error;
                }
            }
        }

        if (!connected.length) {
            await MovedConnection.updateOne({ userId }, { $set: { status: 'unusable', skipped, marketplaces: [] } });
            const error = new ApiError(409, "We couldn't use your Amazon connection. Please connect your Amazon account.");
            error.code = 'CONNECT_AMAZON';
            throw error;
        }

        try {
            await scheduling.updateUserSellerAccounts(userId);
        } catch (error) {
            logger.error(`[MovedDashboard] schedule update failed for ${userId}: ${error.message}`);
        }
        const started = await startSafely(onboarding, userId);
        // Done: the tokens now live where SellerQI reads them, so this copy goes.
        await MovedConnection.updateOne({ userId }, { $set: { status: 'accepted', acceptedAt: new Date(), connected, skipped, marketplaces: [] } });
        logger.info(`[MovedDashboard] ${userId} turned the dashboard on: ${connected.join(', ')}`);
        await served(userId);
        return { status: 'accepted', connected, skipped, started };
    } catch (error) {
        if (error?.code !== 'CONNECT_AMAZON') await back();
        throw error;
    }
}

module.exports = { toMarketplaces, storeConnections, offerFor, accept, hasOwnConnection, refunzoCopyBroken };
