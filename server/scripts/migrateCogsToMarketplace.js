/**
 * Costs (COGS) used to be ONE document per user, keyed by the first marketplace's currency-style
 * `countryCode` (e.g. 'USD'), with the marketplace's own country/region often missing. Costs are
 * now per marketplace ({ userId, country, region }). The code already adopts a legacy document the
 * first time its marketplace reads or writes, so this script is a tidy-up that does it up front:
 * it gives every legacy document its country, region and country-style countryCode.
 *
 * Which marketplace a legacy document belongs to:
 *   1. it already names a country (and region) that the seller owns  -> that one
 *   2. its countryCode is a country code the seller owns             -> that one
 *   3. its countryCode is a currency: the FIRST owned marketplace with that currency (the old
 *      controller always used the first account), only when that is unambiguous enough: the first
 *      account's currency matches, or exactly one owned marketplace has that currency
 *   otherwise it is listed and left alone.
 *
 * Safe to run again (documents that already have a country are skipped). Dry run by default.
 *
 * Usage (from repo root):
 *   node server/scripts/migrateCogsToMarketplace.js
 *   node server/scripts/migrateCogsToMarketplace.js --apply
 */

require('dotenv').config();

const mongoose = require('mongoose');
const dbConsts = require('../config/config.js');
const Cogs = require('../models/finance/CogsModel.js');
const Seller = require('../models/user-auth/sellerCentralModel.js');
const { getCurrencyCode } = require('../utils/marketplaceCurrency.js');

const apply = process.argv.includes('--apply');

/** Pure: the marketplace a legacy document belongs to, from the seller's accounts [{country, region}]. */
function resolveMarketplace(doc, accounts) {
    const owned = accounts.filter((a) => a?.country && a?.region);
    if (owned.length === 0) return null;
    if (doc.country) {
        const exact = owned.find((a) => a.country === doc.country && (!doc.region || a.region === doc.region));
        return exact || null;
    }
    const key = String(doc.countryCode || '').toUpperCase();
    const byCountry = owned.find((a) => a.country === key);
    if (byCountry) return byCountry;
    const sameCurrency = owned.filter((a) => getCurrencyCode(a.country) === key);
    if (sameCurrency.length === 0) return null;
    if (getCurrencyCode(owned[0].country) === key) return owned[0];
    return sameCurrency.length === 1 ? sameCurrency[0] : null;
}

async function main() {
    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
    console.log(`DB: ${dbConsts.dbName}${apply ? '' : ' (dry run — pass --apply to write)'}`);
    const counts = { migrated: 0, alreadyDone: 0, undecided: 0, conflicts: 0 };

    const legacy = await Cogs.find({ $or: [{ country: null }, { country: { $exists: false } }] }).lean();
    console.log(`${legacy.length} legacy cost documents`);
    for (const doc of legacy) {
        const seller = await Seller.findOne({ User: doc.userId }).select('sellerAccount.country sellerAccount.region').lean();
        const accounts = (seller?.sellerAccount || []).map((a) => ({ country: String(a.country || '').toUpperCase(), region: String(a.region || '').toUpperCase() }));
        const target = resolveMarketplace(doc, accounts);
        if (!target) { counts.undecided += 1; console.log(`  ? ${doc.userId} countryCode=${doc.countryCode}: no unambiguous marketplace — left alone`); continue; }
        const clash = await Cogs.findOne({ userId: doc.userId, country: target.country, region: target.region, _id: { $ne: doc._id } }).select('_id').lean();
        if (clash) { counts.conflicts += 1; console.log(`  ! ${doc.userId}: ${target.country}:${target.region} already has its own document — legacy ${doc._id} left alone`); continue; }
        console.log(`  ${apply ? '✓' : '→'} ${doc.userId}: ${doc.countryCode || '(none)'} -> ${target.country}:${target.region} (${(doc.cogsEntries || []).length} costs)`);
        if (apply) await Cogs.updateOne({ _id: doc._id }, { $set: { country: target.country, region: target.region, countryCode: target.country } });
        counts.migrated += 1;
    }
    counts.alreadyDone = await Cogs.countDocuments({ country: { $type: 'string' } });
    console.log('Result:', counts, apply ? '' : '(nothing written)');
    await mongoose.disconnect();
}

if (require.main === module) {
    main().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
}

module.exports = { resolveMarketplace };
