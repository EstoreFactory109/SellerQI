const MAX_CARDS = 6;
const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * The stored record is rebuilt only on a schedule, so its figures can be days old (it kept a card
 * for a task that had since been closed, and missed ads waste found afterwards). Money on screen must
 * be today's: re-price the stored cards from the LIVE task groups and put the live account-wide
 * figures on top.
 *
 *  - task total (totalRecoverableAmount): every open task amount, matching the Tasks page;
 *  - internal rollup (potentialProfitImpact, capitalTiedUp): per-ASIN rollup, never the sum of the cards;
 *  - a card whose group is gone (no open task left) is dropped; the others get today's amount, count,
 *    title and the plain "N item(s) affected, with about $X recoverable" line (AI prose was vague
 *    and could quote old dollar figures);
 *  - cards are always in the live ranking order, biggest first, as the Dashboard box promises;
 *  - free slots or a live group worth more than the cheapest card: bring it in (up to MAX_CARDS).
 *
 * Pure: `buildDeterministic(groups, limit, country)` is TopOpportunitiesService.buildDeterministicSelections.
 */
function refreshStoredOpportunities({ stored, liveGroups, liveTotalRecoverableAmount, rollup, country, buildDeterministic }) {
    const out = { ...stored };
    if (typeof liveTotalRecoverableAmount === 'number' && Number.isFinite(liveTotalRecoverableAmount)) {
        out.totalRecoverableAmount = cents(liveTotalRecoverableAmount);
    }
    if (rollup && rollup.success) {
        out.potentialProfitImpact = cents(rollup.potentialProfitImpact);
        out.lostSalesAtRisk = cents(rollup.lostSalesAtRisk);
        out.oneTimeRecoverable = cents(rollup.oneTimeRecoverable);
        out.capitalTiedUp = cents(rollup.capitalTiedUp);
        out.headlineStale = false;
    } else {
        out.headlineStale = true; // keep the stored figure, but say it may be old
    }
    if (!Array.isArray(liveGroups)) return out;

    const byId = new Map(liveGroups.map((g) => [g.id, g]));
    const kept = [];
    for (const card of Array.isArray(stored.opportunities) ? stored.opportunities : []) {
        const group = byId.get(card.candidateId);
        if (!group || !(Number(group.count) > 0)) continue; // no open task behind it any more
        const regenerated = buildDeterministic([group], 1, country)[0];
        kept.push({
            ...card,
            amount: group.totalAmount,
            count: group.count,
            title: group.title || card.title,
            ...(regenerated && regenerated.why ? { why: regenerated.why } : {}),
        });
    }
    // Live groups worth more than a card on the list, or free slots: bring them in. Replacing the
    // cheapest card keeps the list at MAX_CARDS; a group that is not shown is never worth more than
    // what is.
    const shown = new Set(kept.map((c) => c.candidateId));
    const extras = liveGroups.filter((g) => !shown.has(g.id) && Number(g.count) > 0);
    for (const g of extras) {
        const card = buildDeterministic([g], 1, country)[0];
        if (kept.length < MAX_CARDS) { kept.push(card); continue; }
        let min = 0;
        for (let i = 1; i < kept.length; i++) if (Number(kept[i].amount) < Number(kept[min].amount)) min = i;
        if (Number(g.totalAmount) > Number(kept[min].amount)) kept[min] = card;
    }
    // Always the live ranking order (biggest first, the order the Tasks page uses). Keeping the
    // stored AI order when the set was unchanged showed $255 above $379 on Buoy Up.
    const order = new Map(liveGroups.map((g, i) => [g.id, i]));
    kept.sort((a, b) => (order.get(a.candidateId) ?? 1e9) - (order.get(b.candidateId) ?? 1e9));
    out.opportunities = kept.slice(0, MAX_CARDS).map((c, i) => ({ ...c, rank: i + 1 }));
    out.totalEstimatedRecovery = cents(out.opportunities.reduce((sum, o) => sum + (Number(o.amount) || 0), 0));
    out.refreshedLive = true;
    return out;
}

const toPlain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc);

// Largest account (open tasks) still built live on page load. Above this the page serves the saved
// copy: building live walks every open task twice (14-16 s on a 25k-45k task account).
const LIVE_MAX_TASKS = Number(process.env.TOP_OPPS_LIVE_MAX_TASKS) || 2000;

/**
 * The list built live from the open tasks: the stored record re-priced (refreshStoredOpportunities)
 * when there is one, else the deterministic ranking. `saveable` says the result is complete enough
 * to be saved as the current copy (no failed step behind it).
 *
 * @returns {Promise<{ data: Object, message: string, saveable: boolean }>}
 */
async function buildLiveOpportunities(userId, country, region, stored) {
    const TopOpportunitiesService = require('../AI/TopOpportunitiesService.js');
    if (stored) {
        // Today's money, not the scheduled record's (see refreshStoredOpportunities). Any failure here
        // leaves the stored record as it was, flagged, rather than failing the Dashboard.
        try {
            const TaskGroups = require('./TaskOpportunityGroupsService.js');
            const [ranked, rollup] = await Promise.all([
                TaskGroups.getTaskOpportunityGroups(userId, country, region),
                TaskGroups.getTopProductsToFix(userId, country, region),
            ]);
            const data = refreshStoredOpportunities({
                stored,
                liveGroups: ranked && ranked.success ? ranked.groups : null,
                liveTotalRecoverableAmount: ranked && ranked.success ? ranked.totalRecoverableAmount : undefined,
                rollup,
                country,
                buildDeterministic: TopOpportunitiesService.buildDeterministicSelections,
            });
            if (ranked && ranked.success) data.issuesConsidered = ranked.tasksConsidered;
            return {
                data,
                message: 'Top opportunities fetched successfully',
                saveable: !!(ranked && ranked.success && data.refreshedLive && !data.headlineStale),
            };
        } catch (err) {
            return { data: { ...stored, headlineStale: true }, message: 'Top opportunities fetched successfully', saveable: false };
        }
    }

    // Nothing stored yet (e.g. account synced before this feature shipped).
    // Serve the deterministic ranking so the page still has content.
    //
    // This MUST use the same task-derived groups as the stored path. Most
    // accounts have nothing stored, so if this fell back to a different source
    // the dashboard would disagree with the Tasks page for almost everyone.
    const TaskOpportunityGroupsService = require('./TaskOpportunityGroupsService.js');
    const ranked = await TaskOpportunityGroupsService.getTaskOpportunityGroups(userId, country, region);

    if (!ranked.success) {
        return {
            data: {
                opportunities: [],
                candidatesConsidered: 0,
                issuesConsidered: 0,
                totalRecoverableAmount: 0,
                totalEstimatedRecovery: 0,
                usedFallback: true,
                fallbackReason: ranked.error || 'No tasks available for this account'
            },
            message: 'No top opportunities available yet',
            saveable: false,
        };
    }

    const { getCurrencyCode } = require('../../utils/marketplaceCurrency.js');
    // Pass country so money in the generated prose uses the marketplace's
    // own currency rather than defaulting to dollars.
    const opportunities = TopOpportunitiesService.buildDeterministicSelections(ranked.groups, undefined, country);

    // Headline figures come from the per-ASIN rollup, never from summing groups.
    const rollup = await TaskOpportunityGroupsService.getTopProductsToFix(userId, country, region);
    const accountFigures = rollup.success
        ? {
            potentialProfitImpact: rollup.potentialProfitImpact || 0,
            lostSalesAtRisk: rollup.lostSalesAtRisk || 0,
            oneTimeRecoverable: rollup.oneTimeRecoverable || 0,
            capitalTiedUp: rollup.capitalTiedUp || 0
        }
        : { potentialProfitImpact: 0, lostSalesAtRisk: 0, oneTimeRecoverable: 0, capitalTiedUp: 0 };

    return {
        data: {
            currencyCode: getCurrencyCode(country),
            opportunities,
            candidatesConsidered: ranked.groups.length,
            issuesConsidered: ranked.tasksConsidered,
            // Sum of every open task amount. This is the customer-facing account-wide
            // task total and must match the Tasks page.
            totalRecoverableAmount: ranked.totalRecoverableAmount,
            // Sum of the SHOWN opportunities only — a subset, not the headline.
            totalEstimatedRecovery: Math.round(
                opportunities.reduce((sum, o) => sum + (o.amount || 0), 0) * 100
            ) / 100,
            // Account-wide and de-duplicated per ASIN. Must come from the rollup,
            // not from summing groups: a product's profit gap already contains its
            // wasted ad spend, and that overlap crosses issue types.
            potentialProfitImpact: accountFigures.potentialProfitImpact,
            lostSalesAtRisk: accountFigures.lostSalesAtRisk,
            oneTimeRecoverable: accountFigures.oneTimeRecoverable,
            capitalTiedUp: accountFigures.capitalTiedUp,
            generatedAt: new Date(),
            source: 'api_fallback',
            usedFallback: true,
            fallbackReason: 'Not yet generated by the scheduled pipeline'
        },
        message: 'Top opportunities computed on the fly (not yet generated)',
        saveable: !!rollup.success,
    };
}

/** Save a live-built list as the current copy, so the next load reads it instead of rebuilding. */
async function saveOpportunitiesCopy(userId, country, region, data, generatedAt) {
    const TopOpportunities = require('../../models/system/TopOpportunitiesModel.js');
    const { COPY_VERSION } = require('../AI/TopOpportunitiesService.js');
    const { getCurrencyCode } = require('../../utils/marketplaceCurrency.js');
    return TopOpportunities.upsertForAccount(userId, country, region, {
        ...data,
        currencyCode: data.currencyCode || getCurrencyCode(country),
        copyVersion: COPY_VERSION,
        generatedAt,
    });
}

/**
 * Background rebuild for a large account: build live (seconds), save, then drop the cached page
 * answers (the all-marketplaces snapshot included) so the next load shows the fresh copy.
 */
async function rebuildOpportunitiesCopy(userId, country, region) {
    const TopOpportunitiesService = require('../AI/TopOpportunitiesService.js');
    const { clearSavedViewCaches } = require('./TaskViewsFreshness.js');
    const generatedAt = new Date();
    const stored = toPlain(await TopOpportunitiesService.getTopOpportunities(userId, country, region));
    const result = await buildLiveOpportunities(userId, country, region, stored);
    if (result.saveable) {
        await saveOpportunitiesCopy(userId, country, region, result.data, generatedAt);
        await clearSavedViewCaches(userId, country, region);
    }
}

async function countOpenTasks(userId, country, region) {
    const TaskItem = require('../../models/MCP/TaskItemModel.js');
    const { openTasksFilter } = require('./TaskOpportunityGroupsService.js');
    return TaskItem.countDocuments(openTasksFilter(userId, country, region));
}

/**
 * The Dashboard's "Top things to fix" for one marketplace.
 *
 * The daily job saves the list already re-priced and ordered as the page shows it
 * (TopOpportunitiesService.calculateAndStoreTopOpportunities), so the page normally just reads
 * that copy: milliseconds, whatever the account's size. Building it live walks every open task
 * twice: fine for a small account, 14-16 s for a large one.
 *
 *  - a current-format copy no task has changed since is served as it is;
 *  - otherwise a small account is built live (and that result saved for the next load);
 *  - a large account keeps its saved copy on screen (flagged awaitingRefresh) while a background
 *    rebuild saves a fresh one; a large account with no copy at all gets a "being prepared"
 *    answer at once (flagged preparing) while the background rebuild saves its first copy.
 *
 * Lifted out of PageWiseDataController.getTopOpportunities so the combined (all-marketplaces)
 * Dashboard gets exactly the list each single-marketplace Dashboard shows.
 *
 * @returns {Promise<{ data: Object, message: string }>}
 */
const getTopOpportunitiesForMarketplace = async (userId, country, region) => {
    const TopOpportunitiesService = require('../AI/TopOpportunitiesService.js');
    const { isSavedCopyFresh, refreshInBackground } = require('./TaskViewsFreshness.js');
    const { getCurrencyCode } = require('../../utils/marketplaceCurrency.js');

    const stored = toPlain(await TopOpportunitiesService.getTopOpportunities(userId, country, region));
    if (stored && (stored.copyVersion || 1) >= TopOpportunitiesService.COPY_VERSION && isSavedCopyFresh(stored)) {
        return {
            data: { ...stored, currencyCode: stored.currencyCode || getCurrencyCode(country) },
            message: 'Top opportunities fetched successfully',
        };
    }

    const key = `top-opportunities:${userId}:${country}:${region}`;
    const openTasks = stored && Number.isFinite(stored.issuesConsidered)
        ? stored.issuesConsidered
        : await countOpenTasks(userId, country, region);
    if (openTasks > LIVE_MAX_TASKS) {
        refreshInBackground(key, () => rebuildOpportunitiesCopy(userId, country, region));
        if (stored) {
            return {
                data: { ...stored, currencyCode: stored.currencyCode || getCurrencyCode(country), awaitingRefresh: true },
                message: 'Top opportunities fetched successfully',
            };
        }
        // Nothing saved yet (e.g. an account the daily job skips): building it here would hold
        // the Dashboard 20-35 s. Answer now; the page asks again once the copy is saved.
        return {
            data: {
                currencyCode: getCurrencyCode(country),
                opportunities: [],
                issuesConsidered: openTasks,
                preparing: true,
                awaitingRefresh: true,
                usedFallback: true,
                fallbackReason: 'Being prepared',
            },
            message: 'Top opportunities are being prepared',
        };
    }

    const generatedAt = new Date();
    const { saveable, ...result } = await buildLiveOpportunities(userId, country, region, stored);
    if (saveable) {
        refreshInBackground(key, () => saveOpportunitiesCopy(userId, country, region, result.data, generatedAt));
    }
    return result;
};

module.exports = { getTopOpportunitiesForMarketplace, refreshStoredOpportunities, rebuildOpportunitiesCopy, LIVE_MAX_TASKS };
