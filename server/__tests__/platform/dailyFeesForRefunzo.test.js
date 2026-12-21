/**
 * Central fetch: Refunzo asks for a 12-month fees report in every daily run. SellerQI keeps its weekly (Sunday, 30-day)
 * fees snapshot as it was and shares nothing from it; a daily step fetches Refunzo's 12 months only to share them:
 * nothing stored, and Amazon is asked only for people with a Refunzo account while fees sharing is on.
 */
// The global setup mocks `axios` without interceptors, which makes axios-retry throw at import time in
// ScheduleConfig's require graph. Same shim as b2bPricingScheduled.test.js.
jest.mock('axios-retry', () => {
    const fn = () => {};
    fn.exponentialDelay = () => 0;
    fn.isNetworkError = () => false;
    fn.isRetryableError = () => false;
    fn.isIdempotentRequestError = () => false;
    fn.isNetworkOrIdempotentRequestError = () => false;
    fn.default = fn;
    return fn;
});
jest.mock('../../Services/inventory/ProductWiseFBADataService', () => ({ saveProductWiseFBAData: jest.fn() }));
jest.mock('../../Services/Sp_API/spApiReportAdapter.js', () => ({
    runSpApiReportInline: jest.fn(), createSpApiReport: jest.fn(), checkSpApiStatusOnceNoDataOnCancel: jest.fn(), downloadSpApiDocument: jest.fn(),
}));

const { saveProductWiseFBAData } = require('../../Services/inventory/ProductWiseFBADataService');
const SharedReports = require('../../Services/Platform/SharedReports.js');
const ScheduleConfig = require('../../Services/schedule/ScheduleConfig.js');
const fees = require('../../Services/Sp_API/GetProductWiseFBAData.js');

const TSV = Buffer.from(['sku\tfnsku\tasin\tproduct-size-tier\texpected-fulfillment-fee-per-unit', 'S1\tX1\tA1\tSmall standard\t3.22', 'S2\tX2\tA2\tLarge standard\t5.40'].join('\n'));
const ARGS = ['token', ['ATVPDKIKX0DER'], 'user1', 'https://sellingpartnerapi-na.amazon.com', 'US', 'NA'];

afterEach(() => { jest.restoreAllMocks(); saveProductWiseFBAData.mockReset(); });

describe('schedule', () => {
    test('the file for Refunzo runs every day; the weekly snapshot stays Sunday only', () => {
        for (let day = 0; day <= 6; day++) {
            expect(ScheduleConfig.shouldRunFunction('fbaFeesForRefunzo', day)).toBe(true);
            expect('fbaFeesForRefunzo' in ScheduleConfig.getFunctionsForDay(day)).toBe(true);
            expect(ScheduleConfig.shouldRunFunction('fbaFeeEstimatesData', day)).toBe(day === 0);
        }
    });

    test("Refunzo's file covers 12 months; the weekly snapshot keeps its own window (30 days unless ESF_FEES_WINDOW_DAYS)", () => {
        const now = new Date('2026-12-22T00:00:00Z');
        const span = (b) => Math.round((Date.parse(b.dataEndTime) - Date.parse(b.dataStartTime)) / 86400000);
        expect(span(fees.requestBody(['ATVPDKIKX0DER'], now, fees.REFUNZO_WINDOW_DAYS))).toBe(365);
        expect(span(fees.requestBody(['ATVPDKIKX0DER'], now))).toBe(30);
    });
});

describe('getReportForRefunzo (inline)', () => {
    test('no Refunzo account (or sharing off): Amazon is not asked', async () => {
        const runInline = jest.fn();
        const out = await fees.getReportForRefunzo(...ARGS, { wantsDailyFile: async () => false, runInline });
        expect(out).toMatchObject({ success: true, skipped: true });
        expect(runInline).not.toHaveBeenCalled();
    });

    test('with a Refunzo account: fetched and shared, never stored', async () => {
        const share = jest.fn();
        const out = await fees.getReportForRefunzo(...ARGS, {
            wantsDailyFile: async () => true,
            runInline: async () => ({ status: 'DONE', buffer: TSV }),
            share,
        });
        expect(out.success).toBe(true);
        expect(share).toHaveBeenCalledTimes(1);
        expect(share.mock.calls[0][6]).toBe(2); // rows
        expect(saveProductWiseFBAData).not.toHaveBeenCalled();
    });

    test('an empty report shares nothing', async () => {
        const share = jest.fn();
        await fees.getReportForRefunzo(...ARGS, { wantsDailyFile: async () => true, runInline: async () => ({ status: 'NO_DATA' }), share });
        expect(share).not.toHaveBeenCalled();
    });

    test('the default check asks SharedReports: fees sharing on and a Refunzo reader', async () => {
        const runInline = jest.fn(async () => ({ status: 'NO_DATA' }));
        jest.spyOn(SharedReports, 'enabledFor').mockReturnValue(false);
        const readers = jest.spyOn(SharedReports, 'readersOf').mockResolvedValue(['refunzo']);
        await fees.getReportForRefunzo(...ARGS, { runInline });
        expect(runInline).not.toHaveBeenCalled();
        expect(readers).not.toHaveBeenCalled();

        SharedReports.enabledFor.mockReturnValue(true);
        readers.mockResolvedValue([]);
        await fees.getReportForRefunzo(...ARGS, { runInline });
        expect(runInline).not.toHaveBeenCalled();

        readers.mockResolvedValue(['refunzo']);
        await fees.getReportForRefunzo(...ARGS, { runInline });
        expect(runInline).toHaveBeenCalledTimes(1);
        expect(readers).toHaveBeenCalledWith('user1', 'fees');
    });
});

describe('the weekly snapshot (SellerQI\'s own)', () => {
    test('is still stored, and shares nothing with Refunzo', async () => {
        const keep = jest.spyOn(SharedReports, 'keep').mockResolvedValue('id');
        saveProductWiseFBAData.mockResolvedValue({ success: true, itemCount: 2, batchId: 'b' });
        const adapter = require('../../Services/Sp_API/spApiReportAdapter.js');
        adapter.downloadSpApiDocument.mockResolvedValue(TSV);
        adapter.runSpApiReportInline.mockResolvedValue({ status: 'DONE', buffer: TSV });
        const [spec] = fees.spApiAsync.buildSpecs({ userId: 'user1', country: 'US', region: 'NA', accessToken: 't', baseuri: 'https://x', marketplaceIds: ['ATVPDKIKX0DER'] });
        expect(await spec.finalize({ reportDocumentId: 'doc' })).toEqual({ empty: false });
        expect(await fees('t', ['ATVPDKIKX0DER'], 'user1', 'https://x', 'US', 'NA')).toMatchObject({ success: true });
        expect(saveProductWiseFBAData).toHaveBeenCalledTimes(2); // the weekly snapshot is still stored, both paths
        expect(keep).not.toHaveBeenCalled();
    });
});

describe('getReportForRefunzo.spApiAsync (the scheduled path)', () => {
    const buildArgs = { userId: 'user1', country: 'US', region: 'NA', accessToken: 'token', baseuri: 'https://x', marketplaceIds: ['ATVPDKIKX0DER'] };

    test('the schedule key and the engine service name match', () => {
        expect(fees.getReportForRefunzo.spApiAsync.serviceName).toBe('fbaFeesForRefunzo');
        expect(ScheduleConfig.REFUNZO_DAILY_FUNCTIONS.fbaFeesForRefunzo.service).toBe(fees.getReportForRefunzo);
    });

    test('not needed: no report created, ready at once, nothing downloaded', async () => {
        const create = jest.fn(); const download = jest.fn(); const share = jest.fn();
        const [spec] = fees.getReportForRefunzo.spApiAsync.buildSpecs(buildArgs, { wantsDailyFile: async () => false, create, download, share });
        const id = await spec.submit();
        expect(create).not.toHaveBeenCalled();
        const status = await spec.checkStatusOnce(id);
        expect(status).toEqual({ ready: true, handle: { skipped: true } });
        expect(await spec.finalize(status.handle)).toEqual({ empty: true });
        expect(download).not.toHaveBeenCalled();
        expect(share).not.toHaveBeenCalled();
    });

    test('needed: report created, downloaded and shared, never stored', async () => {
        const create = jest.fn(async () => 'rep-1');
        const checkStatus = jest.fn(async () => ({ ready: true, handle: { reportDocumentId: 'doc-1' } }));
        const download = jest.fn(async () => TSV);
        const share = jest.fn();
        const [spec] = fees.getReportForRefunzo.spApiAsync.buildSpecs(buildArgs, { wantsDailyFile: async () => true, create, checkStatus, download, share });
        expect(await spec.submit()).toBe('rep-1');
        const status = await spec.checkStatusOnce('rep-1');
        expect(checkStatus).toHaveBeenCalledWith('token', 'rep-1', 'https://x');
        expect(await spec.finalize(status.handle)).toEqual({ empty: false });
        expect(download).toHaveBeenCalledWith('token', 'doc-1', 'https://x');
        expect(share).toHaveBeenCalledTimes(1);
        expect(saveProductWiseFBAData).not.toHaveBeenCalled();
    });
});
