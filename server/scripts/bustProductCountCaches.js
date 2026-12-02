/**
 * Delete the cached pages that show product counts, for every user, so the new "products vs listings"
 * numbers appear now instead of when each cache entry expires (up to an hour). The pages rebuild on
 * the next visit. Touches production Redis - dry run by default (lists how many keys match).
 *   node server/scripts/bustProductCountCaches.js            # dry run
 *   node server/scripts/bustProductCountCaches.js --confirm  # delete
 */
const PAGE_TYPES = [
  'dashboard', 'dashboard-phase1', 'dashboard-phase2', 'dashboard-summary', 'dashboard-marketplaces', 'navbar',
  'your-products', 'your-products-v2-initial', 'your-products-v2-products', 'your-products-v3-summary',
  'your-products-v3-active', 'your-products-v3-inactive', 'your-products-v3-incomplete', 'your-products-v3-non-sellable',
  'your-products-v3-without-aplus', 'your-products-v3-not-targeted-in-ads', 'your-products-v3-optimization',
  'issues', 'issues-summary', 'issues-products', 'issues-by-product', 'account-history',
  'top4-products', 'top-priority-products', 'top-products', 'product-checker',
];
const EXTRA_PATTERNS = ['dash_snapshot:*'];

async function main() {
  require('dotenv').config();
  const { connectRedis } = require('../config/redisConn.js');
  const confirm = process.argv.includes('--confirm');
  const client = await connectRedis();
  const patterns = [...PAGE_TYPES.map((t) => `analyse_data:${t}:*`), ...EXTRA_PATTERNS];
  let total = 0;
  for (const match of patterns) {
    const keys = [];
    for await (const key of client.scanIterator({ MATCH: match, COUNT: 500 })) keys.push(...(Array.isArray(key) ? key : [key]));
    total += keys.length;
    if (confirm && keys.length) for (let i = 0; i < keys.length; i += 500) await client.del(keys.slice(i, i + 500));
    console.log(`${match}: ${keys.length}`);
  }
  console.log(`${total} cache entries ${confirm ? 'deleted' : 'would be deleted (dry run - pass --confirm)'}.`);
  await client.quit();
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { PAGE_TYPES };
