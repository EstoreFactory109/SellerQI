/**
 * Recompute IssueSummary.totalActiveProducts from the products stored today, so the Issues numbers
 * use the shared definition right away instead of at each account's next integration:
 *   active products = distinct ASINs with at least one Active listing (shared/productCounts.js).
 *
 * DB only (no Amazon calls, no Redis). Dry run by default - prints what would change.
 *   node server/scripts/backfillActiveProductCounts.js            # dry run
 *   node server/scripts/backfillActiveProductCounts.js --confirm  # write
 * Safe to run again: rows already on the new definition are skipped.
 */
async function main() {
  require('dotenv').config();
  const mongoose = require('mongoose');
  const dbConsts = require('../config/config.js');
  const IssueSummary = require('../models/system/IssueSummaryModel.js');
  const Seller = require('../models/user-auth/sellerCentralModel.js');
  const { summarizeProducts } = require('../shared/productCounts.js');

  const confirm = process.argv.includes('--confirm');
  await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
  console.log(`DB: ${dbConsts.dbName}${confirm ? ' - WRITING' : ' (dry run - pass --confirm to write)'}`);

  const summaries = await IssueSummary.find({}).select('User country region totalActiveProducts').lean();
  let changed = 0; let same = 0; let missing = 0;
  for (const s of summaries) {
    const seller = await Seller.findOne({ User: s.User }).select('sellerAccount.country sellerAccount.region sellerAccount.products.asin sellerAccount.products.status sellerAccount.products.quantity').lean();
    const acct = (seller?.sellerAccount || []).find((a) => a.country === s.country && a.region === s.region);
    if (!acct) { missing += 1; continue; }
    const active = summarizeProducts(acct.products).activeProducts;
    if (active === (s.totalActiveProducts || 0)) { same += 1; continue; }
    changed += 1;
    console.log(`${s.User} ${s.country}/${s.region}: ${s.totalActiveProducts || 0} -> ${active}`);
    if (confirm) await IssueSummary.updateOne({ _id: s._id }, { $set: { totalActiveProducts: active } });
  }
  console.log(`${summaries.length} summaries: ${changed} ${confirm ? 'updated' : 'would change'}, ${same} already correct, ${missing} without a matching marketplace.`);
  await mongoose.disconnect();
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
