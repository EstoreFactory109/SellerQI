/**
 * Re-read no-product charges for days whose overhead still holds them under the bare names "Base" /
 * "Tax" / "Promo", and store them under their real names: Amazon Ads invoices as "Advertising / PPC"
 * and "Advertising Tax" (see shared/adBilling.js for how profit treats each), and the other fees that
 * were filed as "Base" (AWD storage, Amazon upstream processing fee, global inbound freight...) under
 * the name of the fee.
 *
 * OVERHEAD ONLY. A full finance re-sync of an old day can also rewrite that day's sales rows; this
 * never touches DailySkuFinance. For one account it:
 *   1. finds the days in the last N days that hold legacy "Base"/"Tax"/"Promo" overhead rows,
 *   2. fetches the finance transactions for that span from Amazon and keeps the no-product rows,
 *   3. per day, replaces the legacy rows ONLY when the re-read rows account for them exactly (Base,
 *      Tax and Promo each match to the cent); any other day is left alone and reported, so a row
 *      that cannot be explained is never deleted.
 *
 * Dry run by default: prints per day what would change. `--confirm` writes (a JSON backup of the
 * rows it replaces is written first). It uses the seller's own Amazon token, exactly as the app's
 * sync does — run it for one account at a time, deliberately.
 *
 * Usage (from repo root):
 *   node server/scripts/reclassifyAdInvoiceOverhead.js --user-id=<id> [--country=US] [--region=NA] [--days=90]
 *   node server/scripts/reclassifyAdInvoiceOverhead.js --user-id=<id> --confirm
 *   node server/scripts/reclassifyAdInvoiceOverhead.js --all-pro [--concurrency=3] [--backup-dir=<dir>] [--confirm]
 * Safe to run again: only days still holding the bare names are looked at.
 */

const LEGACY_KINDS = ['Base', 'Tax', 'Promo'];
const LEGACY = new Set(LEGACY_KINDS);
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * Pure: decide, per day, what to replace.
 * @param {Array<{date,category,amount}>} existing  the account's overhead rows in the span
 * @param {Array<{date,legacyKind,category,amount,count}>} reread  re-read no-product rows; `legacyKind`
 *        is the bare name each was stored under ('Base' | 'Tax' | 'Promo'), `category` its real name
 * @returns {{ replace: {date, remove: object[], insert: object[]}[], skipped: {date, reason, stored: object, reread: object}[] }}
 */
function planOverheadRelabel(existing, reread) {
  const byDate = (rows) => rows.reduce((m, r) => { (m[r.date] = m[r.date] || []).push(r); return m; }, {});
  const kindSums = (rows, kindOf) => Object.fromEntries(LEGACY_KINDS.map((k) => [k, round2(rows.filter((r) => kindOf(r) === k).reduce((s, r) => s + (r.amount || 0), 0))]));
  const existingByDate = byDate(existing || []);
  const rereadByDate = byDate(reread || []);
  const replace = [];
  const skipped = [];

  for (const date of Object.keys(existingByDate).sort()) {
    const legacyRows = existingByDate[date].filter((r) => LEGACY.has(r.category));
    if (legacyRows.length === 0) continue; // already named (or nothing to fix)
    const re = rereadByDate[date] || [];
    const stored = kindSums(legacyRows, (r) => r.category);
    const seen = kindSums(re, (r) => r.legacyKind);
    if (re.length === 0) { skipped.push({ date, reason: 'Amazon returned nothing for that day to explain the stored rows', stored, reread: seen }); continue; }
    if (LEGACY_KINDS.some((k) => Math.abs(stored[k] - seen[k]) > 0.01)) {
      skipped.push({ date, reason: 'the re-read charges do not account for the stored rows exactly', stored, reread: seen });
      continue;
    }
    // Merge the re-read rows by their real name.
    const merged = {};
    for (const r of re) {
      const m = merged[r.category] || (merged[r.category] = { date, category: r.category, amount: 0, count: 0 });
      m.amount += r.amount || 0;
      m.count += r.count || 1;
    }
    const insert = Object.values(merged);
    const taken = new Set(existingByDate[date].filter((r) => !LEGACY.has(r.category)).map((r) => r.category));
    if (insert.some((r) => taken.has(r.category))) {
      skipped.push({ date, reason: 'that day already has rows under the new names', stored, reread: seen });
      continue;
    }
    replace.push({ date, remove: legacyRows, insert });
  }
  return { replace, skipped };
}

async function main() {
  require('dotenv').config();
  const mongoose = require('mongoose');
  const fs = require('fs');
  const path = require('path');
  const dbConsts = require('../config/config.js');
  const Seller = require('../models/user-auth/sellerCentralModel.js');
  const User = require('../models/user-auth/userModel.js');
  const DailyOverheadFinance = require('../models/finance/DailyOverheadFinanceModel.js');
  const { fetchNewFinanceData } = require('../Services/Sp_API/Expences.js');
  const { toMarketplaceDayKey } = require('../Services/Sp_API/FinanceService.js');
  const { generateAccessToken } = require('../Services/Sp_API/GenerateTokens.js');

  const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const confirm = args.confirm === true;
  const userId = args['user-id'];
  const allPro = args['all-pro'] === true;
  const days = parseInt(args.days || '90', 10);
  const concurrency = Math.max(1, parseInt(args.concurrency || '3', 10));
  const backupDir = path.resolve(args['backup-dir'] || process.cwd());
  if (!userId && !allPro) { console.error('Pass --user-id=<id> (one account) or --all-pro (every PRO account with legacy rows).'); process.exit(1); }

  await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
  console.log(`DB: ${dbConsts.dbName}${confirm ? ' — WRITING (backups in ' + backupDir + ')' : ' (dry run — pass --confirm to write)'}`);
  if (confirm) fs.mkdirSync(backupDir, { recursive: true });

  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const match = { category: { $in: [...LEGACY] }, date: { $gte: since }, ...(args.country ? { country: args.country } : {}), ...(args.region ? { region: args.region } : {}) };
  if (userId) match.User = new mongoose.Types.ObjectId(userId);
  let work = await DailyOverheadFinance.aggregate([
    { $match: match },
    { $group: { _id: { user: '$User', country: '$country', region: '$region' }, min: { $min: '$date' }, max: { $max: '$date' }, n: { $sum: 1 } } },
  ]);
  if (allPro) {
    const pro = new Set((await User.find({ _id: { $in: [...new Set(work.map((w) => w._id.user))] }, packageType: 'PRO' }).select('_id').lean()).map((u) => String(u._id)));
    work = work.filter((w) => pro.has(String(w._id.user)));
  }
  console.log(`${work.length} marketplace account(s) with legacy "Base"/"Tax"/"Promo" overhead rows in the last ${days} days.`);

  const totals = { rewritten: 0, leftAlone: 0, accountsDone: 0, accountsFailed: 0, accountsSkipped: 0 };

  async function processAccount(w, index) {
    const uid = w._id.user;
    const { country, region } = w._id;
    const tag = `[${index + 1}/${work.length}] ...${String(uid).slice(-6)} ${country}:${region}`;
    const log = (msg) => console.log(`${tag} ${msg}`);
    try {
      const seller = await Seller.findOne({ User: uid }).select('sellerAccount.country sellerAccount.region sellerAccount.spiRefreshToken').lean();
      const acct = (seller?.sellerAccount || []).find((x) => x.country === country && x.region === region);
      if (!acct?.spiRefreshToken) { log('no Amazon connection on record: skipped'); totals.accountsSkipped += 1; return; }

      const existing = await DailyOverheadFinance.find({ User: uid, country, region, date: { $gte: w.min, $lte: w.max } }).select('date category amount count').lean();
      const accessToken = await generateAccessToken(String(uid), acct.spiRefreshToken);
      const fetched = await fetchNewFinanceData({
        country, region: { NA: 'na', EU: 'eu', FE: 'apac' }[region], accessToken, refreshToken: acct.spiRefreshToken,
        from: new Date(new Date(`${w.min}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10),
        // Amazon refuses a window that ends in the last two minutes, and the fetch ends at the END of
        // its `to` day: never later than yesterday (UTC).
        to: new Date(Math.min(new Date(`${w.max}T00:00:00Z`).getTime() + 2 * 86400000, Date.now() - 86400000)).toISOString().slice(0, 10),
        tokenRefresher: () => generateAccessToken(String(uid), acct.spiRefreshToken),
      });
      // The no-product rows (they become overhead), each tagged with the bare name it was stored under.
      const reread = [];
      for (const r of fetched.expenseRows || []) {
        if (r.sku !== 'N/A') continue;
        const kind = String(r.amountDescription || '').split('>').pop().trim();
        if (!LEGACY.has(kind)) continue;
        const date = toMarketplaceDayKey(r.postedDate, country) || r.postedDateStr;
        if (!date || date < w.min || date > w.max) continue;
        reread.push({ date, legacyKind: kind, category: r.category, amount: r.amount, count: 1 });
      }
      const { replace, skipped } = planOverheadRelabel(existing, reread);
      totals.leftAlone += skipped.length;

      if (confirm && replace.length > 0) {
        const file = path.join(backupDir, `reclassify-overhead-${String(uid)}-${country}-${region}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        fs.writeFileSync(file, JSON.stringify({ userId: String(uid), country, region, rows: replace.flatMap((r) => r.remove) }, null, 2));
        for (const r of replace) {
          await DailyOverheadFinance.deleteMany({ User: uid, country, region, date: r.date, category: { $in: LEGACY_KINDS } });
          try {
            await DailyOverheadFinance.insertMany(r.insert.map((x) => ({ User: uid, country, region, date: r.date, category: x.category, amount: round2(x.amount), count: x.count, isRevenue: false, marketplaceId: fetched.marketplaceId })));
          } catch (e) {
            // Put the day back exactly as it was before failing.
            await DailyOverheadFinance.insertMany(r.remove.map(({ _id, ...row }) => ({ ...row, User: uid, country, region, marketplaceId: fetched.marketplaceId, isRevenue: false })));
            throw e;
          }
        }
      }
      totals.rewritten += replace.length;
      totals.accountsDone += 1;
      log(`${replace.length} day(s) ${confirm ? 'rewritten' : 'to rewrite'}, ${skipped.length} left alone`);
      if (userId) {
        for (const r of replace) log(`  ${r.date}: ${r.insert.map((x) => `${x.category} ${round2(x.amount)}`).join(', ')}`);
        for (const sk of skipped) log(`  ! ${sk.date}: left alone — ${sk.reason}`);
      }
    } catch (e) {
      totals.accountsFailed += 1;
      log(`FAILED, nothing changed for this account: ${e.message}`);
    }
  }

  // A small worker pool: each account uses its own Amazon token (its own rate limit).
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, async () => {
    while (next < work.length) {
      const index = next++;
      // eslint-disable-next-line no-await-in-loop
      await processAccount(work[index], index);
    }
  }));

  console.log('\nResult:', JSON.stringify(totals), confirm ? '' : '(dry run — nothing written)');
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
}

module.exports = { planOverheadRelabel };
