const { AppAccountRepository } = require('../repositories/appAccountRepository.js');
const { HttpError } = require('../utils/httpError.js');
const { AuditService } = require('./auditService.js');
// The products a person can have an account in.
const APP_IDS = ['sellerqi', 'bidbison', 'refunzo'];
const MAX_PROVISIONING_ATTEMPTS = 5;
// "Does this person have an account inside that app yet?" (app_accounts). The first time someone opens an app, or a plan starts, the
// row is set to pending; eStore Factory's worker pushes `account.provision` to the app, and the app's answer marks it ready
// (src/workers/*Payloads.ts, onAccepted -> markReady).
class AppProvisioningService {
    constructor(store = new AppAccountRepository(), audit = new AuditService()) {
        this.store = store;
        this.audit = audit;
    }
    async status(userId, app) {
        return (await this.store.find(userId, app))?.status ?? 'none';
    }
    async statuses(userId) {
        const rows = await this.store.listForUser(userId);
        return Object.fromEntries(APP_IDS.map((id) => [id, rows.find((r) => r.app === id)?.status ?? 'none']));
    }
    // Makes sure the person is queued (or already set up) for this app and returns where things stand.
    async ensure(userId, app) {
        const existing = await this.store.find(userId, app);
        if (existing && existing.status !== 'failed')
            return existing.status;
        if (existing && existing.attempts >= MAX_PROVISIONING_ATTEMPTS) {
            throw new HttpError(503, 'We could not set up your account in this app. Please contact support.', 'APP_ACCOUNT_FAILED');
        }
        const row = await this.store.request(userId, app, MAX_PROVISIONING_ATTEMPTS);
        await this.audit.record('app_account_requested', { userId, detail: { app } });
        return row.status;
    }
}

module.exports = { APP_IDS, MAX_PROVISIONING_ATTEMPTS, AppProvisioningService };
