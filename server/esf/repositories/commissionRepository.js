const { isDuplicateKey } = require('../db/client.js');
const { collection, specs, toDoc, toRow, toRows } = require('../db/schema.js');
const usage = () => collection(specs.usageRecords);
const invoices = () => collection(specs.commissionInvoices);
const touch = (fields) => ({ ...fields, updatedAt: new Date() });
// Usage reported by the apps (esf_usage_records) and the commission invoices built from it (esf_commission_invoices).
class CommissionRepository {
    // Stores the usage once per (app, externalRef). `created` is false when the app had already sent this report.
    async addUsage(row) {
        let created = true;
        try {
            await usage().insertOne(toDoc(specs.usageRecords, row));
        }
        catch (error) {
            if (!isDuplicateKey(error))
                throw error;
            created = false;
        }
        const record = (await this.findUsageByRef(row.app, row.externalRef));
        return { record, created };
    }
    async findUsageByRef(app, externalRef) {
        return toRow(specs.usageRecords, await usage().findOne({ app, externalRef }));
    }
    async pendingUsage(app, limit) {
        return toRows(specs.usageRecords, await usage().find({ app, status: 'recorded' }).sort({ createdAt: 1 }).limit(limit).toArray());
    }
    async markUsageInvoiced(id, commissionInvoiceId) {
        const result = await usage().updateOne({ _id: id, status: 'recorded' }, { $set: { status: 'invoiced', commissionInvoiceId } });
        return result.matchedCount > 0;
    }
    // The invoice still collecting this month's commission in this currency, if there is one.
    async findDraftInvoice(userId, app, period, currency) {
        return toRow(specs.commissionInvoices, await invoices().findOne({ userId, app, period, currency, status: 'draft' }));
    }
    async createInvoice(row) {
        await invoices().insertOne(toDoc(specs.commissionInvoices, row));
        return (await this.findInvoice(row.id));
    }
    async findInvoice(id) {
        return toRow(specs.commissionInvoices, await invoices().findOne({ _id: id }));
    }
    async findInvoiceByStripeId(stripeInvoiceId) {
        return toRow(specs.commissionInvoices, await invoices().findOne({ stripeInvoiceId }));
    }
    async updateInvoice(id, set) {
        await invoices().updateOne({ _id: id }, { $set: touch(set) });
    }
    async addToInvoice(id, amountMinor) {
        await invoices().updateOne({ _id: id }, { $inc: { amountMinor }, $set: { updatedAt: new Date() } });
    }
    // Moves the invoice on only if it is still in one of `from` (the worker and the webhook may both report the same payment).
    async transitionInvoice(id, from, set) {
        const result = await invoices().updateOne({ _id: id, status: { $in: from } }, { $set: touch(set) });
        return result.matchedCount > 0;
    }
    // Drafts whose notice period is over, failed charges due another try, and charges a stopped worker left `open`.
    async dueInvoices(app, now, limit) {
        return toRows(specs.commissionInvoices, await invoices().find({ app, status: { $in: ['draft', 'open', 'failed'] }, chargeAfter: { $ne: null, $lte: now } })
            .sort({ chargeAfter: 1 }).limit(limit).toArray());
    }
    // Charges that failed and are still owed.
    async unpaidInvoices(userId, app) {
        return toRows(specs.commissionInvoices, await invoices().find({ userId, app, status: 'failed' }).sort({ createdAt: 1 }).toArray());
    }
}

module.exports = { CommissionRepository };
