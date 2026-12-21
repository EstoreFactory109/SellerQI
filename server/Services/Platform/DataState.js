/**
 * Central fetch: one date window per data type and one "data up to" date for all three apps.
 *
 * WINDOWS: how far back every app fetches and shows each data type (decided 18 Dec 2026). One place, read by SellerQI and sent to
 * BidBison and Refunzo with the date below. ESF_WINDOW_<TYPE>_DAYS (e.g. ESF_WINDOW_ADS_DAYS) overrides one.
 *
 * "Data up to" (through): per seller and marketplace, the newest marketplace day for which every data kind the seller has is complete:
 * finance (SellerQI: sales, fees, orders), Ads (BidBison's reports, saved by SellerQI) and refunds (Refunzo's ledger). It is the
 * oldest of the three, so no app shows a day another app does not have yet. A kind the seller does not have (no Ads connection: no
 * rows) does not hold the date back, nor does a kind more than STALE_DAYS behind (broken; it is listed in `kinds` for the logs).
 *
 * ESF_DATA_STATE=true turns on the hourly round that works the date out and sends `data.state` to each app account of the seller
 * (only when it changed). Off = nothing is sent; SellerQI's own pages are unchanged either way.
 */
const logger = require('../../utils/Logger.js');

const WINDOW_DAYS = Object.freeze({ orders: 365, finance: 365, fees: 365, ads: 60, ledger: 365, reimbursements: 365, shipments: 365 });
const STALE_DAYS = 7;

const enabled = () => String(process.env.ESF_DATA_STATE || '').trim().toLowerCase() === 'true';

/** The window per data type, in days. */
function windows(env = process.env) {
    const out = {};
    for (const [type, days] of Object.entries(WINDOW_DAYS)) {
        const v = Number.parseInt(env[`ESF_WINDOW_${type.toUpperCase()}_DAYS`], 10);
        out[type] = Number.isFinite(v) && v > 0 && v <= 730 ? v : days;
    }
    return out;
}

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Pure. kinds: { finance, ads, refunds } (YYYY-MM-DD or null = the seller has no such data). yesterday: the marketplace's yesterday.
 * Finance is required (SellerQI's own data); null when it has no day yet.
 */
function throughOf(kinds, yesterday) {
    if (!kinds || !kinds.finance) return null;
    const floor = addDays(yesterday, -STALE_DAYS);
    let through = kinds.finance < yesterday ? kinds.finance : yesterday;
    for (const k of ['ads', 'refunds']) {
        const day = kinds[k];
        if (!day || day < floor) continue;
        if (day < through) through = day;
    }
    return through;
}

/** Each kind's newest complete day for one seller marketplace (reads only). */
async function kindsFor(userId, country, region, deps = {}) {
    const DailySkuFinance = deps.DailySkuFinance || require('../../models/finance/DailySkuFinanceModel.js');
    const PPCMetrics = deps.PPCMetrics || require('../../models/amazon-ads/PPCMetricsModel.js');
    const LedgerSummaryViewItem = deps.LedgerSummaryViewItem || require('../../models/finance/LedgerSummaryViewItemModel.js');
    const LedgerSummaryView = deps.LedgerSummaryView || require('../../models/finance/LedgerSummaryViewModel.js');
    const unused = deps.unusedLedger !== undefined ? deps.unusedLedger : require('./UnusedRefundReports.js').active();
    const { toMarketplaceDateStr } = require('../../utils/marketplaceTimezone.js');
    // The ledger rows live in LedgerSummaryViewItem (one document per row, newest batch = newest report); the old one-document
    // LedgerSummaryView is read only for accounts not moved to items yet.
    const [fin, ads, item] = await Promise.all([
        DailySkuFinance.findOne({ User: userId, country, region }).sort({ date: -1 }).select('date').lean(),
        // With Bid Bison's Ads data when ESF_SHARED_ADS=owner (its newest settled day counts).
        require('./OwnerAds.js').enabled()
            ? PPCMetrics.findLatestForUser(String(userId), country, region)
            : PPCMetrics.findOne({ userId: String(userId), country, region }).sort({ metricDate: -1 }).select('metricDate').lean(),
        LedgerSummaryViewItem.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).select('createdAt').lean(),
    ]);
    // The ledger is no longer downloaded (ESF_SKIP_UNUSED_REFUND_REPORTS): the refunds date follows the FBA Reimbursements report,
    // which is still downloaded on the same schedule, so the date keeps moving and never holds tasks back.
    if (unused) {
        const FBAReimbursementsItem = deps.FBAReimbursementsItem || require('../../models/finance/FBAReimbursementsItemModel.js');
        const reimb = await FBAReimbursementsItem.findOne({ User: userId, country, region }).sort({ createdAt: -1 }).select('createdAt').lean();
        const refunds = reimb?.createdAt ? addDays(toMarketplaceDateStr(reimb.createdAt, country), -1) : null;
        return { finance: fin?.date || null, ads: ads?.metricDate || null, refunds };
    }
    // Central fetch (ESF_SHARED_REFUNDS=owner): Refunzo's ledger counts when it is newer than SellerQI's own.
    const owner = deps.ownerLedger !== undefined ? deps.ownerLedger
        : await require('./OwnerRefunds.js').latestItems(userId, country, region, 'ledger_summary').catch(() => null);
    const ownAt = item?.createdAt
        || (await LedgerSummaryView.findOne({ User: userId, country, region }).sort({ updatedAt: -1 }).select('updatedAt').lean())?.updatedAt;
    const ledgerAt = owner?.createdAt && (!ownAt || new Date(owner.createdAt) > new Date(ownAt)) ? owner.createdAt : ownAt;
    // A ledger report fetched on a day covers up to the day before it.
    const refunds = ledgerAt ? addDays(toMarketplaceDateStr(ledgerAt, country), -1) : null;
    return { finance: fin?.date || null, ads: ads?.metricDate || null, refunds };
}

/**
 * Pure. Tasks are built only from complete data: false when one data kind the seller has is still more than `maxGapDays` behind the
 * newest (half-arrived: e.g. sales up to yesterday, Ads only up to three days ago). A kind more than STALE_DAYS behind
 * is broken, not late, and does not hold tasks back (they would otherwise never be rebuilt).
 */
function kindsInStep(kinds, maxGapDays = 1) {
    const days = ['finance', 'ads', 'refunds'].map((k) => kinds && kinds[k]).filter(Boolean).sort();
    if (days.length < 2) return true;
    const newest = days[days.length - 1];
    const live = days.filter((d) => d >= addDays(newest, -STALE_DAYS));
    return live[0] >= addDays(newest, -maxGapDays);
}

/** ESF_TASKS_WAIT_FOR_DATA=true: hold a task rebuild while the seller's data kinds are not in step (kindsInStep). Off = as before. */
const tasksWaitForData = () => String(process.env.ESF_TASKS_WAIT_FOR_DATA || '').trim().toLowerCase() === 'true';

/** A hold never lasts longer than this: after it, tasks are built from what there is (the late kind is logged). */
const MAX_TASK_HOLD_MS = 48 * 3_600_000;

/**
 * Should this task rebuild wait for the seller's data to be complete for the same days? Applies to every rebuild, the forced daily
 * one included. Never holds an account with no tasks yet (a first fetch shows tasks at once) and never longer than MAX_TASK_HOLD_MS
 * from the first hold (kept on PlatformDataState.tasksHeldSince, cleared once the data is in step). -> { hold, kinds, reason }
 */
async function holdTasks(userId, country, region, deps = {}) {
    if (!tasksWaitForData() && !deps.force) return { hold: false, reason: 'off' };
    const State = deps.State || require('../../models/platform/PlatformDataStateModel.js');
    const Task = deps.Task || require('../../models/MCP/TaskModel.js');
    const now = deps.now ? deps.now() : Date.now();
    const kinds = await kindsFor(userId, country, region, deps);
    const key = { userId, country, region };
    if (kindsInStep(kinds)) {
        await State.updateOne(key, { $set: { tasksHeldSince: null } }).catch(() => undefined);
        return { hold: false, kinds, reason: 'in_step' };
    }
    if (!(await Task.exists({ userId, country, region }))) return { hold: false, kinds, reason: 'no_tasks_yet' };
    const state = await State.findOne(key).select('tasksHeldSince').lean();
    const since = state?.tasksHeldSince ? new Date(state.tasksHeldSince).getTime() : null;
    if (since === null) {
        await State.updateOne(key, { $set: { tasksHeldSince: new Date(now) } }, { upsert: true });
        return { hold: true, kinds, reason: 'waiting' };
    }
    if (now - since >= MAX_TASK_HOLD_MS) return { hold: false, kinds, reason: 'waited_too_long' };
    return { hold: true, kinds, reason: 'waiting' };
}

/** The `data.state` message body for one app. */
function stateBody(sfUserId, row) {
    return { sfUserId, country: row.country, region: row.region, marketplaceId: row.marketplaceId, through: row.through, windows: windows() };
}

/**
 * One round: for every person with a ready app account, each marketplace: work the date out, store it, and send `data.state` to
 * their app accounts when it changed. deps: models and Outbox for tests.
 */
async function sweep(deps = {}) {
    if (!enabled() && !deps.force) return { checked: 0, sent: 0 };
    const AppAccount = deps.AppAccount || require('../../models/platform/AppAccountModel.js');
    const Seller = deps.Seller || require('../../models/user-auth/sellerCentralModel.js');
    const State = deps.State || require('../../models/platform/PlatformDataStateModel.js');
    const Outbox = deps.Outbox || require('./Outbox.js');
    const { marketplaceYesterdayStr } = require('../../utils/marketplaceTimezone.js');
    const { marketplaceConfig } = require('../../controllers/config/config.js');
    const accounts = await AppAccount.find({ status: 'ready' }).select('userId app').lean();
    const appsByUser = new Map();
    for (const a of accounts) {
        const k = String(a.userId);
        if (!appsByUser.has(k)) appsByUser.set(k, new Set());
        appsByUser.get(k).add(a.app);
    }
    let checked = 0;
    let sent = 0;
    for (const [userId, apps] of appsByUser) {
        try {
            const seller = await Seller.findOne({ User: userId }).select('sellerAccount.country sellerAccount.region').lean();
            const seen = new Set();
            for (const acc of seller?.sellerAccount || []) {
                if (!acc.country || !acc.region || seen.has(`${acc.country}|${acc.region}`)) continue;
                seen.add(`${acc.country}|${acc.region}`);
                checked++;
                const kinds = await kindsFor(userId, acc.country, acc.region, deps);
                const through = throughOf(kinds, marketplaceYesterdayStr(acc.country));
                const prev = await State.findOne({ userId, country: acc.country, region: acc.region }).lean();
                const marketplaceId = marketplaceConfig[acc.country] || null;
                await State.updateOne({ userId, country: acc.country, region: acc.region }, { $set: { through, kinds, marketplaceId } }, { upsert: true });
                if (!through || prev?.through === through) continue;
                for (const app of apps) await Outbox.add({ app, type: 'data.state', userId, data: { country: acc.country, region: acc.region } });
                await State.updateOne({ userId, country: acc.country, region: acc.region }, { $set: { sentAt: new Date() } });
                sent++;
            }
        } catch (error) {
            logger.warn(`[DataState] ${userId}: ${error.message}`);
        }
    }
    if (sent) logger.info(`[DataState] ${checked} marketplaces checked, ${sent} new "data up to" dates sent`);
    return { checked, sent };
}

module.exports = { WINDOW_DAYS, STALE_DAYS, MAX_TASK_HOLD_MS, enabled, windows, throughOf, kindsFor, kindsInStep, tasksWaitForData, holdTasks, stateBody, sweep };
