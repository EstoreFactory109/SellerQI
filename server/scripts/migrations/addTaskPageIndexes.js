/**
 * Migration: the indexes the Tasks page needs to be served a page at a time (TaskPageService).
 *
 *  - task_page_order: the page's order (TaskSortFields.TASK_PAGE_SORT) within a marketplace, so a
 *    page of 50 reads 50 tasks instead of sorting the marketplace;
 *  - task_page_group: one issue type within a marketplace (deep links from the Dashboard).
 *
 * Not declared on the schema: Mongoose's autoIndex would then build them on any process start.
 * Run once, after backfillTaskSortFields.js. Dry run by default.
 *   node server/scripts/migrations/addTaskPageIndexes.js            # dry run
 *   node server/scripts/migrations/addTaskPageIndexes.js --confirm  # build
 */
const INDEXES = [
    {
        key: { userId: 1, country: 1, region: 1, priorityRank: 1, sortAmount: -1, impactWeight: -1, effortMinutes: 1, taskId: 1 },
        options: { name: 'task_page_order' },
    },
    {
        key: { userId: 1, country: 1, region: 1, groupKey: 1 },
        options: { name: 'task_page_group' },
    },
];

async function main() {
    require('dotenv').config();
    const mongoose = require('mongoose');
    const dbConsts = require('../../config/config.js');
    const confirm = process.argv.includes('--confirm');
    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`, { autoIndex: false });
    console.log(`DB: ${dbConsts.dbName}${confirm ? ' - BUILDING' : ' (dry run - pass --confirm to build)'}`);

    const collection = mongoose.connection.db.collection('taskitems');
    const existing = new Set((await collection.indexes()).map((i) => i.name));
    for (const { key, options } of INDEXES) {
        if (existing.has(options.name)) {
            console.log(`  ✓ ${options.name} already exists`);
            continue;
        }
        if (!confirm) {
            console.log(`  - ${options.name} would be built`);
            continue;
        }
        const started = Date.now();
        await collection.createIndex(key, options);
        console.log(`  ✓ built ${options.name} in ${Date.now() - started} ms`);
    }
    await mongoose.disconnect();
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { INDEXES };
