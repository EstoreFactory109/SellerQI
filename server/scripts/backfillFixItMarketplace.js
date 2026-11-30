/**
 * Give older Fix it records the marketplace they were bought for, so the per-marketplace
 * rules (Services/Stripe/FixItAvailability.js) see them:
 *
 *   FixItSubscription without country → its checkout's FixItPurchase, else the seller's first
 *                                       connected marketplace.
 *   FixItPurchase (renewal) without country → its subscription's.
 *   FixItPurchase (Trial) without country → the seller's first connected marketplace.
 *
 * Safe to run again: only rows with no country are touched.
 * Dry run by default. Prints what would change and changes nothing.
 *
 * Usage (from repo root):
 *   node server/scripts/backfillFixItMarketplace.js
 *   node server/scripts/backfillFixItMarketplace.js --apply
 *
 * Requires DB_URI and DB_NAME in .env (same as the app).
 */

require('dotenv').config();

const mongoose = require('mongoose');
const dbConsts = require('../config/config.js');
const FixItPurchase = require('../models/system/FixItPurchaseModel.js');
const FixItSubscription = require('../models/system/FixItSubscriptionModel.js');
const Seller = require('../models/user-auth/sellerCentralModel.js');

const apply = process.argv.includes('--apply');

const firstMarketplaceCache = new Map();
const sellerMarketplace = async (userId) => {
    const key = String(userId);
    if (!firstMarketplaceCache.has(key)) {
        const seller = await Seller.findOne({ User: userId }).select('sellerAccount.country sellerAccount.region').lean();
        const account = (seller?.sellerAccount || []).find((a) => a?.country && a?.region);
        firstMarketplaceCache.set(key, account ? { country: account.country, region: account.region } : null);
    }
    return firstMarketplaceCache.get(key);
};

const missing = { $or: [{ country: null }, { country: { $exists: false } }] };

async function main() {
    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
    console.log(`DB: ${dbConsts.dbName}${apply ? '' : ' (dry run — pass --apply to write)'}`);
    const counts = { subscriptions: 0, renewals: 0, trials: 0, unresolved: 0 };

    // 1. Subscriptions first: renewals copy from them.
    for (const sub of await FixItSubscription.find(missing).lean()) {
        const first = await FixItPurchase.findOne({ stripeSubscriptionId: sub.stripeSubscriptionId, country: { $ne: null } })
            .sort({ createdAt: 1 }).select('country region').lean();
        const where = first?.country ? first : await sellerMarketplace(sub.userId);
        if (!where) { counts.unresolved += 1; console.log(`  ? subscription ${sub.stripeSubscriptionId}: no marketplace found`); continue; }
        console.log(`  subscription ${sub.stripeSubscriptionId} (${sub.packageId}) → ${where.country} (${where.region})`);
        if (apply) await FixItSubscription.updateOne({ _id: sub._id, ...missing }, { $set: { country: where.country, region: where.region } });
        counts.subscriptions += 1;
    }

    // 2. Monthly purchases (first month and renewals) without one.
    for (const p of await FixItPurchase.find({ ...missing, stripeSubscriptionId: { $ne: null } }).lean()) {
        const sub = await FixItSubscription.findOne({ stripeSubscriptionId: p.stripeSubscriptionId }).select('country region userId').lean();
        const where = sub?.country ? sub : await sellerMarketplace(p.userId);
        if (!where) { counts.unresolved += 1; console.log(`  ? purchase ${p._id}: no marketplace found`); continue; }
        console.log(`  purchase ${p._id} (${p.packageId}, month ${p.period || 1}) → ${where.country} (${where.region})`);
        if (apply) await FixItPurchase.updateOne({ _id: p._id, ...missing }, { $set: { country: where.country, region: where.region } });
        counts.renewals += 1;
    }

    // 3. One-time purchases (Trials) without one.
    for (const p of await FixItPurchase.find({ ...missing, stripeSubscriptionId: null }).lean()) {
        const where = await sellerMarketplace(p.userId);
        if (!where) { counts.unresolved += 1; console.log(`  ? purchase ${p._id}: no marketplace found`); continue; }
        console.log(`  purchase ${p._id} (${p.packageId}, ${p.status}) → ${where.country} (${where.region})`);
        if (apply) await FixItPurchase.updateOne({ _id: p._id, ...missing }, { $set: { country: where.country, region: where.region } });
        counts.trials += 1;
    }

    console.log(`${apply ? 'Updated' : 'Would update'}: ${counts.subscriptions} subscriptions, ${counts.renewals} monthly purchases, ${counts.trials} one-time purchases; ${counts.unresolved} unresolved.`);
}

main()
    .catch((error) => { console.error(error); process.exitCode = 1; })
    .finally(() => mongoose.disconnect());
