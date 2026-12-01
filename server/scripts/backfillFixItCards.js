/**
 * Give sellers who paid for a Fix it package before cards were recorded their "Card Added"
 * status in the admin panel (Services/Stripe/FixItCard.js): the card's brand and last 4, read
 * from their past payments in Stripe, and when it was first added (the first payment's date).
 *
 * Only users with no card recorded yet (cardAddedAt unset) are touched; safe to run again.
 * Dry run by default: prints the card each buyer would get and changes nothing.
 *
 * Usage (from repo root):
 *   node server/scripts/backfillFixItCards.js
 *   node server/scripts/backfillFixItCards.js --apply
 *
 * Requires DB_URI, DB_NAME and STRIPE_SECRET_KEY in .env (the same Stripe account the
 * payments were made in).
 */

require('dotenv').config();

const mongoose = require('mongoose');
const dbConsts = require('../config/config.js');
const FixItPurchase = require('../models/system/FixItPurchaseModel.js');
const UserModel = require('../models/user-auth/userModel.js');
const { recordCardFromPurchase, cardOfPaymentIntent } = require('../Services/Stripe/FixItCard.js');

const apply = process.argv.includes('--apply');

async function main() {
    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
    console.log(`DB: ${dbConsts.dbName}${apply ? '' : ' (dry run — pass --apply to write)'}`);
    const counts = { recorded: 0, alreadyHad: 0, noCard: 0 };

    const buyers = await FixItPurchase.distinct('userId', { status: { $in: ['paid', 'refunded'] }, stripePaymentIntentId: { $ne: null } });
    for (const userId of buyers) {
        const user = await UserModel.findById(userId).select('email cardAddedAt').lean();
        if (!user) continue;
        if (user.cardAddedAt) { counts.alreadyHad += 1; console.log(`  = ${user.email}: card already recorded`); continue; }

        // Oldest first: the first payment dates cardAddedAt, the latest one's card is shown.
        const purchases = await FixItPurchase.find({ userId, status: { $in: ['paid', 'refunded'] }, stripePaymentIntentId: { $ne: null } })
            .sort({ paidAt: 1 }).select('userId stripePaymentIntentId paidAt packageName').lean();
        if (!apply) {
            let first = null;
            let latest = null;
            for (const p of purchases) {
                const card = await cardOfPaymentIntent(p.stripePaymentIntentId).catch(() => null);
                if (card) { first = first || p; latest = { ...card, from: p }; }
            }
            if (!latest) { counts.noCard += 1; console.log(`  ? ${user.email}: no card found on ${purchases.length} payment(s)`); continue; }
            counts.recorded += 1;
            console.log(`  + ${user.email}: ${latest.brand || 'card'} •••• ${latest.last4}, added ${new Date(first.paidAt).toISOString().slice(0, 10)}`);
            continue;
        }
        let recorded = false;
        for (const p of purchases) recorded = (await recordCardFromPurchase(p)) || recorded;
        if (recorded) {
            const after = await UserModel.findById(userId).select('cardBrand cardLast4 cardAddedAt').lean();
            counts.recorded += 1;
            console.log(`  + ${user.email}: ${after.cardBrand || 'card'} •••• ${after.cardLast4}, added ${after.cardAddedAt.toISOString().slice(0, 10)}`);
        } else {
            counts.noCard += 1;
            console.log(`  ? ${user.email}: no card found on ${purchases.length} payment(s)`);
        }
    }
    console.log(`${apply ? 'Recorded' : 'Would record'}: ${counts.recorded}; already had a card: ${counts.alreadyHad}; no card found: ${counts.noCard}.`);
}

main()
    .catch((error) => { console.error(error); process.exitCode = 1; })
    .finally(() => mongoose.disconnect());
