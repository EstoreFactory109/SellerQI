/**
 * Re-read Amazon's listings report (GET_MERCHANT_LISTINGS_ALL_DATA) now, so product lists that lost
 * every listing whose title or description contains a `"` (fixed in utils/asyncCsvParser.js) are
 * complete today instead of at the next scheduled sync. It runs the same service the nightly sync
 * runs, with each seller's own Amazon connection, and saves through the same code path.
 *
 * Only useful AFTER the parser fix is deployed (the same parser runs here, so locally it is fixed).
 * Dry run by default: lists the marketplaces and their current listing counts.
 *
 *   node server/scripts/resyncListings.js --user-id=<id>            # dry run, one account
 *   node server/scripts/resyncListings.js --user-id=<id> --confirm  # re-read and save
 *   node server/scripts/resyncListings.js --all-pro [--concurrency=2] [--backup-dir=<dir>] --confirm
 *   node server/scripts/resyncListings.js --all [--concurrency=2] --confirm
 */
async function main() {
    require('dotenv').config();
    const mongoose = require('mongoose');
    const dbConsts = require('../config/config.js');
    const Seller = require('../models/user-auth/sellerCentralModel.js');
    const User = require('../models/user-auth/userModel.js');
    const fs = require('fs');
    const path = require('path');
    const { URIs, marketplaceConfig } = require('../controllers/config/config.js');
    const { generateAccessToken } = require('../Services/Sp_API/GenerateTokens.js');
    const getListings = require('../Services/Sp_API/GET_MERCHANT_LISTINGS_ALL_DATA.js');

    const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
    const confirm = args.confirm === true;
    const concurrency = Math.max(1, Math.min(4, parseInt(args.concurrency || '2', 10)));
    if (!args['user-id'] && args.all !== true && args['all-pro'] !== true) { console.error('Pass --user-id=<id>, --all-pro or --all.'); process.exit(1); }
    const backupDir = path.resolve(args['backup-dir'] || process.cwd());
    if (confirm) fs.mkdirSync(backupDir, { recursive: true });

    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
    console.log(`DB: ${dbConsts.dbName} | ${confirm ? 'RE-READING AND SAVING' : 'dry run - pass --confirm'}`);
    let filter = args['user-id'] ? { User: new mongoose.Types.ObjectId(args['user-id']) } : {};
    if (args['all-pro'] === true) {
        const proIds = (await User.find({ packageType: 'PRO' }).select('_id').lean()).map((u) => u._id);
        filter = { User: { $in: proIds } };
    }
    const sellers = await Seller.find(filter).select('User sellerAccount.country sellerAccount.region sellerAccount.spiRefreshToken sellerAccount.products.asin sellerAccount.products.sku').lean();
    const work = [];
    for (const s of sellers) for (const a of s.sellerAccount || []) {
        if (!a.spiRefreshToken || !a.country || !a.region) continue;
        work.push({ userId: String(s.User), country: a.country, region: a.region, refresh: a.spiRefreshToken, before: (a.products || []).length, beforeRows: (a.products || []).map((p) => ({ asin: p.asin, sku: p.sku })) });
    }
    console.log(`${work.length} marketplace(s) with an Amazon connection.`);
    const totals = { done: 0, failed: 0, gained: 0 };
    let next = 0;
    const runOne = async (w, i) => {
        const tag = `[${i + 1}/${work.length}] ...${w.userId.slice(-6)} ${w.country}:${w.region}`;
        if (!confirm) { console.log(`${tag} ${w.before} listings stored`); return; }
        try {
            fs.writeFileSync(path.join(backupDir, `listings-before-${w.userId}-${w.country}-${w.region}.json`), JSON.stringify({ userId: w.userId, country: w.country, region: w.region, listings: w.beforeRows }));
            const marketplaceId = marketplaceConfig[w.country] || marketplaceConfig[String(w.country).toUpperCase()];
            const token = await generateAccessToken(w.userId, w.refresh);
            const ok = await getListings(token, [marketplaceId], w.userId, w.country, w.region, URIs[w.region]);
            const after = await Seller.findOne({ User: w.userId }).select('sellerAccount.country sellerAccount.region sellerAccount.products.asin').lean();
            const acct = (after?.sellerAccount || []).find((a) => a.country === w.country && a.region === w.region);
            const now = (acct?.products || []).length;
            totals.done++; totals.gained += Math.max(0, now - w.before);
            console.log(`${tag} ${ok ? 'ok' : 'no data'}: listings ${w.before} -> ${now}`);
        } catch (e) {
            totals.failed++;
            console.log(`${tag} failed: ${e.message}`);
        }
    };
    await Promise.all(Array.from({ length: concurrency }, async () => { while (next < work.length) { const i = next++; await runOne(work[i], i); } }));
    if (confirm) console.log(`\n${totals.done} re-read, ${totals.failed} failed, +${totals.gained} listings recovered.`);
    await mongoose.disconnect();
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
