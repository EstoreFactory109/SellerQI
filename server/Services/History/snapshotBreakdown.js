/**
 * What a weekly Account History snapshot was made of: the open tasks per category and the
 * issue types with the most open tasks. Saved with the snapshot so the history page can show
 * what rose or fell from one week to the next (the totals alone cannot say why they moved).
 */

const mongoose = require('mongoose');

const CATEGORIES = ['ranking', 'conversion', 'inventory', 'profitability', 'sponsoredAds', 'account'];
const TOP_TYPES_LIMIT = 12;

/**
 * Pure. Rows are `{ _id: { category, errorType }, count }` as the aggregate returns them.
 * Types are merged after normalising (the same issue can carry several raw errorType spellings).
 * @param {Array} rows
 * @param {{ normalize?: Function, label?: Function, limit?: number }} [helpers]
 * @returns {{ byCategory: object, topTypes: Array<{category:string, errorType:string, label:string, count:number}> }}
 */
function breakdownFromRows(rows, helpers = {}) {
    const normalize = helpers.normalize || ((t) => String(t || 'unknown'));
    const label = helpers.label || ((category, type) => `${category}: ${type}`);
    const limit = helpers.limit || TOP_TYPES_LIMIT;

    const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
    const types = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
        const category = row?._id?.category;
        const count = Number(row?.count) || 0;
        if (!CATEGORIES.includes(category) || count <= 0) continue;
        byCategory[category] += count;
        const errorType = normalize(row._id.errorType);
        const key = `${category}:${errorType}`;
        const prev = types.get(key);
        if (prev) prev.count += count;
        else types.set(key, { category, errorType, label: label(category, errorType), count });
    }
    const topTypes = [...types.values()]
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, limit);
    return { byCategory, topTypes };
}

/** The breakdown for one marketplace; `null` when it cannot be read (no DB connection / error). */
async function loadSnapshotBreakdown(userId, country, region) {
    if (mongoose.connection.readyState !== 1) return null;
    try {
        const TaskItem = require('../../models/MCP/TaskItemModel.js');
        const { normalizeErrorType } = require('../Calculations/TaskPrioritizationService.js');
        const { getGroupCopy } = require('../Calculations/TaskOpportunityGroupsService.js');
        // aggregate() does not cast a string id.
        const id = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;
        const rows = await TaskItem.aggregate([
            { $match: { ...TaskItem.scopeFilter(id, country, region), status: { $in: TaskItem.OPEN_STATUSES } } },
            { $group: { _id: { category: '$errorCategory', errorType: '$errorType' }, count: { $sum: 1 } } },
        ]);
        return breakdownFromRows(rows, {
            normalize: normalizeErrorType,
            label: (category, type) => getGroupCopy(category, type).title,
        });
    } catch (e) {
        return null;
    }
}

module.exports = { breakdownFromRows, loadSnapshotBreakdown, CATEGORIES, TOP_TYPES_LIMIT };
