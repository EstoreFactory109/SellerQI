const { collection, specs, toDoc, toRow, toRows, toUpsert } = require('../db/schema.js');
const { isDuplicateKey } = require('../db/client.js');
class AccountRepository {
    async amazonAccounts(userId) {
        return toRows(specs.amazonAccounts, await collection(specs.amazonAccounts).find({ userId }).toArray());
    }
    async subscriptions(userId) {
        return toRows(specs.appSubscriptions, await collection(specs.appSubscriptions).find({ userId }).toArray());
    }
    async invoices(userId) {
        return toRows(specs.invoices, await collection(specs.invoices).find({ userId }).sort({ issuedAt: -1 }).toArray());
    }
    async invoiceById(id) {
        return toRow(specs.invoices, await collection(specs.invoices).findOne({ _id: id }));
    }
    async paymentMethod(userId) {
        return toRow(specs.paymentMethods, await collection(specs.paymentMethods).findOne({ _id: userId }));
    }
    // One row per (user, app): a second save for the same pair updates the first.
    async upsertSubscription(data) {
        await collection(specs.appSubscriptions).updateOne({ userId: data.userId, app: data.app }, toUpsert(specs.appSubscriptions, data, ['userId', 'app']), { upsert: true });
    }
    // A repeated invoice number only updates the status.
    async insertInvoice(data) {
        try {
            await collection(specs.invoices).insertOne(toDoc(specs.invoices, data));
        }
        catch (error) {
            if (!isDuplicateKey(error))
                throw error;
            await collection(specs.invoices).updateOne({ number: data.number }, { $set: { status: data.status } });
        }
    }
    // One card per person: the default one. `stripePaymentMethodId` is only overwritten when given (the card page sets it;
    // a card copied from a subscription does not know it).
    async upsertPaymentMethod(data) {
        const set = { brand: data.brand, last4: data.last4, expMonth: data.expMonth, expYear: data.expYear, updatedAt: new Date(),
            ...(data.stripePaymentMethodId ? { stripePaymentMethodId: data.stripePaymentMethodId } : {}) };
        await collection(specs.paymentMethods).updateOne({ _id: data.userId }, { $set: set, $setOnInsert: { ...(data.stripePaymentMethodId ? {} : { stripePaymentMethodId: null }) } }, { upsert: true });
    }
}

module.exports = { AccountRepository };
