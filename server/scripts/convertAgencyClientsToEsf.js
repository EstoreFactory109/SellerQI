/**
 * Move every client of one agency into the ESF portal.
 *
 * An agency client and an ESF client differ only in their ownership fields
 * (see Services/User/ManagedClientService.js):
 *   Agency: { agencyId, adminId, isAgencyClient: true }
 *   ESF:    { isEsfClient: true, esfAddedBy }
 * This swaps one for the other. Nothing else on the user, its seller documents
 * or its data changes, and no password or session is touched: ESF staff reach a
 * client by impersonation, exactly as the agency owner did.
 *
 * The agency owner account itself is left as it is; it simply has no clients after.
 *
 * Dry run by default. Prints who would move and changes nothing.
 *
 * Usage (from repo root):
 *   node server/scripts/convertAgencyClientsToEsf.js <agencyOwnerEmail>
 *   node server/scripts/convertAgencyClientsToEsf.js <agencyOwnerEmail> --apply
 *   node server/scripts/convertAgencyClientsToEsf.js <agencyOwnerEmail> --apply --added-by=<esfStaffEmail>
 *
 * --added-by records which ESF staff member the clients show as added by;
 * without it esfAddedBy is null (shown as unattributed, like Fix-It clients).
 *
 * Requires DB_URI and DB_NAME in .env (same as the app).
 */

require('dotenv').config();

const mongoose = require('mongoose');
const dbConsts = require('../config/config.js');
const User = require('../models/user-auth/userModel.js');

const args = process.argv.slice(2);
const agencyEmail = args.find((a) => !a.startsWith('--'));
const apply = args.includes('--apply');
const addedByEmail = (args.find((a) => a.startsWith('--added-by=')) || '').split('=')[1] || null;

const byEmail = (email) => ({ email: new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });

async function main() {
    if (!agencyEmail) {
        console.error('Usage: node server/scripts/convertAgencyClientsToEsf.js <agencyOwnerEmail> [--apply] [--added-by=<esfStaffEmail>]');
        process.exit(1);
    }

    await mongoose.connect(`${dbConsts.dbUri}/${dbConsts.dbName}`);
    console.log(`DB: ${dbConsts.dbName}`);

    const agency = await User.findOne(byEmail(agencyEmail)).lean();
    if (!agency) throw new Error(`No user with email ${agencyEmail}`);
    if (agency.accessType !== 'enterpriseAdmin' && agency.packageType !== 'AGENCY') {
        throw new Error(`${agencyEmail} is not an agency owner (accessType=${agency.accessType}, packageType=${agency.packageType})`);
    }
    console.log(`Agency: ${agency.agencyName || ''} <${agency.email}> ${agency._id}`);

    let esfAddedBy = null;
    if (addedByEmail) {
        const staff = await User.findOne({ ...byEmail(addedByEmail), accessType: 'esfUser' }).lean();
        if (!staff) throw new Error(`No ESF staff user with email ${addedByEmail}`);
        esfAddedBy = staff._id;
        console.log(`esfAddedBy: ${staff.email} ${staff._id}`);
    }

    // The same clients the agency owner sees: matched on either ownership field.
    const ownedBy = { $or: [{ agencyId: agency._id }, { adminId: agency._id }] };
    const clients = await User.find(ownedBy)
        .select('email firstName lastName accessType isEsfClient purgedAt')
        .sort({ createdAt: 1 })
        .lean();

    // Never convert staff or agency owners, whatever their pointers say.
    const movable = clients.filter((c) => !['superAdmin', 'enterpriseAdmin', 'esfUser'].includes(c.accessType));
    const skipped = clients.filter((c) => !movable.includes(c));

    console.log(`\nClients found: ${clients.length}, to convert: ${movable.length}`);
    for (const c of movable) {
        console.log(`  ${c.email}  (${c.firstName} ${c.lastName})${c.purgedAt ? '  [purged]' : ''}`);
    }
    for (const c of skipped) console.log(`  SKIP ${c.email}: accessType=${c.accessType}`);

    if (!apply) {
        console.log('\nDry run. Nothing changed. Re-run with --apply to convert.');
        return;
    }

    const result = await User.updateMany(
        { _id: { $in: movable.map((c) => c._id) }, ...ownedBy },
        {
            $set: { isEsfClient: true, esfAddedBy, isAgencyClient: false, agencyId: null, adminId: null },
        }
    );
    console.log(`\nConverted: ${result.modifiedCount} of ${movable.length}`);
}

main()
    .catch((err) => {
        console.error(err.message || err);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
