/**
 * Central fetch, Phase 3 step 3: Refunzo announces the ledger / reimbursement reports it finished, and SellerQI reads the same
 * Amazon document instead of asking Amazon again (ESF_SHARED_REFUNDS).
 */
require('../../helpers/platformSetup.js');

const assert = require('assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const SharedAppReport = require('../../../models/platform/SharedAppReportModel.js');
const AppReports = require('../../../Services/Platform/AppReports.js');
const ledgerSummary = require('../../../Services/Sp_API/GET_LEDGER_SUMMARY_VIEW_DATA.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });
const ENV = ['ESF_SHARED_REFUNDS', 'ESF_REFUNDS_WINDOW_MONTHS'];
const saved = {};
const SF = '6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const body = (over = {}) => ({
    sfUserId: SF, type: 'ledger_summary', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', reportId: 'r1',
    reportDocumentId: 'amzn1.spdoc.1.4.na.doc1', from: '2025-12-18T00:00:00.000Z', to: '2026-12-18T00:00:00.000Z', ...over,
});
let uid;

describe('reports Refunzo shares with SellerQI (central fetch)', () => {
    beforeAll(async () => {
        for (const k of ENV) saved[k] = process.env[k];
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('app_reports_test'));
            await SharedAppReport.syncIndexes();
            ready = true;
        } catch (error) {
            console.warn(`[appReports.test] no in-memory MongoDB, tests skipped: ${error.message}`);
        }
    }, 120000);
    afterAll(async () => {
        for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
        if (ready) await mongoose.disconnect();
        if (replset) await replset.stop();
    });
    beforeEach(async () => {
        process.env.ESF_SHARED_REFUNDS = 'shared';
        delete process.env.ESF_REFUNDS_WINDOW_MONTHS;
        if (!ready) return;
        await SharedAppReport.deleteMany({});
        await mongoose.connection.db.collection('users').deleteMany({});
        uid = (await mongoose.connection.db.collection('users').insertOne({ sfUserId: SF })).insertedId;
    });

    it('keeps nothing while the switch is own (the default)', async () => {
        process.env.ESF_SHARED_REFUNDS = 'own';
        assert.deepEqual(await AppReports.receive('refunzo', body()), { kept: false, reason: 'ESF_SHARED_REFUNDS is own' });
        assert.equal(await SharedAppReport.countDocuments(), 0);
        assert.equal(await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary'), null);
    });

    it('keeps a report once, for the marketplace it names', async () => {
        assert.deepEqual(await AppReports.receive('refunzo', body()), { kept: true });
        await AppReports.receive('refunzo', body()); // sent again: still one
        const rows = await SharedAppReport.find({}).lean();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].country, 'US');
        assert.equal(rows[0].status, 'waiting');
        assert.equal(String(rows[0].userId), String(uid));
    });

    it('refuses what it cannot use', async () => {
        const code = async (b) => { try { await AppReports.receive('refunzo', b); return 'kept'; } catch (e) { return e.statusCode; } };
        assert.equal(await code(body({ type: 'orders' })), 400);
        assert.equal(await code(body({ marketplaceId: 'NOPE' })), 400);
        assert.equal(await code(body({ region: 'XX' })), 400);
        assert.equal(await code(body({ reportDocumentId: '' })), 400);
        assert.equal(await code(body({ from: '2026-12-18', to: '2026-01-01' })), 400);
        assert.equal(await code(body({ sfUserId: '11111111-2222-4333-8444-555555555555' })), 404);
    });

    it('offers the newest fresh report, never a failed or old one', async () => {
        const now = Date.now();
        const add = (doc, ageHours, status = 'waiting') => SharedAppReport.create({
            userId: uid, app: 'refunzo', type: 'ledger_summary', country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER',
            reportId: doc, reportDocumentId: doc, from: new Date(now - 365 * 86400000), to: new Date(now), status,
            receivedAt: new Date(now - ageHours * 3600000), expireAt: new Date(now + 86400000),
        });
        await add('old', 40);
        assert.equal(await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary'), null);
        await add('good', 10);
        await add('broken', 1, 'failed');
        assert.equal((await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary')).reportDocumentId, 'good');
        assert.equal(await AppReports.sharedDocument(uid, 'UK', 'EU', 'ledger_summary'), null);
        assert.equal(await AppReports.sharedDocument(uid, 'US', 'NA', 'reimbursements'), null);
        process.env.ESF_SHARED_REFUNDS = 'compare'; // compare still asks Amazon
        assert.equal(await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary'), null);
    });

    it('a report SellerQI cannot read is marked failed, so Amazon is asked', async () => {
        await AppReports.receive('refunzo', body());
        const doc = await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary');
        const refused = Object.assign(new Error('Access denied'), { response: { status: 403 } });
        assert.equal(await AppReports.useShared(doc, async () => { throw refused; }), null);
        assert.equal((await SharedAppReport.findById(doc._id).lean()).status, 'failed');
        assert.equal(await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary'), null);
    });

    it('a report read instead of Amazon is marked used and its result answered', async () => {
        await AppReports.receive('refunzo', body());
        const doc = await AppReports.sharedDocument(uid, 'US', 'NA', 'ledger_summary');
        const seen = [];
        const out = await AppReports.useShared(doc, async (docId) => { seen.push(docId); return { success: true, data: [1] }; });
        assert.deepEqual(out, { success: true, data: [1] });
        assert.deepEqual(seen, ['amzn1.spdoc.1.4.na.doc1']);
        assert.equal((await SharedAppReport.findById(doc._id).lean()).status, 'used');
    });

    it('the async report step carries the shared document without asking Amazon', async () => {
        await AppReports.receive('refunzo', body());
        const [spec] = ledgerSummary.spApiAsync.buildSpecs({
            userId: uid, country: 'US', region: 'NA', accessToken: 't', baseuri: 'sellingpartnerapi-na.amazon.com', marketplaceIds: ['ATVPDKIKX0DER'],
        });
        const reportId = await spec.submit(); // would POST to Amazon if no shared report were waiting
        assert.ok(AppReports.isHandle(reportId));
        const status = await spec.checkStatusOnce(reportId);
        assert.equal(status.ready, true);
        assert.equal(status.handle.reportDocumentId, 'amzn1.spdoc.1.4.na.doc1');
        assert.ok(status.handle.sharedId);
    });

    it('compare: records how Refunzo\'s rows match SellerQI\'s own, over the days both cover', async () => {
        process.env.ESF_SHARED_REFUNDS = 'compare';
        await AppReports.receive('refunzo', body());
        const own = [{ date: '2026-03-01', fnsku: 'A', qty: '1' }, { date: '2026-04-01', fnsku: 'B', qty: '2' }];
        const shared = [{ date: '2025-12-20', fnsku: 'OLD', qty: '9' }, ...own.slice(0, 1), { date: '2026-04-01', fnsku: 'B', qty: '3' }];
        const r = await AppReports.compareWithShared(uid, 'US', 'NA', 'ledger_summary', own, async () => shared);
        assert.deepEqual(r, { since: '2026-03-01', both: 1, onlyOwn: 1, onlyShared: 1, same: false });
        const note = (await SharedAppReport.findOne({}).lean()).note;
        assert.equal(note, "compare DIFFERENT from 2026-03-01: 1 rows in both, 1 only in Refunzo's, 1 only in SellerQI's");
    });

    it('the window SellerQI asks Amazon for stays 9 months unless widened (12 at most)', async () => {
        assert.equal(AppReports.windowMonths(), 9);
        process.env.ESF_REFUNDS_WINDOW_MONTHS = '12';
        assert.equal(AppReports.windowMonths(), 12);
        process.env.ESF_REFUNDS_WINDOW_MONTHS = '24';
        assert.equal(AppReports.windowMonths(), 12);
    });
});

describe('compareRows', () => {
    global.it('reads MM/DD/YYYY dates and counts repeated rows', () => {
        const row = { date: '03/01/2026', sku: 'X' };
        assert.deepEqual(AppReports.compareRows([row, row], [row, row]), { since: '2026-03-01', both: 2, onlyOwn: 0, onlyShared: 0, same: true });
        assert.deepEqual(AppReports.compareRows([row], [row, row]).onlyShared, 1);
    });
});

describe('AppReports.keepWindow (a 12-month Refunzo report keeps SellerQI\'s own window)', () => {
    global.it('drops rows dated before the window start, keeps undated rows, follows ESF_REFUNDS_WINDOW_MONTHS', () => {
        const savedMonths = process.env.ESF_REFUNDS_WINDOW_MONTHS;
        try {
            delete process.env.ESF_REFUNDS_WINDOW_MONTHS;
            const now = new Date(2026, 11, 18, 12);
            assert.equal(AppReports.windowStartDay(now), '2026-03-18');
            const rows = [{ 'approval-date': '2026-03-17T10:00:00Z', id: 1 }, { 'approval-date': '2026-03-18T10:00:00Z', id: 2 }, { 'approval-date': '', id: 3 }];
            assert.deepEqual(AppReports.keepWindow(rows, now).map((r) => r.id), [2, 3]);
            assert.deepEqual(AppReports.keepWindow([{ date: '01/05/2026', id: 4 }, { date: '12/01/2026', id: 5 }], now).map((r) => r.id), [5]);
            process.env.ESF_REFUNDS_WINDOW_MONTHS = '12';
            assert.deepEqual(AppReports.keepWindow(rows, now).map((r) => r.id), [1, 2, 3]);
        } finally {
            if (savedMonths === undefined) delete process.env.ESF_REFUNDS_WINDOW_MONTHS; else process.env.ESF_REFUNDS_WINDOW_MONTHS = savedMonths;
        }
    });
});
