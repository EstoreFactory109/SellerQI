/**
 * Mark every existing SP-API (Seller Central) connection as made with the OLD credential set.
 *
 * SellerQI has two SP-API credential sets (Services/Sp_API/config.js): the old one (SPAPI_CLIENT_ID / SECRET), which
 * every connection made so far used, and the new one (SPAPI_NEW_CLIENT_ID / SECRET) for new connections and
 * reconnects. A refresh token only works with the set that made it, so each token carries spApiCredentials.
 *
 * The code already treats a token with no marker as old, so this script only makes the marking explicit. It sets
 * spApiCredentials: 'old' on every marketplace (Seller.sellerAccount[]) and region grant (RegionGrant) that has an
 * SP-API token and no marker. A marker that is already there ('new' after a reconnect) is never changed, so it is
 * safe to run at any time and more than once.
 *
 * Usage:
 *   node server/scripts/migrations/markSpApiCredentialsOld.js            # dry run: counts only
 *   node server/scripts/migrations/markSpApiCredentialsOld.js --apply    # writes
 *
 * Env: DB_URI, DB_NAME (or MONGODB_URI)
 */

const path = require('path');
const mongoose = require('mongoose');

const Seller = require('../../models/user-auth/sellerCentralModel.js');
const RegionGrant = require('../../models/user-auth/RegionGrantModel.js');

const HAS_TOKEN = { $nin: [null, ''] };
const UNMARKED = { $exists: false };

/** Counts what would change, and changes it when apply is true. Exported for the tests. */
async function markExistingAsOld({ apply = false } = {}) {
    const [accounts] = await Seller.aggregate([
        { $unwind: '$sellerAccount' },
        { $match: { 'sellerAccount.spiRefreshToken': HAS_TOKEN, 'sellerAccount.spApiCredentials': UNMARKED } },
        { $count: 'n' },
    ]);
    const grantFilter = { spiRefreshToken: HAS_TOKEN, spApiCredentials: UNMARKED };
    const result = {
        marketplaces: accounts?.n || 0,
        regionGrants: await RegionGrant.countDocuments(grantFilter),
        applied: false,
    };
    if (!apply) return result;

    await Seller.updateMany(
        { sellerAccount: { $elemMatch: { spiRefreshToken: HAS_TOKEN, spApiCredentials: UNMARKED } } },
        { $set: { 'sellerAccount.$[acct].spApiCredentials': 'old' } },
        { arrayFilters: [{ 'acct.spiRefreshToken': HAS_TOKEN, 'acct.spApiCredentials': UNMARKED }] }
    );
    await RegionGrant.updateMany(grantFilter, { $set: { spApiCredentials: 'old' } });
    return { ...result, applied: true };
}

if (require.main === module) {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const dbConsts = require('../../config/config.js');
    const MONGODB_URI = dbConsts.dbUri && dbConsts.dbName ? `${dbConsts.dbUri}/${dbConsts.dbName}` : process.env.MONGODB_URI;
    const apply = process.argv.slice(2).includes('--apply');

    (async () => {
        if (!MONGODB_URI) {
            console.error('Missing DB_URI / DB_NAME in .env');
            process.exit(1);
        }
        await mongoose.connect(MONGODB_URI);
        try {
            const r = await markExistingAsOld({ apply });
            console.log(`${apply ? 'Marked' : 'Would mark'} as old: ${r.marketplaces} marketplace(s), ${r.regionGrants} region grant(s).`);
            if (!apply) console.log('Dry run. Run again with --apply to write.');
        } finally {
            await mongoose.connection.close();
        }
    })().catch((error) => {
        console.error(error);
        process.exit(1);
    });
}

module.exports = { markExistingAsOld };
