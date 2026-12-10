/**
 * exportSweeper.js
 *
 * Every 10 minutes (hosted in cron-producer, lock-guarded): keeps the one-hour promise and cleans up
 * after builds that never finished.
 *   1. Ready exports past expiresAt: delete the file, mark the export "expired".
 *   2. Exports still queued/running after 30 minutes (worker died, deploy mid-build): mark failed so the
 *      seller can start again (and the one-active-per-kind slot is freed).
 *   3. Any GridFS file older than 2 hours is stray (files live one hour): delete it.
 *   4. Chunks of uploads that never wrote a file document: delete them.
 * On by default; EXPORT_SWEEPER_ENABLED=false turns it off.
 */
const cron = require('node-cron');
const logger = require('../../utils/Logger.js');
const { acquireLock } = require('../../utils/mongoLock.js');

const ENABLED = process.env.EXPORT_SWEEPER_ENABLED !== 'false';
const CRON = process.env.EXPORT_SWEEPER_CRON || '*/10 * * * *';
const LOCK_TTL_MS = 9 * 60 * 1000;
const STUCK_AFTER_MS = 30 * 60 * 1000;
const STRAY_AFTER_MS = 2 * 60 * 60 * 1000;

/** The sweep itself (no lock), so it can be tested and run by hand. */
async function sweep({ now = new Date(), deps = {} } = {}) {
    const ExportJob = deps.ExportJob || require('../../models/system/ExportJobModel.js');
    const store = deps.store || require('./exportStore.js');
    const counts = { expired: 0, stuck: 0, strayFiles: 0, orphanUploads: 0 };

    const expired = await ExportJob.find({ status: 'ready', expiresAt: { $lte: now } }).limit(200).lean();
    for (const job of expired) {
        try {
            await store.deleteFile(job.fileId);
            await ExportJob.updateOne({ _id: job._id }, { $set: { status: 'expired', fileId: null } });
            counts.expired += 1;
        } catch (error) {
            logger.error(`[ExportSweeper] Could not expire export ${job._id}`, { error: error && error.message });
        }
    }

    const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS);
    const stuck = await ExportJob.updateMany(
        { active: true, $or: [{ status: 'running', startedAt: { $lt: stuckBefore } }, { status: 'queued', createdAt: { $lt: stuckBefore } }] },
        { $set: { status: 'failed', active: false, error: 'This report took too long and was stopped. Please try again.', finishedAt: now } },
    );
    counts.stuck = (stuck && (stuck.modifiedCount ?? stuck.nModified)) || 0;

    const stray = await store.listFilesUploadedBefore(new Date(now.getTime() - STRAY_AFTER_MS));
    for (const file of stray) {
        try {
            if (await store.deleteFile(file._id)) counts.strayFiles += 1;
        } catch (error) {
            logger.error(`[ExportSweeper] Could not delete stray file ${file._id}`, { error: error && error.message });
        }
    }

    counts.orphanUploads = await store.deleteOrphanChunks(new Date(now.getTime() - STRAY_AFTER_MS));

    if (counts.expired || counts.stuck || counts.strayFiles || counts.orphanUploads) {
        logger.info('[ExportSweeper] Swept', counts);
    }
    return counts;
}

async function runTick() {
    const release = await acquireLock('export-sweeper', LOCK_TTL_MS, 'export-sweeper');
    if (!release) return { skipped: 'another sweep is running' };
    try {
        return await sweep();
    } finally {
        await release();
    }
}

function setupCron() {
    if (!ENABLED) {
        logger.info('[ExportSweeper] disabled (EXPORT_SWEEPER_ENABLED=false)');
        return null;
    }
    return cron.schedule(CRON, async () => {
        try {
            await runTick();
        } catch (error) {
            logger.error('[ExportSweeper] tick failed', { error: error && error.message });
        }
    }, { timezone: 'UTC' });
}

module.exports = { setupCron, runTick, sweep };
