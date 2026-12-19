/**
 * Central fetch, Phase 3: SellerQI keeps an Amazon report file and BidBison / Refunzo download it with a signed token.
 */
require('../../helpers/platformSetup.js');

const assert = require('assert/strict');
const zlib = require('zlib');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const AppAccount = require('../../../models/platform/AppAccountModel.js');
const IntegrationOutbox = require('../../../models/platform/IntegrationOutboxModel.js');
const SharedReports = require('../../../Services/Platform/SharedReports.js');
const { buildMessages } = require('../../../Services/Platform/messages.js');
const { downloadSharedReport } = require('../../../controllers/platform/SharedReportController.js');

let replset;
let ready = false;
const it = (name, fn) => global.it(name, async () => { if (ready) await fn(); });
const ENV = ['APP_REFUNZO_INTERNAL_URL', 'APP_BIDBISON_INTERNAL_URL', 'ESF_SHARE_REPORTS'];
const saved = {};
const userId = () => String(new mongoose.Types.ObjectId());
const TSV = 'amazon-order-id\tpurchase-date\tsku\tquantity\n111-1\t2026-12-01T10:00:00+00:00\tSKU1\t2\n';
const report = (uid, over = {}) => ({
    userId: uid, type: 'orders', country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER',
    from: '2026-12-01T08:00:00.000Z', to: '2026-12-02T07:59:59.999Z', text: TSV, rows: 1, ...over,
});

/** A minimal Express response that collects a piped body. */
const fakeRes = () => {
    const chunks = [];
    const res = new (require('stream').Writable)({ write(c, _e, cb) { chunks.push(c); cb(); } });
    Object.assign(res, {
        statusCode: 200, headers: {}, headersSent: false,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; this.emit('finish'); return this; },
        set(h) { Object.assign(this.headers, h); return this; },
        end() { this.emit('finish'); return this; },
    });
    res.done = new Promise((resolve) => res.on('finish', resolve));
    res.bytes = () => Buffer.concat(chunks);
    return res;
};

describe('shared reports (central fetch)', () => {
    beforeAll(async () => {
        for (const k of ENV) saved[k] = process.env[k];
        try {
            replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
            await mongoose.connect(replset.getUri('shared_reports_test'));
            await Promise.all([AppAccount, IntegrationOutbox].map((m) => m.syncIndexes()));
            ready = true;
        } catch (error) {
            console.warn(`[sharedReports.test] no in-memory MongoDB, tests skipped: ${error.message}`);
        }
    }, 120000);
    afterAll(async () => {
        for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
        if (ready) await mongoose.disconnect();
        if (replset) await replset.stop();
    });
    beforeEach(async () => {
        process.env.APP_REFUNZO_INTERNAL_URL = 'https://refunzo.test/internal/v1';
        process.env.APP_BIDBISON_INTERNAL_URL = 'https://bidbison.test/internal/v1';
        process.env.ESF_SHARE_REPORTS = 'orders';
        if (ready) await Promise.all([AppAccount.deleteMany({}), IntegrationOutbox.deleteMany({}), mongoose.connection.db.collection('sharedReports.files').deleteMany({}), mongoose.connection.db.collection('sharedReports.chunks').deleteMany({})]);
    });

    it('keeps the file and queues one message per app the person has an account in', async () => {
        const uid = userId();
        await AppAccount.create({ userId: uid, app: 'refunzo', status: 'ready', dataOnly: true });
        await AppAccount.create({ userId: uid, app: 'bidbison', status: 'failed' });
        const id = await SharedReports.keep(report(uid));
        assert.ok(id);
        const rows = await IntegrationOutbox.find({}).lean();
        assert.deepEqual(rows.map((r) => [r.app, r.type, r.data.documentId]), [['refunzo', 'data.document', id]]);
        const file = await SharedReports.find(id);
        assert.equal(file.metadata.from, '2026-12-01T08:00:00.000Z');
        assert.equal(file.metadata.rows, 1);
    });

    it('shares nothing when switched off, for an empty report, or with no app account', async () => {
        const uid = userId();
        await AppAccount.create({ userId: uid, app: 'refunzo', status: 'ready' });
        delete process.env.ESF_SHARE_REPORTS;
        assert.equal(await SharedReports.keep(report(uid)), null);
        process.env.ESF_SHARE_REPORTS = 'orders';
        assert.equal(await SharedReports.keep(report(uid, { rows: 0 })), null);
        assert.equal(await SharedReports.keep(report(userId())), null);
        assert.equal(await IntegrationOutbox.countDocuments({}), 0);
    });

    it('the message carries a token only that app can use for that file, and the file downloads as gzip', async () => {
        const uid = userId();
        await AppAccount.create({ userId: uid, app: 'refunzo', status: 'ready' });
        await AppAccount.create({ userId: uid, app: 'bidbison', status: 'pending' });
        const id = await SharedReports.keep(report(uid));
        const msg = await SharedReports.messageFor('refunzo', id, 'sf-1');
        assert.equal(msg.path, `/internal/v1/data/documents/${id}`);
        assert.equal(msg.type, 'orders');
        assert.equal(msg.sfUserId, 'sf-1');
        assert.equal(SharedReports.readerFor(msg.token, id), 'refunzo');
        assert.equal(SharedReports.readerFor(msg.token, String(new mongoose.Types.ObjectId())), null);
        assert.equal(SharedReports.readerFor('nonsense', id), null);

        const res = fakeRes();
        await downloadSharedReport({ params: { id }, headers: { authorization: `Bearer ${msg.token}` } }, res);
        await res.done;
        assert.equal(res.statusCode, 200);
        assert.equal(zlib.gunzipSync(res.bytes()).toString('utf8'), TSV);

        const denied = fakeRes();
        await downloadSharedReport({ params: { id }, headers: {} }, denied);
        assert.equal(denied.statusCode, 401);
    });

    it('sends listings only to BidBison and fees only to Refunzo, each switched on by itself', async () => {
        const uid = userId();
        await AppAccount.create({ userId: uid, app: 'refunzo', status: 'ready' });
        await AppAccount.create({ userId: uid, app: 'bidbison', status: 'ready' });
        const snap = { from: '2026-12-18T05:00:00.000Z', to: '2026-12-18T05:00:00.000Z', text: undefined, rows: undefined };
        // Switched on for orders only: listings and fees are not shared.
        assert.equal(await SharedReports.keep(report(uid, { ...snap, type: 'listings', buffer: Buffer.from('sku\tasin1\nA\tB0\n') })), null);
        process.env.ESF_SHARE_REPORTS = 'orders, listings,fees';
        const listingsId = await SharedReports.keep(report(uid, { ...snap, type: 'listings', buffer: Buffer.from('sku\tasin1\nA\tB0\nC\tB1\n') }));
        const feesId = await SharedReports.keep(report(uid, { ...snap, type: 'fees', buffer: zlib.gzipSync(Buffer.from('sku\tasin\nA\tB0\n')) }));
        const rows = await IntegrationOutbox.find({}).sort({ _id: 1 }).lean();
        assert.deepEqual(rows.map((r) => [r.app, r.data.documentId]), [['bidbison', listingsId], ['refunzo', feesId]]);
        // Rows are counted from the file when not given; a gzipped file is kept as its plain bytes.
        assert.equal((await SharedReports.find(listingsId)).metadata.rows, 2);
        const res = fakeRes();
        const msg = await SharedReports.messageFor('refunzo', feesId, 'sf-1');
        await downloadSharedReport({ params: { id: feesId }, headers: { authorization: `Bearer ${msg.token}` } }, res);
        await res.done;
        assert.equal(zlib.gunzipSync(res.bytes()).toString('utf8'), 'sku\tasin\nA\tB0\n');
    });

    it('keeps a file in another encoding byte for byte, and never shares a header-only file', async () => {
        const uid = userId();
        await AppAccount.create({ userId: uid, app: 'bidbison', status: 'ready' });
        process.env.ESF_SHARE_REPORTS = 'listings';
        const latin1 = Buffer.from('sku\titem-name\nA\tH\xe4ndler\n', 'latin1');
        const id = await SharedReports.keep(report(uid, { type: 'listings', text: undefined, rows: undefined, buffer: latin1 }));
        const msg = await SharedReports.messageFor('bidbison', id, 'sf-1');
        const res = fakeRes();
        await downloadSharedReport({ params: { id }, headers: { authorization: `Bearer ${msg.token}` } }, res);
        await res.done;
        assert.deepEqual(zlib.gunzipSync(res.bytes()), latin1);
        assert.equal(await SharedReports.keep(report(uid, { type: 'listings', text: undefined, rows: undefined, buffer: Buffer.from('sku\titem-name\n') })), null);
    });

    it('builds the outbox message for the reader, and none once the file is gone', async () => {
        const uid = userId();
        await AppAccount.create({ userId: uid, app: 'bidbison', status: 'ready' });
        const id = await SharedReports.keep(report(uid));
        const builders = buildMessages({
            person: async () => ({ sfUserId: 'sf-9' }),
            sharedDocument: (app, documentId, sfUserId) => SharedReports.messageFor(app, documentId, sfUserId),
        });
        const built = await builders['bidbison:data.document'].build({ userId: uid, data: { documentId: id } });
        assert.equal(built.path, '/data/documents');
        assert.equal(built.scope, 'data:write');
        assert.equal(built.body.marketplaceId, 'ATVPDKIKX0DER');
        assert.equal(await SharedReports.purgeExpired(new Date(Date.now() + 4 * 86400 * 1000)), 1);
        assert.equal(await builders['bidbison:data.document'].build({ userId: uid, data: { documentId: id } }), null);
    });
});
