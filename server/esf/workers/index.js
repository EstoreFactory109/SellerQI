// eStore Factory's background work: pushes outbox rows to BidBison and Refunzo and runs Refunzo's monthly commission. It runs inside
// the API process by default (light work; SellerQI's PM2 memory budget has no room for another process). Several copies may run:
// BullMQ hands each job to one of them.
require('dotenv').config();
const mongoose = require('mongoose');
const dbConnect = require('../../config/dbConn.js');
const { signingKeys } = require('../../Services/Platform/signingKeys.js');
const { refunzoBilling } = require('../billing/billingInstance.js');
const { env } = require('../config/env.js');
const { ensureIndexes } = require('../db/indexes.js');
const { redisLabel } = require('../queues/connection.js');
const { IntegrationOutboxRepository } = require('../repositories/integrationOutboxRepository.js');
const { ServiceClientRepository } = require('../repositories/serviceClientRepository.js');
const { ServiceTokenService } = require('../services/serviceTokenService.js');
const { logger } = require('../utils/logger.js');
const { payloadBuilders } = require('./payloads.js');
const { startWorkers } = require('./runtime.js');
// Starts eStore Factory's queues and workers. Called by the API process (mountEsf, unless ESF_RUN_WORKER=false) once the
// database is connected, or by this file run on its own. Returns { close }.
const startEsfWorker = async () => {
    const apps = env.apps;
    const enabledApps = Object.entries(apps).filter(([, config]) => config.internalUrl).map(([app]) => app);
    const keys = signingKeys();
    if (!keys.configured)
        logger.warn('JWT signing keys are not configured: nothing can be pushed to the apps (run npm run esf:keys).');
    const tokens = new ServiceTokenService(new ServiceClientRepository(), keys);
    const outbox = new IntegrationOutboxRepository();
    const runtime = await startWorkers({
        prefix: env.queuePrefix,
        appSync: {
            store: outbox,
            builders: payloadBuilders,
            internalUrl: (app) => apps[app]?.internalUrl || '',
            mintToken: (app, scopes) => tokens.mintAppToken(app, scopes)
        },
        // Without keys nothing could be signed, so leave every row pending rather than burning its retries.
        // SellerQI is this backend (no signing, no address), so its messages always go out.
        dispatch: { store: outbox, enabledApps: [...(keys.configured ? enabledApps : []), 'sellerqi'] },
        // Without Stripe there is nothing to invoice; usage still piles up and is invoiced once Stripe is set.
        commission: env.billing.stripeSecretKey ? { run: () => refunzoBilling.run() } : undefined
    });
    logger.info('eStore Factory worker started', { redis: redisLabel(), pushTo: enabledApps.join(',') || '(no app has an INTERNAL_URL yet)' });
    return runtime;
};
// Run on its own: node server/esf/workers/index.js (npm run esf:worker), for a host with room for one more process.
const main = async () => {
    await dbConnect();
    await ensureIndexes().catch((error) => logger.error('Could not create the esf_* indexes (run npm run esf:indexes)', error));
    const runtime = await startEsfWorker();
    let stopping = false;
    const shutdown = (signal) => {
        if (stopping)
            return;
        stopping = true;
        logger.info(`${signal} received, stopping the eStore Factory worker`);
        setTimeout(() => process.exit(1), 30_000).unref();
        void runtime.close().finally(() => void mongoose.disconnect().finally(() => process.exit(0)));
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('unhandledRejection', (reason) => logger.error('Unhandled promise rejection (esf worker)', reason));
};
if (require.main === module) {
    main().catch((error) => {
        logger.error('eStore Factory worker could not start', error);
        process.exit(1);
    });
}

module.exports = { startEsfWorker };
