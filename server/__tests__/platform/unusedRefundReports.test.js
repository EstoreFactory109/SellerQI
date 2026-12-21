/**
 * ESF_SKIP_UNUSED_REFUND_REPORTS: SellerQI stops downloading the ledger summary, the ledger detail and the inbound shipments,
 * which nothing reads once reimbursements and their tasks come from Refunzo. The FBA Reimbursements report is always downloaded.
 */
jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('aws4', () => ({ sign: jest.fn() }));
jest.mock('../../models/inventory/ShipmentModel.js', () => ({ findOne: jest.fn(), create: jest.fn() }));

const axios = require('axios');
const Unused = require('../../Services/Platform/UnusedRefundReports.js');
const AppReports = require('../../Services/Platform/AppReports.js');
const OwnerRefunds = require('../../Services/Platform/OwnerRefunds.js');
const DataState = require('../../Services/Platform/DataState.js');
const getshipment = require('../../Services/Sp_API/shipment.js');

const ALL_ON = { ESF_SKIP_UNUSED_REFUND_REPORTS: 'true', ESF_REFUNZO_REIMBURSEMENTS: 'true', ESF_REFUNZO_TASKS: 'true' };
const KEYS = Object.keys(ALL_ON);
const saved = {};
const setEnv = (env) => { for (const k of KEYS) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } };
beforeAll(() => { for (const k of KEYS) saved[k] = process.env[k]; });
afterEach(() => { setEnv(saved); jest.restoreAllMocks(); axios.get.mockReset(); });

describe('UnusedRefundReports.active', () => {
    test('only with the switch and both Refunzo switches on', () => {
        expect(Unused.active(ALL_ON)).toBe(true);
        expect(Unused.active({})).toBe(false);
        for (const k of KEYS) expect(Unused.active({ ...ALL_ON, [k]: 'false' })).toBe(false);
        expect(Unused.active({ ...ALL_ON, ESF_REFUNZO_TASKS: undefined })).toBe(false);
    });

    test('skips the ledger reports and shipments, never the reimbursements report', () => {
        expect(Unused.skips('ledger_summary', '', ALL_ON)).toBe(true);
        expect(Unused.skips('ledger_detail', '', ALL_ON)).toBe(true);
        expect(Unused.skips('shipments', '', ALL_ON)).toBe(true);
        expect(Unused.skips('reimbursements', '', ALL_ON)).toBe(false);
        expect(Unused.skips('ledger_summary', '', {})).toBe(false);
    });
});

describe('AppReports.ownerSkip (every path that downloads a refund report asks it first)', () => {
    test('skips the two ledger reports without asking Refunzo', async () => {
        setEnv(ALL_ON);
        const asked = jest.spyOn(OwnerRefunds, 'ownerHasFresh');
        await expect(AppReports.ownerSkip('u', 'US', 'NA', 'ledger_summary')).resolves.toBe(true);
        await expect(AppReports.ownerSkip('u', 'US', 'NA', 'ledger_detail')).resolves.toBe(true);
        expect(asked).not.toHaveBeenCalled();
    });

    test('the reimbursements report is still downloaded', async () => {
        setEnv(ALL_ON);
        jest.spyOn(OwnerRefunds, 'ownerHasFresh').mockResolvedValue(false);
        await expect(AppReports.ownerSkip('u', 'US', 'NA', 'reimbursements')).resolves.toBe(false);
    });

    test('switch off: as before', async () => {
        setEnv({ ...ALL_ON, ESF_SKIP_UNUSED_REFUND_REPORTS: undefined });
        jest.spyOn(OwnerRefunds, 'ownerHasFresh').mockResolvedValue(false);
        await expect(AppReports.ownerSkip('u', 'US', 'NA', 'ledger_summary')).resolves.toBe(false);
    });
});

describe('inbound shipments download', () => {
    const creds = { marketplaceId: 'ATVPDKIKX0DER', AccessToken: 't', AccessKey: 'k', SecretKey: 's', SessionToken: 'x' };

    test('is not asked from Amazon, and counts as done (not failed)', async () => {
        setEnv(ALL_ON);
        const out = await getshipment(creds, 'u1', 'sellingpartnerapi-na.amazon.com', 'US', 'NA');
        expect(out).toEqual(expect.objectContaining({ success: true, skipped: true }));
        expect(axios.get).not.toHaveBeenCalled();
    });

    test('switch off: Amazon is asked as before', async () => {
        setEnv({});
        axios.get.mockResolvedValue({ data: { payload: { ShipmentData: [] } } });
        await getshipment(creds, 'u1', 'sellingpartnerapi-na.amazon.com', 'US', 'NA').catch(() => null);
        expect(axios.get).toHaveBeenCalled();
    });
});

describe('DataState refunds date', () => {
    const q = (doc) => ({ sort: () => ({ select: () => ({ lean: async () => doc }) }) });
    const base = {
        DailySkuFinance: { findOne: () => q({ date: '2026-12-21' }) }, PPCMetrics: { findOne: () => q(null) },
        LedgerSummaryViewItem: { findOne: () => q({ createdAt: new Date('2026-12-01T20:00:00Z') }) }, // old, no longer refreshed
        LedgerSummaryView: { findOne: () => q(null) }, ownerLedger: null,
    };

    test('follows the reimbursements report while the ledger is not downloaded', async () => {
        const k = await DataState.kindsFor('u', 'US', 'NA', { ...base, unusedLedger: true,
            FBAReimbursementsItem: { findOne: () => q({ createdAt: new Date('2026-12-21T20:00:00Z') }) } });
        expect(k.refunds).toBe('2026-12-20');
        expect(DataState.kindsInStep(k)).toBe(true); // tasks are not held back by a frozen ledger date
    });

    test('no reimbursements report yet: no refunds date (never holds tasks)', async () => {
        const k = await DataState.kindsFor('u', 'US', 'NA', { ...base, unusedLedger: true, FBAReimbursementsItem: { findOne: () => q(null) } });
        expect(k.refunds).toBeNull();
    });

    test('switch off: the ledger date, as before', async () => {
        const k = await DataState.kindsFor('u', 'US', 'NA', { ...base, unusedLedger: false });
        expect(k.refunds).toBe('2026-11-30');
    });
});
