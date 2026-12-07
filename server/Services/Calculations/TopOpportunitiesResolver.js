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
 *  - a card whose group is gone (no open task left) is dropped; the others get today's amount, count
 *    and title, and their prose is rewritten when the amount changed (old dollar figures in AI text
 *    would contradict the card);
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
        const changed = cents(group.totalAmount) !== cents(card.amount);
        const regenerated = changed ? buildDeterministic([group], 1, country)[0] : null;
        kept.push({
            ...card,
            amount: group.totalAmount,
            count: group.count,
            title: group.title || card.title,
            ...(regenerated ? { why: regenerated.why } : {}),
        });
    }
    // Live groups worth more than a card on the list, or free slots: bring them in. Replacing the
    // cheapest card keeps the list at MAX_CARDS; a group that is not shown is never worth more than
    // what is.
    const shown = new Set(kept.map((c) => c.candidateId));
    const extras = liveGroups.filter((g) => !shown.has(g.id) && Number(g.count) > 0);
    let changed = kept.length !== (Array.isArray(stored.opportunities) ? stored.opportunities.length : 0);
    for (const g of extras) {
        const card = buildDeterministic([g], 1, country)[0];
        if (kept.length < MAX_CARDS) { kept.push(card); changed = true; continue; }
        let min = 0;
        for (let i = 1; i < kept.length; i++) if (Number(kept[i].amount) < Number(kept[min].amount)) min = i;
        if (Number(g.totalAmount) > Number(kept[min].amount)) { kept[min] = card; changed = true; }
    }
    // The set changed: order by the live ranking (the same order the Tasks page ranks by). An unchanged
    // set keeps its stored (AI) order.
    if (changed) {
        const order = new Map(liveGroups.map((g, i) => [g.id, i]));
        kept.sort((a, b) => (order.get(a.candidateId) ?? 1e9) - (order.get(b.candidateId) ?? 1e9));
    }
    out.opportunities = kept.slice(0, MAX_CARDS).map((c, i) => ({ ...c, rank: i + 1 }));
    out.totalEstimatedRecovery = cents(out.opportunities.reduce((sum, o) => sum + (Number(o.amount) || 0), 0));
    out.refreshedLive = true;
    return out;
}

/**
 * The Dashboard's "Top things to fix" for one marketplace: the stored AI ranking when the
 * scheduled pipeline has produced one, else the same deterministic ranking computed on the fly.
 *
 * Lifted out of PageWiseDataController.getTopOpportunities so the combined (all-marketplaces)
 * Dashboard gets exactly the list each single-marketplace Dashboard shows.
 *
 * @returns {Promise<{ data: Object, message: string }>}
 */
const getTopOpportunitiesForMarketplace = async (userId, country, region) => {
    const TopOpportunitiesService = require('../AI/TopOpportunitiesService.js');
    const stored = await TopOpportunitiesService.getTopOpportunities(userId, country, region);
    if (stored) {
        // Today's money, not the scheduled record's (see refreshStoredOpportunities). Any failure here
        // leaves the stored record as it was, flagged, rather than failing the Dashboard.
        try {
            const TaskGroups = require('./TaskOpportunityGroupsService.js');
            const [ranked, rollup] = await Promise.all([
                TaskGroups.getTaskOpportunityGroups(userId, country, region),
                TaskGroups.getTopProductsToFix(userId, country, region),
            ]);
            const plain = typeof stored.toObject === 'function' ? stored.toObject() : stored;
            const data = refreshStoredOpportunities({
                stored: plain,
                liveGroups: ranked && ranked.success ? ranked.groups : null,
                liveTotalRecoverableAmount: ranked && ranked.success ? ranked.totalRecoverableAmount : undefined,
                rollup,
                country,
                buildDeterministic: TopOpportunitiesService.buildDeterministicSelections,
            });
            return { data, message: 'Top opportunities fetched successfully' };
        } catch (err) {
            return { data: { ...(typeof stored.toObject === 'function' ? stored.toObject() : stored), headlineStale: true }, message: 'Top opportunities fetched successfully' };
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
    };
};

module.exports = { getTopOpportunitiesForMarketplace, refreshStoredOpportunities };
