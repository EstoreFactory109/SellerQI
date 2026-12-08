/**
 * Store the Tasks page's sort and filter keys (TaskSortFields) on every existing task, so the page
 * can be served a page at a time (TaskPageService). New and changed tasks get them when written;
 * the page also fills a marketplace on its first visit, but on a big account that first visit
 * would wait ~5 s for it, so run this once after deploying.
 *
 * DB only (no Amazon calls, no Redis). Dry run by default - prints how many tasks need the keys.
 *   node server/scripts/backfillTaskSortFields.js            # dry run
 *   node server/scripts/backfillTaskSortFields.js --confirm  # write, 1,000 tasks per batch
 * Safe to run again: tasks already on the current version are skipped.
 */
async function main() {
    require('dotenv').config();
    const mongoose = require('mongoose');
    const dbConsts = require('../config/config.js');
    const TaskItem = require('../models/MCP/TaskItemModel.js');
    const { fillSortFields } = require('../Services/Calculations/TaskPageService.js');
    const { SORT_FIELDS_VERSION } = require('../Services/Calculations/TaskSortFields.js');

    const confirm = process.argv.includes('--confirm');
    // No autoIndex: this script must not build the schema's indexes as a side effect.
    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`, { autoIndex: false });
    console.log(`DB: ${dbConsts.dbName}${confirm ? ' - WRITING' : ' (dry run - pass --confirm to write)'}`);

    const marketplaces = await TaskItem.aggregate([
        { $match: { $or: [{ sortFieldsVersion: { $exists: false } }, { sortFieldsVersion: { $lt: SORT_FIELDS_VERSION } }] } },
        { $group: { _id: { userId: '$userId', country: '$country', region: '$region' }, n: { $sum: 1 } } },
        { $sort: { n: -1 } },
    ]).allowDiskUse(true);
    const total = marketplaces.reduce((s, m) => s + m.n, 0);
    console.log(`${total} tasks in ${marketplaces.length} marketplaces need the keys.`);

    if (confirm) {
        let done = 0;
        for (const m of marketplaces) {
            const started = Date.now();
            const filled = await fillSortFields({ userId: m._id.userId, country: m._id.country, region: m._id.region });
            done += filled;
            console.log(`${m._id.country}/${m._id.region}: ${filled} tasks in ${Date.now() - started} ms (${done}/${total})`);
        }
    }
    await mongoose.disconnect();
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
